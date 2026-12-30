const ORIGIN = 'https://www.manben.com';
const PAGE_SIZE = 10;
const GROUPS = ['正篇', '单行本', '番外'];
const FILTERS = [
  { id: 'genre', label: '题材', type: 'select', options: ['0', '37', '14', '31', '17', '28', '25', '10', '1', '26', '7', '12', '3'],
    optionLabels: { '0': '全部题材', '37': '搞笑', '14': '奇幻', '31': '热血', '17': '悬疑', '28': '格斗', '25': '科幻', '10': '励志', '1': '校园', '26': '爱情', '7': '日常', '12': '战争', '3': '其他' } },
  { id: 'status', label: '状态', type: 'select', options: ['0', '1', '2'],
    optionLabels: { '0': '全部状态', '1': '连载中', '2': '已完结' } },
  { id: 'sort', label: '排序', type: 'sort', options: ['4', '2'],
    optionLabels: { '4': '热门人气', '2': '最新更新' } },
];

const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });
const empty = () => done({ items: [], nextCursor: null });
const get = (uri, continuation, headers = { Accept: 'text/html' }) => ({
  type: 'NeedHttp', plan: { method: 'GET', uri, headers, responseEncoding: 'utf-8' }, continuation,
});
const request = (start, parse) => (input, state) => {
  if (state === null) return start(input);
  const { status, body } = input.response;
  if (status === 429) return fail('rateLimited');
  if (status === 401 || status === 403) return fail('restricted');
  if (status !== 200) return fail('network');
  if (typeof body !== 'string' || !body) return fail();
  return parse(body, state);
};
const readJson = value => {
  try { return JSON.parse(value); } catch { return null; }
};
const clean = (value, limit = 256) => typeof value !== 'string' ? '' : value
  .replace(/<[^<>]*>/g, ' ').replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ')
  .trim().slice(0, limit);
const text = (root, selector, limit) => {
  const node = __domSelectOne(root, selector);
  return node === null ? '' : clean(__domText(node), limit);
};
const attribute = (root, selector, name) => {
  const node = __domSelectOne(root, selector);
  return node === null ? null : __domAttr(node, name);
};
const validBook = key => typeof key === 'string' && /^mh-[a-z0-9][a-z0-9_-]{0,508}$/.test(key) &&
  !['mh-list', 'mh-updated', 'mh-ranklist'].includes(key);
const bookKey = path => {
  const match = typeof path === 'string' && /^\/([^/?#]+)\/?$/.exec(path);
  return match && validBook(match[1]) ? match[1] : null;
};
const resolveLink = ({ url }) => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/www\.manben\.com(?::443)?(\/[^?#]*)(?:[?#].*)?$/i.exec(url);
  const mangaKey = match && bookKey(match[1]);
  return done(mangaKey ? { mangaKey } : null);
};

const book = (key, title, cover, author, status, tags) => {
  const item = { key, title };
  if (typeof cover === 'string' && /^https:\/\/mhfm[a-z0-9]+\.cdndm5\.com\/\d+\/\d+\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(cover)) item.cover = cover;
  if (author) item.author = author;
  if (status === '已完结') item.status = 'completed';
  if (status === '连载中') item.status = 'ongoing';
  if (Array.isArray(tags)) {
    const names = tags.slice(0, 32).map(tag => clean(tag, 48)).filter(Boolean);
    if (names.length) item.tags = [...new Set(names)];
  }
  return item;
};
const pageOf = cursor => /^[1-9]\d{0,5}$/.test(cursor) ? Number(cursor) : 1;
const listing = latest => request(({ cursor, filters = {} }) => {
  const page = pageOf(cursor);
  const [genre, status, sort] = FILTERS.map(field =>
    field.options.includes(filters[field.id]) ? filters[field.id] : field.options[0]);
  const uri = ORIGIN + '/mh-list/pagerdata.ashx?t=2&pageindex=' + page + '&sc=1&tsort=' +
    (latest ? '2' : sort) + '&tagid=' + genre + '&tst=' + status + '&tarea=0&tgroup=0&tnm=';
  return get(uri, { page }, { Referer: ORIGIN + '/mh-list/' });
}, (body, { page }) => {
  const rows = readJson(body);
  if (!Array.isArray(rows) || rows.length > 500) return fail();
  const items = [];
  const seen = new Set();
  let unavailable = 0;
  for (const row of rows) {
    // 列表混有明确标注“暂无章节”的作品，翻页仍按接口原始条数推进。
    if (row?.LastPartUrl === '') {
      unavailable++;
      continue;
    }
    const key = bookKey(row?.Url);
    const title = clean(row?.Title);
    if (!key || !title || seen.has(key)) continue;
    seen.add(key);
    const author = Array.isArray(row.Author) ? clean(row.Author.filter(x => typeof x === 'string').join('、')) : '';
    items.push(book(key, title, row.BigPic, author, row.Status, row.TagList));
  }
  if (rows.length > unavailable && !items.length) return fail();
  return done({ items, nextCursor: items.length && rows.length === PAGE_SIZE ? String(page + 1) : null });
});

const search = request(({ query, cursor }) => {
  const original = (query || '').trim();
  if (!original) return empty();
  // [人工决策-2026-12-30 14:10:02] 纯英数字检索达到四词时上游可能返回 404 或 500，首页和翻页统一只发前三词。
  const words = /^[A-Za-z0-9\s]+$/.test(original) ? original.split(/\s+/, 4) : [];
  const term = words.length > 3 ? words.slice(0, 3).join(' ') : original;
  const page = pageOf(cursor);
  return get(ORIGIN + '/search?page=' + page + '&title=' + __urlEncode(term) + '&language=1', { page });
}, (body, { page }) => {
  const root = __domSelectOne(__domParse(body), '.mainSearch');
  if (root === null) return fail();
  // 无结果时站点会在同一个容器展示热门推荐。
  const total = /共找到\s*(\d+)\s*条/.exec(text(root, '.topBar'));
  if (!total) return fail();
  if (Number(total[1]) === 0) return empty();
  const items = [];
  const seen = new Set();
  for (const card of __domSelect(root, '.bookList_2 .item')) {
    const key = bookKey(attribute(card, '.title a', 'href'));
    const title = text(card, '.title a');
    if (!key || !title || seen.has(key)) continue;
    seen.add(key);
    items.push(book(key, title, attribute(card, 'img.cover', 'src')));
  }
  if (!items.length) return fail();
  const more = __domSelect(root, '.pager a').some(link => __domText(link) === '下一页');
  return done({ items, nextCursor: more ? String(page + 1) : null });
});

const openBook = ({ mangaKey }) => validBook(mangaKey)
  ? get(ORIGIN + '/' + mangaKey + '/', { key: mangaKey }) : fail();
const details = request(openBook, (body, { key }) => {
  const start = body.indexOf('<div class="comicInfo"');
  if (start < 0) return fail();
  const root = __domParse(body.slice(start, start + 16384));
  const title = clean(attribute(root, '.cover img', 'alt'));
  if (!title) return fail();
  const author = clean(__domSelect(root, '.info a.avatar').map(node => __domText(node)).join('、'));
  const metadata = __domSelect(root, '.info p.gray span').map(node => __domText(node));
  const field = pattern => (metadata.find(value => pattern.test(value)) || '').replace(pattern, '').trim();
  const item = book(key, title, attribute(root, '.cover img', 'src'), author,
    field(/^状\s*态[：:]/), field(/^类\s*别[：:]/).split('/'));
  const description = text(root, '.info .content', 4096);
  if (description) item.description = description;
  return done(item);
});

const chapters = request(openBook, body => {
  const start = body.indexOf('<div id="chapterlistload"');
  if (start < 0) return /屏蔽处理|暂无章节/.test(body) ? fail('restricted') : fail();
  const end = body.indexOf('<div class="otherMore"', start);
  const groups = body.slice(start, end < 0 ? undefined : end).split(/<div class="list"[^<>]*>/).slice(1);
  if (groups.length > GROUPS.length) return fail();
  const items = [];
  const seen = new Set();
  for (const [index, group] of groups.entries()) {
    const rows = [];
    // 目录内有折叠的历史章节。按组反转原序，保留同号的上下篇。
    const anchors = /<a\b[^<>]*\bhref="\/(m[1-9]\d{0,14})\/"[^<>]*>([^<>]*)<\/a>/g;
    let match;
    while ((match = anchors.exec(group)) !== null) {
      const key = match[1];
      if (seen.has(key)) continue;
      seen.add(key);
      const title = clean(match[2].replace(/&amp;/g, '&').replace(/&nbsp;/g, ' '));
      if (!title || seen.size > 10000) return fail();
      rows.push({ key, title, scanlator: GROUPS[index] });
    }
    items.push(...rows.reverse());
  }
  return items.length ? done(items) : fail();
});

const reader = cid => ORIGIN + '/m' + cid + '/';
const pages = request(({ mangaKey, chapterKey }) => {
  if (!validBook(mangaKey) || typeof chapterKey !== 'string' || !/^m[1-9]\d{0,14}$/.test(chapterKey)) return fail();
  const cid = chapterKey.slice(1);
  return get(reader(cid), { mangaKey, cid });
}, (body, { mangaKey, cid }) => {
  if (/屏蔽处理|付费章节|请先登录后阅读/.test(body)) return fail('restricted');
  const chapter = /\bCHAPTER_ID\s*=\s*(\d+)\s*;/.exec(body);
  if (!chapter || chapter[1] !== cid || !body.includes('href="/' + mangaKey + '/"')) return fail();
  // 条漫提供原始尺寸数组，翻页版为每张图预留编号连续的元素。
  const dimensions = /\b_tpimagearr\s*=\s*(\[[^\]]*\])/.exec(body);
  let count = 0;
  if (dimensions) {
    const sizes = readJson(dimensions[1]);
    if (!Array.isArray(sizes)) return fail();
    count = sizes.length;
  } else {
    const images = /<img\b[^<>]*\bid="mangaImg_(\d+)"/g;
    let match;
    while ((match = images.exec(body)) !== null) {
      if (Number(match[1]) !== ++count) return fail();
    }
  }
  if (count < 1 || count > 9999) return fail();
  return done(Array.from({ length: count }, (_, index) => ({
    url: ORIGIN + '/imageshow.ashx?cid=' + cid + '&page=' + (index + 1) + '&showtype=0&ispre=0',
    headers: { Referer: reader(cid) },
  })));
});

const resolveImage = request(({ uri }) => {
  const match = /^https:\/\/www\.manben\.com\/imageshow\.ashx\?cid=([1-9]\d{0,14})&page=[1-9]\d{0,3}&showtype=0&ispre=0$/.exec(uri);
  if (!match) return fail();
  return get(uri, { cid: match[1] }, { Referer: reader(match[1]), 'X-Requested-With': 'XMLHttpRequest' });
}, (body, { cid }) => {
  // 单页模式只读 chapterimage 对象中的 JSON，不执行脚本。
  const match = /^\s*var\s+chapterimage\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(body);
  const data = match && readJson(match[1]);
  if (typeof data?.ImagePix !== 'string' || typeof data.Images !== 'string' ||
      !/^https:\/\/manhua[a-z0-9]+\.cdndm5\.com\/\d+\/\d+\/\d+$/.test(data.ImagePix) ||
      !/^\/[\w-]+\.(?:jpg|jpeg|png|webp)\?cid=\d+&key=[a-zA-Z0-9._%~-]{1,256}$/.test(data.Images) ||
      !data.Images.includes('?cid=' + cid + '&')) return fail();
  return done({ url: data.ImagePix + data.Images, headers: { Referer: reader(cid) } });
});

defineMangaSource({
  popular: listing(false),
  latest: listing(true),
  search,
  filters: () => done(FILTERS),
  details,
  chapters,
  pages,
  resolveLink,
  resolveImage,
});
