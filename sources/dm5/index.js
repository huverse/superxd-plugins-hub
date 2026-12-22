const SITES = ['www.dm5.com', 'www.dm5.cn'];
const site = input => 'https://' + (SITES.includes(input.preferences?.siteHost) ? input.preferences.siteHost : SITES[0]);
const done = value => ({ type: 'Done', value });
const fail = code => ({ type: 'Fail', code });
const corrupt = () => fail('corrupt');

const filter = (id, label, options, labels) => ({
  id, label, type: id === 'sort' ? 'sort' : 'select', options,
  optionLabels: Object.fromEntries(options.map((value, index) => [value, labels[index]])),
});
const FILTERS = [
  filter('genre', '题材',
    ['0', '31', '26', '1', '3', '27', '2', '8', '25', '12', '17', '33', '37', '14', '15', '29', '20', '4', '30', '34', '36', '40', '61'],
    ['全部题材', '热血', '恋爱', '校园', '百合', '彩虹', '冒险', '后宫', '科幻', '战争', '悬疑', '推理', '搞笑', '奇幻', '魔法', '恐怖', '神鬼', '历史', '同人', '运动', '绅士', '机甲', '限制级']),
  filter('status', '状态', ['0', '1', '2'], ['全部状态', '连载中', '已完结']),
  filter('sort', '排序', ['10', '2', '18'], ['热门人气', '最近更新', '新品上架']),
];

const get = (uri, continuation, headers = { Accept: 'text/html' }) => ({
  type: 'NeedHttp',
  plan: { method: 'GET', uri, headers, responseEncoding: 'utf-8' },
  continuation,
});

const request = (start, parse) => (input, state) => {
  if (state === null) return start(input);
  const { status, body } = input.response;
  if (status === 429) return fail('rateLimited');
  if (status === 401) return fail('unauthorized');
  if (status === 403) return fail('restricted');
  if (status !== 200) return fail('network');
  return typeof body === 'string' ? parse(body, state) : corrupt();
};

// 站点也用 manhua- 前缀表示分类、排行和索引，不能把它们存成书键。
const CATEGORIES = new Set([
  'new', 'rank', 'jp', 'rexue', 'aiqing', 'xiaoyuan', 'baihe', 'caihong', 'maoxian',
  'hougong', 'kehuan', 'zhanzheng', 'xuanyi', 'zhentan', 'gaoxiao', 'qihuan', 'mofa',
  'kongbu', 'dongfangshengui', 'lishi', 'tongren', 'jingji', 'jiecao', 'jizhan', '18-x',
  'hktw', 'jpkr', 'china', 'euus', 'shaonan', 'shaonv', 'qingnian', '0-9',
]);
const validBook = key => typeof key === 'string' && key.length <= 512 && /^-?[a-z0-9][a-z0-9-]*$/.test(key) &&
  !/^(?:list(?:-|$)|[a-z]$)/.test(key) && !CATEGORIES.has(key);
const bookKey = url => {
  if (typeof url !== 'string' || url.length > 4096 || /[\\\s\x00-\x1f\x7f]/.test(url)) return null;
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/manhua-([^/?#]+)\/?(?:[?#].*)?$/i.exec(url);
  return match && SITES.includes(match[1].toLowerCase()) && validBook(match[2]) ? match[2] : null;
};
const resolveLink = input => {
  const mangaKey = bookKey(input.url);
  return done(mangaKey ? { mangaKey } : null);
};

const clean = (value, limit = 256) => value.replace(/<[^<>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&amp;/g, '&').replace(/https?:\/\/\S+/gi, '')
  .replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, limit);
const setCover = (item, url) => {
  if (url && /^https:\/\/mhfm[a-z0-9-]*\.cdndm5\.com\/\d+\/\d+\/[\w-]+\.(?:jpe?g|png|webp)$/i.test(url)) item.cover = url;
};
const readTitle = (node, selector) => {
  const title = __domSelectOne(node, selector);
  return title === null ? '' : clean(__domText(title));
};
const readBanner = (html, key) => {
  const start = html.indexOf('<div class="banner_detail_form"');
  if (start < 0) return null;
  const end = html.indexOf('<div class="bottom"', start);
  const banner = __domParse(html.slice(start, Math.min(start + 32768, end < 0 ? html.length : end)));
  const heading = __domSelectOne(banner, '.info .title');
  if (heading === null) return null;
  if (!key) {
    const link = __domSelectOne(heading, 'a');
    if (link === null) return null;
    key = bookKey('https://' + SITES[0] + __domAttr(link, 'href'));
  }
  const title = clean(__domInnerHtml(heading).split('<span', 1)[0]);
  if (!key || !title) return null;
  const item = { key, title };
  const image = __domSelectOne(banner, '.cover img');
  if (image !== null) setCover(item, __domAttr(image, 'src'));
  const names = selector => __domSelect(banner, selector).slice(0, 32)
    .map(node => clean(__domText(node), 48)).filter(Boolean);
  const author = names('.subtitle a').join('、').slice(0, 256);
  if (author) item.author = author;
  const status = readTitle(banner, '.tip .block span');
  if (status.includes('完结')) item.status = 'completed';
  else if (status.includes('连载')) item.status = 'ongoing';
  const tags = names('.tip a');
  if (tags.length) item.tags = tags;
  const description = __domSelectOne(banner, '.content');
  if (description !== null) item.description = clean(__domText(description), 4096);
  return item;
};

const openList = mode => input => {
  const page = input.cursor || '1';
  if (!/^[1-9]\d{0,4}$/.test(page)) return corrupt();
  const state = { page: Number(page), search: mode === 'search' };
  if (state.search) {
    const query = (input.query || '').trim();
    if (!query) return done({ items: [], nextCursor: null });
    return get(site(input) + '/search?title=' + __urlEncode(query) + '&page=' + page, state);
  }
  const values = FILTERS.map(field => {
    const value = input.filters?.[field.id];
    return field.options.includes(value) ? value : field.options[0];
  });
  const [genre, status, sort] = values;
  const order = mode === 'latest' ? '2' : sort;
  const path = '/manhua-list' + (genre === '0' ? '' : '-tag' + genre) +
    (status === '0' ? '' : '-st' + status) + (order === '10' ? '' : '-s' + order) +
    (page === '1' ? '' : '-p' + page) + '/';
  return get(site(input) + path, state);
};

const readList = (html, { page, search }) => {
  // 未命中时站点仍然展示推荐列表。精确命中作品则独立放在列表上方。
  if (search && html.includes('/search-not-found.png')) return done({ items: [], nextCursor: null });
  const featured = search && page === 1 ? readBanner(html) : null;
  const items = featured ? [featured] : [];
  const seen = new Set(items.map(item => item.key));
  const start = html.indexOf('<ul class="mh-list');
  const end = html.indexOf('</ul>', start);
  if (start < 0 || end < 0) return featured ? done({ items, nextCursor: null }) : corrupt();
  const cards = html.slice(start, end).split('<div class="mh-item ');
  if (cards.length > 501) return corrupt();
  for (const card of cards.slice(1)) {
    const link = /<a\b[^<>]*\shref="(\/manhua-[^"<>]+)"[^<>]*>([^<>]+)<\/a>/.exec(card);
    if (!link) continue;
    const key = bookKey('https://' + SITES[0] + link[1]);
    const title = clean(link[2]);
    if (!key || !title || seen.has(key)) continue;
    const item = { key, title };
    setCover(item, /background-image:\s*url\(([^)\s]+)\)/.exec(card)?.[1]);
    seen.add(key);
    items.push(item);
  }
  if (!items.length && (cards.length > 1 || !html.includes('/search-empty.png'))) return corrupt();
  const pager = html.slice(end, end + 8192);
  const active = /class="active"[^<>]*>\s*(\d+)\s*<\/a>/.exec(pager);
  if (active && Number(active[1]) !== page) return corrupt();
  const next = String(page + 1);
  const more = search ? pager.includes('&page=' + next + '"') : pager.includes('data-index="' + next + '"');
  return done({ items, nextCursor: items.length && more ? next : null });
};

// 详情与章节共享完全相同的请求计划。同步书架时由宿主复用这次 GET。
const openBook = input => validBook(input.mangaKey)
  ? get(site(input) + '/manhua-' + input.mangaKey + '/', { key: input.mangaKey })
  : corrupt();
const readDetails = (html, { key }) => {
  const item = readBanner(html, key);
  return item ? done(item) : corrupt();
};

const readChapters = html => {
  const start = html.indexOf('id="chapterlistload"');
  if (start < 0) return corrupt();
  const end = html.indexOf('<script', start);
  const heading = html.slice(Math.max(0, start - 4096), start);
  const descending = /class="order[^"]*"[^<>]*>\s*倒序/.test(heading);
  const titles = Object.create(null);
  for (const match of heading.matchAll(/'detail-list-select-(\d+)'[^<>]*>([^<>]+)<span>/g)) {
    titles[match[1]] = clean(match[2], 120);
  }

  // 大目录把折叠章节放在嵌套的 ul.chapteritem 中。只在下一个分组处切段。
  const groups = html.slice(start, end < 0 ? html.length : end)
    .split(/<ul\b[^<>]*\bid="detail-list-select-(\d+)"[^<>]*>/);
  const seen = new Set();
  const chapters = [];
  let locked = false;
  for (let index = 1; index < groups.length; index += 2) {
    const scanlator = titles[groups[index]];
    const rows = [];
    const group = groups[index + 1];
    const links = /<a\b[^<>]*\shref="\/(m[1-9]\d{0,11})\/"[^<>]*>/g;
    const boundary = /<a\b|<\/a>/g;
    let link;
    while ((link = links.exec(group))) {
      boundary.lastIndex = links.lastIndex;
      const close = boundary.exec(group);
      if (!close || close[0] !== '</a>') return corrupt();
      const content = group.slice(links.lastIndex, close.index);
      links.lastIndex = boundary.lastIndex;
      if (/(?:detail|view)-lock/.test(content)) {
        locked = true;
        continue;
      }
      const key = link[1];
      if (seen.has(key)) continue;
      // 带缩略图的章节卡片还包含日期。两种模板都要去掉标题后的页数。
      const label = /<p class="title\b[^"]*">([^<>]+)/.exec(content)?.[1] || content.split('<', 1)[0];
      const title = clean(label);
      if (!title) return corrupt();
      rows.push(scanlator ? { key, title, scanlator } : { key, title });
      seen.add(key);
      if (seen.size > 10000) return corrupt();
    }
    chapters.push(...(descending ? rows.reverse() : rows));
  }
  return chapters.length ? done(chapters) : fail(locked ? 'restricted' : 'corrupt');
};

const openChapter = input => {
  const { mangaKey, chapterKey } = input;
  if (!validBook(mangaKey) || !/^m[1-9]\d{0,11}$/.test(chapterKey)) return corrupt();
  const referer = site(input) + '/' + chapterKey + '/';
  return get(referer, { referer, mangaKey, chapterKey });
};

const readPages = (html, { referer, mangaKey, chapterKey }) => {
  if (/\bDM5_ISNEED\s*=\s*["']?true|class="view-pay\b/i.test(html)) return fail('restricted');
  const back = /href="\/manhua-([^"<>]+)\/"\s+class="back"/.exec(html);
  if (back && back[1] !== mangaKey) return corrupt();
  const fields = Object.create(null);
  for (const match of html.matchAll(/\bDM5_(CID|MID|IMAGE_COUNT|VIEWSIGN_DT|VIEWSIGN)\s*=\s*["']?([^;"'\r\n]{1,128})["']?\s*;/g)) {
    fields[match[1]] = match[2].trim();
  }
  const { CID, MID, IMAGE_COUNT, VIEWSIGN_DT, VIEWSIGN } = fields;
  if ('m' + CID !== chapterKey || !/^[1-9]\d{0,11}$/.test(MID) || !/^[1-9]\d{0,3}$/.test(IMAGE_COUNT) ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(VIEWSIGN_DT) ||
      !/^[\da-f]{32}$/i.test(VIEWSIGN)) return corrupt();
  const base = referer + 'chapterfun.ashx?cid=' + CID + '&page=';
  const query = '&key=&language=1&gtk=6&_cid=' + CID + '&_mid=' + MID +
    '&_dt=' + __urlEncode(VIEWSIGN_DT) + '&_sign=' + VIEWSIGN;
  return done(Array.from({ length: Number(IMAGE_COUNT) }, (_, index) => ({
    url: base + (index + 1) + query, headers: { Referer: referer },
  })));
};

// 只读 Packer 的数据参数。限制字典和输入大小，按原文单次替换，绝不运行远端脚本。
const unpack = body => {
  if (body.length > 8192) return '';
  const packed = /\}\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([^']*)'\.split\('\|'\)/.exec(body);
  if (!packed) return '';
  const radix = Number(packed[2]);
  const words = packed[4].split('|');
  if (radix < 2 || radix > 62 || words.length !== Number(packed[3]) ||
      words.length > 256 || words.some(word => word.length > 128)) return '';
  const digits = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const dictionary = Object.create(null);
  for (let index = 0; index < words.length; index++) {
    if (!words[index]) continue;
    let code = '';
    let value = index;
    do {
      code = digits[value % radix] + code;
      value = Math.floor(value / radix);
    } while (value);
    dictionary[code] = words[index];
  }
  return packed[1].replace(/\\(['\\])/g, '$1').replace(/\b\w+\b/g, code => dictionary[code] || code);
};

// 只接收 pages 生成的本章请求。图片入口也能在手动切换主站后解析已有的页码。
const openImage = ({ uri }) => {
  if (typeof uri !== 'string' || uri.length > 512) return corrupt();
  const match = /^(https:\/\/([a-z0-9.]+)\/m([1-9]\d{0,11})\/)chapterfun\.ashx\?cid=\3&page=[1-9]\d{0,3}&key=&language=1&gtk=6&_cid=\3&_mid=([1-9]\d{0,11})&_dt=\d{4}-\d{2}-\d{2}(?:\+|%20)\d{2}%3A\d{2}%3A\d{2}&_sign=[a-fA-F0-9]{32}$/.exec(uri);
  if (!match || !SITES.includes(match[2])) return corrupt();
  const [, referer, , chapterId, mangaId] = match;
  return get(uri, { referer, chapterId, mangaId }, {
    Referer: referer, 'X-Requested-With': 'XMLHttpRequest',
  });
};

const readImage = (body, { referer, chapterId, mangaId }) => {
  const data = unpack(body);
  const cid = /\bcid\s*=\s*(\d+)\s*;/.exec(data)?.[1];
  const key = /\bkey\s*=\s*['"]([a-fA-F0-9]{32})['"]/.exec(data)?.[1];
  const base = /\bpix\s*=\s*['"](https:\/\/[a-z0-9-]+\.cdndm5\.com)(\/[^"'?#\\]{1,512})['"]/.exec(data);
  const path = /\bpvalue\s*=\s*\[\s*['"](\/[\w-]+\.(?:jpe?g|webp|png))['"]/.exec(data)?.[1];
  if (cid !== chapterId || !key || !path || !base) return corrupt();
  // 新版目录含作品号和章节号，旧卷以拼音首字母、书名和卷名分层。
  let directory = base[2];
  if (/^\/[a-z]\/[\w\u3400-\u9fff -]+\/[\w\u3400-\u9fff -]+$/i.test(directory)) {
    directory = directory.split('/').map(part => __urlEncode(part).replace(/\+/g, '%20')).join('/');
  } else if (!/^\/\d+\/\d+\/\d+$/.test(directory) || !directory.endsWith('/' + mangaId + '/' + chapterId)) {
    return corrupt();
  }
  const url = base[1] + directory + path + '?cid=' + cid + '&key=' + key;
  return done({ url, headers: { Referer: referer } });
};

defineMangaSource({
  popular: request(openList('popular'), readList),
  latest: request(openList('latest'), readList),
  search: request(openList('search'), readList),
  filters: () => done(FILTERS),
  details: request(openBook, readDetails),
  chapters: request(openBook, readChapters),
  pages: request(openChapter, readPages),
  resolveImage: request(openImage, readImage),
  resolveLink,
});
