const SITES = [
  { host: 'www.mangabz.com', suffix: 'bz', prefix: 'MANGABZ' },
  { host: 'www.xmanhua.com', suffix: 'xm', prefix: 'XMANHUA' },
  { host: 'www.yymanhua.com', suffix: 'yy', prefix: 'YYMANHUA' },
];
const FILTERS = [
  { id: 'genre', label: '题材', type: 'select', options: ['0', '31', '26', '1', '2', '25', '11', '17', '15', '34'],
    optionLabels: { '0': '全部题材', '31': '热血', '26': '恋爱', '1': '校园', '2': '冒险', '25': '科幻', '11': '生活', '17': '悬疑', '15': '魔法', '34': '运动' } },
  { id: 'status', label: '状态', type: 'select', options: ['0', '1', '2'],
    optionLabels: { '0': '全部状态', '1': '连载中', '2': '已完结' } },
  { id: 'sort', label: '排序', type: 'sort', options: ['10', '2'],
    optionLabels: { '10': '人气排行', '2': '最近更新' } },
];
const BOOK_KEY = /^([1-9]\d{0,9})bz$/;
const CHAPTER_KEY = /^m([1-9]\d{0,9})$/;

const done = value => ({ type: 'Done', value });
const fail = code => ({ type: 'Fail', code });
const siteOf = input => SITES.find(site => site.host === input.preferences?.siteHost) || SITES[0];
const clean = (text, limit) => text.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, limit);

const get = (uri, continuation = {}, headers = { Accept: 'text/html' }) => ({
  type: 'NeedHttp',
  plan: { method: 'GET', uri, headers, responseEncoding: 'utf-8' },
  continuation,
});

const request = (start, read) => (input, state) => {
  const site = siteOf(input);
  if (state === null) return start(input, site);
  const { status, body } = input.response;
  if (status === 429) return fail('rateLimited');
  if (status === 401) return fail('unauthorized');
  if (status === 403) return fail('restricted');
  if (status !== 200) return fail('network');
  if (typeof body !== 'string') return fail('corrupt');
  return read(body, state, site);
};

// 各站共用数字 ID。书架统一保留主站书键，请求时才换成所选线路的后缀。
const bookKey = (url, host) => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return null;
  const absolute = host && url.startsWith('/') ? 'https://' + host + url : url;
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/([1-9]\d{0,9})(bz|xm|yy)\/?(?:[?#].*)?$/i.exec(absolute);
  if (!match || !SITES.some(site => site.host === match[1].toLowerCase() && site.suffix === match[3])) return null;
  return match[2] + 'bz';
};

const resolveLink = input => {
  const mangaKey = bookKey(input.url);
  return done(mangaKey ? { mangaKey } : null);
};

const textOf = (root, selector, limit) => {
  const node = __domSelectOne(root, selector);
  return node === null ? '' : clean(__domText(node), limit);
};

const addCover = (item, node, site) => {
  if (node === null) return;
  const cover = /^https:\/\/cover(\d*)\.([a-z.]+)(\/\d+\/\d+\/[\w-]+\.(?:jpe?g|png|webp))$/.exec(__domAttr(node, 'src'));
  if (!cover || cover[2] !== site.host.slice(4)) return;
  // 旧封面在编号图床之间轮换，统一访问同站的 cover1。无编号图床没有这批文件。
  item.cover = 'https://' + (cover[1] ? 'cover1.' : 'cover.') + cover[2] + cover[3];
};

const openList = method => (input, site) => {
  const page = input.cursor || '1';
  if (!/^[1-9]\d{0,5}$/.test(page)) return fail('corrupt');
  const origin = 'https://' + site.host;
  if (method === 'search') {
    const query = (input.query || '').trim();
    if (!query) return done({ items: [], nextCursor: null });
    return get(origin + '/search?title=' + __urlEncode(query) + '&page=' + page, { page: Number(page) });
  }
  const { genre = '0', status = '0' } = input.filters || {};
  const sort = method === 'latest' ? '2' : input.filters?.sort || '10';
  if (![genre, status, sort].every((value, index) => FILTERS[index].options.includes(value))) return fail('corrupt');
  return get(origin + '/manga-list-' + genre + '-' + status + '-' + sort + '-p' + page + '/', { page: Number(page) });
};

const readList = (body, { page }, site) => {
  const root = __domParse(body);
  const list = __domSelectOne(root, '.mh-list');
  if (list === null) return fail('corrupt');
  const items = [];
  const seen = new Set();
  const cards = __domSelect(list, '.mh-item');
  if (cards.length > 500) return fail('corrupt');
  for (const card of cards) {
    const link = __domSelectOne(card, '.title a');
    if (link === null) continue;
    const key = bookKey(__domAttr(link, 'href'), site.host);
    if (!key || seen.has(key)) continue;
    const title = clean(__domText(link), 256);
    if (!title) continue;
    const item = { key, title };
    addCover(item, __domSelectOne(card, 'img.mh-cover'), site);
    items.push(item);
    seen.add(key);
  }
  if (!items.length && (cards.length || __domText(list))) return fail('corrupt');
  const active = textOf(root, '.page-pagination .active', 8);
  if (active && Number(active) !== page) return fail('corrupt');
  const next = page + 1;
  const hasNext = items.length && __domSelect(root, '.page-pagination a').some(link => {
    const path = __domAttr(link, 'href') || '';
    return path.endsWith('-p' + next + '/') || path.endsWith('&page=' + next);
  });
  return done({ items, nextCursor: hasNext ? String(next) : null });
};

// 详情与章节始终发出同一份 GET，供宿主在同步时复用。
const openBook = ({ mangaKey }, site) => {
  const match = BOOK_KEY.exec(mangaKey);
  if (!match) return fail('corrupt');
  return get('https://' + site.host + '/' + match[1] + site.suffix + '/', { key: mangaKey });
};

const readDetails = (body, { key }, site) => {
  const end = body.indexOf('id="chapterlistload"');
  const root = __domParse(body.slice(0, end < 0 ? 65536 : end));
  const title = textOf(root, '.detail-info-title', 256);
  if (!title) return fail('corrupt');
  const item = { key, title };
  addCover(item, __domSelectOne(root, 'img.detail-info-cover'), site);
  const labels = selector => __domSelect(root, '.detail-info-tip ' + selector).slice(0, 32)
    .map(node => clean(__domText(node), 48)).filter(Boolean);
  const author = labels('a').join('、').slice(0, 256);
  if (author) item.author = author;
  const tags = labels('.item');
  if (tags.length) item.tags = tags;
  const status = textOf(root, '.detail-info-tip span span', 64);
  if (/完[結结]/.test(status)) item.status = 'completed';
  if (/[連连][載载]/.test(status)) item.status = 'ongoing';
  const description = textOf(root, '.detail-info-content', 4096).replace(/\[[+-](?:展[開开]|折[疊叠])\]/g, '');
  if (description) item.description = description;
  return done(item);
};

// 长篇逐个读取目录锚点，避免隐藏章节超出 DOM 助手调用上限。页数在标题后的 span 内。
const readChapters = body => {
  const start = body.indexOf('id="chapterlistload"');
  if (start < 0) return fail('corrupt');
  const end = body.indexOf('</div>', start);
  if (end < 0) return fail('corrupt');
  const section = body.slice(start, end);
  const anchors = /<a\b([^<>]*)>([^<>]*)/gi;
  const boundary = /<a\b|<\/a>/gi;
  const chapters = [];
  const seen = new Set();
  let match;
  while ((match = anchors.exec(section)) !== null) {
    if (!match[1].includes('detail-list-form-item')) continue;
    boundary.lastIndex = anchors.lastIndex;
    const close = boundary.exec(section);
    if (!close || close[0][1] !== '/') return fail('corrupt');
    anchors.lastIndex = boundary.lastIndex;
    const link = /\bhref="\/(m[1-9]\d{0,9})\/"/.exec(match[1]);
    if (!link) return fail('corrupt');
    const key = link[1];
    if (seen.has(key)) continue;
    const title = clean(match[2].replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, entity => ({
      '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ',
    })[entity]), 200);
    if (!title || chapters.length >= 10000) return fail('corrupt');
    seen.add(key);
    chapters.push({ key, title });
  }
  return chapters.length ? done(chapters.reverse()) : fail('corrupt');
};

const openChapter = ({ mangaKey, chapterKey }, site) => {
  if (!BOOK_KEY.test(mangaKey) || !CHAPTER_KEY.test(chapterKey)) return fail('corrupt');
  return get('https://' + site.host + '/' + chapterKey + '/', { mangaKey, chapterKey });
};

const readPages = (body, { mangaKey, chapterKey }, site) => {
  const values = Object.create(null);
  const fields = new RegExp('\\b' + site.prefix + '_(CID|MID|IMAGE_COUNT|VIEWSIGN_DT|VIEWSIGN)\\s*=\\s*["\\x27]?([^;"\\x27]{1,128})["\\x27]?\\s*;', 'g');
  let match;
  while ((match = fields.exec(body)) !== null) values[match[1]] = match[2].trim();
  const { CID, MID, IMAGE_COUNT, VIEWSIGN_DT, VIEWSIGN } = values;
  if ('m' + CID !== chapterKey || MID + 'bz' !== mangaKey || !/^[1-9]\d{0,3}$/.test(IMAGE_COUNT) ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(VIEWSIGN_DT) || !/^[\da-f]{32}$/i.test(VIEWSIGN)) return fail('corrupt');
  const referer = 'https://' + site.host + '/' + chapterKey + '/';
  const prefix = referer + 'chapterimage.ashx?cid=' + CID + '&page=';
  const suffix = '&key=&_cid=' + CID + '&_mid=' + MID + '&_dt=' + __urlEncode(VIEWSIGN_DT) + '&_sign=' + VIEWSIGN;
  return done(Array.from({ length: Number(IMAGE_COUNT) }, (_, index) => ({
    url: prefix + (index + 1) + suffix, headers: { Referer: referer },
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

// 只接受 pages 生成的地址，线路和来源头跟随页面，避免切换偏好后读错站点。
const openImage = ({ uri }) => {
  if (typeof uri !== 'string' || uri.length > 512) return fail('corrupt');
  const match = /^(https:\/\/([a-z.]+)\/m([1-9]\d{0,9})\/)chapterimage\.ashx\?cid=\3&page=[1-9]\d{0,3}&key=&_cid=\3&_mid=([1-9]\d{0,9})&_dt=\d{4}-\d\d-\d\d(?:\+|%20)\d\d%3A\d\d%3A\d\d&_sign=[\da-fA-F]{32}$/.exec(uri);
  if (!match || !SITES.some(site => site.host === match[2])) return fail('corrupt');
  const [, referer, host, chapterId, mangaId] = match;
  return get(uri, { referer, host, chapterId, mangaId }, { Referer: referer, 'X-Requested-With': 'XMLHttpRequest' });
};

const readImage = (body, { referer, host, chapterId, mangaId }) => {
  const script = unpack(body);
  const base = /\bpix\s*=\s*["'](https:\/\/image\.[a-z.]+\/\d+\/(\d+)\/(\d+))["']/.exec(script);
  const file = /\bpvalue\s*=\s*\[\s*["'](\/[\w-]+\.(?:jpe?g|png|webp))["']/.exec(script);
  const cid = /\bcid\s*=\s*(\d+)\s*;/.exec(script);
  const key = /\bkey\s*=\s*['"]([\da-fA-F]{32})['"]/.exec(script);
  if (!base || !base[1].startsWith('https://image.' + host.slice(4) + '/') ||
      base[2] !== mangaId || base[3] !== chapterId || !file || !cid || cid[1] !== chapterId || !key) return fail('corrupt');
  const url = base[1] + file[1] + '?cid=' + chapterId + '&key=' + key[1] + '&uk=';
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
