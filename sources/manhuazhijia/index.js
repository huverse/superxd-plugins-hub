const SITE = 'https://www.manhuazhijia.cc';
const HEADERS = {
  Accept: 'text/html',
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
};

const FILTERS = [
  {
    id: 'theme', label: '榜单与题材', type: 'select',
    options: ['rank', '全部', '恋爱', '纯爱', '古风', '异能', '悬疑', '剧情', '科幻', '奇幻', '玄幻', '穿越',
      '冒险', '推理', '武侠', '格斗', '战争', '热血', '搞笑', '大女主', '都市', '总裁', '后宫', '日常', '韩漫', '少年', '其它'],
    hint: '热门默认展示人气榜，选择题材或地区后浏览分类。搜索和最新不受影响。',
  },
  {
    id: 'region', label: '地区', type: 'select',
    options: ['全部', '国漫', '日本', '韩国', '欧美', '港台'],
    hint: '只在热门中生效。选择具体地区时可同时限定题材。',
  },
].map(field => ({
  ...field,
  optionLabels: Object.fromEntries(field.options.map(value =>
    [value, value === 'rank' ? '人气榜' : value === '全部' ? (field.id === 'theme' ? '全部题材' : '全部地区') : value])),
}));

const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });
const get = (path, continuation = {}) => ({
  type: 'NeedHttp',
  plan: { method: 'GET', uri: SITE + path, headers: HEADERS },
  continuation,
});

const fromHtml = (open, read) => (input, state) => {
  if (state === null) return open(input);
  const { status, body } = input.response;
  if (status === 429) return fail('rateLimited');
  if (status === 401 || status === 403) return fail('unauthorized');
  if (status === 404 || status === 410) return fail('restricted');
  if (status !== 200) return fail('network');
  if (typeof body !== 'string') return fail();
  return read(body, state);
};

const validKey = key => typeof key === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,511}$/.test(key);
const bookKey = url => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return null;
  const match = /^https:\/\/www\.manhuazhijia\.cc(?::443)?(\/[^?#]*)(?:[?#].*)?$/i.exec(url);
  const key = match && /^\/comic\/([^/]+)\/?$/.exec(match[1])?.[1];
  return validKey(key) ? key : null;
};

const resolveLink = ({ url }) => {
  const mangaKey = bookKey(url);
  return done(mangaKey ? { mangaKey } : null);
};

const clean = (text, limit = 512) => text.slice(0, limit * 4)
  .replace(/<[^<>]*>|[<>]|(?:https?:\/\/|:\/\/|https?%3a)\S*|(?:api[_-]?key|token|password)\s*[=:]\s*\S*|\b(?:Basic|Bearer)\s+\S+/gi, ' ')
  .replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, limit);

const selectText = (root, selector) => {
  const node = __domSelectOne(root, selector);
  return node === null ? '' : __domText(node);
};

const isCover = url => typeof url === 'string' && url.length <= 2048 &&
  /^https:\/\/(?:lain\.bgm\.tv\/pic\/cover\/|static-tw\.baozimh\.com\/cover\/)(?:[\w-]+\/)*[\w-]+\.(?:jpg|jpeg|png|webp)(?:\?w=\d{1,4}&h=\d{1,4}&q=\d{1,3})?$/.test(url);

const category = (path, page, scope, skipped = false) =>
  get(path + (page > 1 ? '&page=' + page : ''), { card: 'comics-card', path, page, scope, skipped });

const listRequest = method => input => {
  if (method === 'search') {
    const query = input.query?.trim();
    return query ? get('/search?q=' + __urlEncode(query), { card: 'comics-card' })
      : done({ items: [], nextCursor: null });
  }
  if (method === 'latest') return get('/update', { card: 'update-card' });
  const { theme = 'rank', region = '全部' } = input.filters || {};
  if (!FILTERS[0].options.includes(theme) || !FILTERS[1].options.includes(region)) return fail();
  if (theme === 'rank' && region === '全部') return get('/top', { card: 'rank-item' });
  const path = '/category?theme=' + __urlEncode(theme === 'rank' ? '全部' : theme) + '&region=' + __urlEncode(region);
  const scope = __sha256(path).slice(0, 12);
  const cursor = /^([1-9]\d{0,5})-([0-9a-f]{12})$/.exec(input.cursor || '');
  const page = cursor && cursor[2] === scope ? Number(cursor[1]) : 1;
  return category(path, page, scope);
};

// 站点在正文前插入主题脚本。只读取作品容器，跳过导航和页脚脚本。
const container = html => html.slice(Math.max(0, html.search(/<div\s+class=["']container["']/))).split('<script', 1)[0];

const entities = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', nbsp: ' ' };
const decode = raw => raw.replace(/&(amp|apos|quot|lt|gt|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});/g, (_, name) => {
  if (name[0] !== '#') return entities[name];
  const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
});

const attributes = tag => {
  const values = Object.create(null);
  for (const match of tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    values[match[1]] = decode(match[2] ?? match[3]);
  }
  return values;
};

// 最新页有 100 张卡片，逐项跨桥读取 DOM 容易超时。只扫描链接与相邻封面。
const readList = (html, { card, path, page, scope, skipped }) => {
  const body = container(html);
  const items = new Map();
  let rejectedCover = false;
  for (const match of body.matchAll(/<a\s[^<>]*>/g)) {
    const link = attributes(match[0]);
    if (!link.class?.split(/\s+/).includes(card)) continue;
    const { href } = link;
    const key = bookKey(href?.startsWith('/') ? SITE + href : href);
    if (!key || items.has(key)) continue;
    const start = match.index + match[0].length;
    const content = body.slice(start, start + 4096).split('</a>', 1)[0];
    const image = attributes(/<img\s[^<>]*>/.exec(content)?.[0] || '');
    const cover = image.src;
    // 更新和分类里混有站外测试条目，只收录已核实图床的作品。
    if (!isCover(cover)) {
      rejectedCover = true;
      continue;
    }
    const title = clean(image.alt || '');
    if (!title) continue;
    if (items.size >= 500) return fail();
    items.set(key, { key, title, cover });
  }
  let nextCursor = null;
  if (page) {
    const info = /<span\s+class=["']page-info["']>([^<>]*)<\/span>/.exec(body)?.[1];
    const match = info && /^第\s*(\d{1,6})\s*\/\s*(\d{1,6})\s*页$/.exec(info.trim());
    if ((info || page > 1) && (!match || Number(match[1]) !== page || Number(match[2]) < page)) return fail();
    if (match && page < Number(match[2])) {
      // 全部题材偶有整页异常封面。仅在站点确认页码时前进一次，避免后续正常作品无法浏览。
      if (!items.size && rejectedCover && !skipped) return category(path, page + 1, scope, true);
      if (items.size) nextCursor = (page + 1) + '-' + scope;
    }
  }
  if (!items.size && !(card === 'comics-card' &&
      /没有找到相关漫画|暫無相關漫畫/.test(selectText(__domParse(body), '.comics-grid')))) return fail();
  return done({ items: [...items.values()], nextCursor });
};

// 详情与章节共用完全相同的作品页 GET，支持宿主在一次同步中复用响应。
const openBook = ({ mangaKey }) => validKey(mangaKey) ? get('/comic/' + mangaKey, { key: mangaKey }) : fail();

const readDetails = (html, { key }) => {
  const end = html.search(/<div\s+class=["']chapters-section["']/);
  const root = __domParse(container(end < 0 ? html : html.slice(0, end)));
  const title = clean(selectText(root, '.detail-box h1'));
  if (!title) return fail();
  const book = { key, title };
  const image = __domSelectOne(root, '.cover-wrapper img');
  const cover = image !== null && __domAttr(image, 'src');
  if (isCover(cover)) book.cover = cover;
  for (const node of __domSelect(root, '.meta-item')) {
    const text = clean(__domText(node));
    const author = /^作者[：:]\s*(.+)$/.exec(text);
    if (author && author[1] !== '未知') book.author = author[1];
    if (/^状态[：:]\s*已?完结$/.test(text)) book.status = 'completed';
    if (/^状态[：:]\s*连载中$/.test(text)) book.status = 'ongoing';
  }
  const description = clean(selectText(root, '.summary').replace(/^\s*简介[：:]/, ''), 4096);
  if (description) book.description = description;
  return done(book);
};

// 长篇章节数上千，逐行调用 DOM 助手会耗尽调用预算。目录内只有同级章节链接。
const readChapters = html => {
  const start = html.search(/<div\b[^<>]*\sid=["']chapterGrid["']/);
  const end = html.indexOf('</div>', start);
  if (start < 0 || end < 0) return fail();
  const chapters = new Map();
  const grid = html.slice(start, end);
  for (const match of grid.matchAll(/<a\s([^<>]*)>/g)) {
    const key = /(?:^|\s)href=["']\/chapter\/([1-9]\d{0,18})["']/.exec(match[1])?.[1];
    if (!key) return fail();
    if (chapters.has(key)) continue;
    const begin = match.index + match[0].length;
    const close = grid.indexOf('<', begin);
    if (close < 0 || !grid.startsWith('</a>', close)) return fail();
    const title = clean(decode(grid.slice(begin, close)));
    if (!title || chapters.size >= 10000) return fail();
    chapters.set(key, { key, title });
  }
  return chapters.size ? done([...chapters.values()]) : fail();
};

const openChapter = ({ mangaKey, chapterKey }) => validKey(mangaKey) &&
  typeof chapterKey === 'string' && /^[1-9]\d{0,18}$/.test(chapterKey)
  ? get('/chapter/' + chapterKey, { key: mangaKey }) : fail();

const readPages = (html, { key }) => {
  const root = __domParse(html.slice(Math.max(0, html.indexOf('<body'))).split('<script', 1)[0]);
  // 阅读页返回链接使用数字作品 ID，站点没有提供对应的拼音别名。
  if (/^\d+$/.test(key)) {
    const link = __domSelectOne(root, 'a[href^="/comic/"]');
    if (link === null || __domAttr(link, 'href') !== '/comic/' + key) return fail();
  }
  const images = __domSelect(root, '#reader-container img.manga-img');
  const total = __domSelect(root, '#pageSelector option').length;
  if (!images.length || (total && total !== images.length)) return fail();
  const ordered = new Array(images.length);
  for (const image of images) {
    const index = __domAttr(image, 'data-index');
    if (!/^(?:0|[1-9]\d{0,3})$/.test(index) || Number(index) >= images.length || ordered[index]) return fail();
    const url = __domAttr(image, 'data-src') || __domAttr(image, 'src');
    if (!url || url.length > 4096) return fail();
    ordered[index] = url;
  }
  const pages = new Set();
  for (const url of ordered) {
    // 站点把推荐封面也编入页码，正文只在 scomic 路径。
    if (isCover(url)) continue;
    if (!/^https:\/\/s[12]\.bzcdn\.net\/scomic\/(?:[\w-]+\/)+[\w-]+\.(?:jpg|jpeg|png|webp)$/.test(url)) return fail();
    pages.add(url);
  }
  return pages.size && pages.size < 10000 ? done([...pages]) : fail();
};

defineMangaSource({
  popular: fromHtml(listRequest('popular'), readList),
  latest: fromHtml(listRequest('latest'), readList),
  search: fromHtml(listRequest('search'), readList),
  filters: () => done(FILTERS),
  details: fromHtml(openBook, readDetails),
  chapters: fromHtml(openBook, readChapters),
  pages: fromHtml(openChapter, readPages),
  resolveLink,
});
