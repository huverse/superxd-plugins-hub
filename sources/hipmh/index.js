// 公开协议参考 LittleSurvival/copymanga-copy20 的 src/zh/hipmh。
const SITE = 'https://m.hipmh.com';
const API = 'https://hipapi1.s3file.top';
const READER = 'https://reader.hipmh.top';
const COVER = 'https://cover.s3imgs.top';
const LINES = {
  line1: ['https://hip-tx-1.s3imgs.top', 'https://hip-tx-s1.s3imgs.top'],
  line2: ['https://hip-cf-1.s3imgs.top', 'https://hip-cf-s1.s3imgs.top'],
};
const FILTERS = [
  {
    id: 'browse', label: '榜单与分类', type: 'select',
    optionLabels: {
      '/popularity': '人气榜',
      '/weekly': '本周热门',
      '/': '首页推荐',
      '/#recent': '首页近期更新',
      '/new-releases': '最新上架',
      '/completed': '完结推荐',
      '/random': '随机作品',
      '/category/cn': '国漫',
      '/category/ko': '韩漫',
      '/category/jp': '日漫',
      '/genre/xi-tong': '系统',
      '/genre/xuan-huan': '玄幻',
      '/genre/chuan-yue': '穿越',
      '/genre/da-nv-zhu': '大女主',
      '/genre/ni-xi': '逆袭',
      '/genre/wu-xia': '武侠',
      '/genre/chong-sheng': '重生',
      '/genre/dong-zuo': '动作',
      '/genre/mao-xian': '冒险',
      '/genre/fu-chou': '复仇',
      '/genre/yi-neng': '异能',
      '/genre/ju-qing': '剧情',
      '/genre/gong-dou': '宫斗',
      '/tag/gao-fen-han-man': '高分韩漫',
      '/tag/gao-fen-guo-man': '高分国漫',
      '/tag/ren-qi-bang-xin-shang-bang': '人气榜新上榜',
      '/tag/wan-jie-bang-xin-shang-bang': '完结榜新上榜',
      '/status/ongoing': '连载中',
      '/status/completed': '已完结',
    },
    hint: '在热门中浏览榜单、题材和连载状态。输入关键词时只按关键词搜索。',
  },
  {
    id: 'sort', label: '分类排序', type: 'sort',
    optionLabels: {
      'updated': '最近更新',
      'popular': '人气最高',
      'latest': '最新上架',
    },
    hint: '仅用于分类、题材、标签和连载状态，榜单沿用站点排名。',
  },
].map(field => ({ ...field, options: Object.keys(field.optionLabels) }));

const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });
const get = (uri, continuation) => ({
  type: 'NeedHttp',
  plan: {
    method: 'GET', uri,
    headers: { Accept: uri.startsWith(API + '/') ? 'application/json' : 'text/html', Referer: SITE + '/' },
  },
  continuation,
});

const statusError = status => {
  if (status === 429) return fail('rateLimited');
  if (status === 401) return fail('unauthorized');
  if ([403, 404, 410].includes(status)) return fail('restricted');
  return fail('network');
};

const readResponse = (input, state, parse) => {
  const { status, body } = input.response;
  if (status !== 200) return statusError(status);
  if (typeof body !== 'string') return fail();
  if (!state.json) return parse(body);
  let result;
  try {
    result = JSON.parse(body);
  } catch {
    return fail();
  }
  if (!Number.isInteger(result?.code)) return fail();
  if (result.code !== 200) return statusError(result.code);
  return result.data && typeof result.data === 'object' ? parse(result.data) : fail();
};

const validKey = key => typeof key === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(key);
const clean = (raw, variant, limit = 512) => {
  if (typeof raw !== 'string') return '';
  const text = raw.slice(0, limit * 4).replace(/<[^<>]*>/g, ' ')
    .replace(/https?(?::\/\/|%3a)\S+|(?:api[_-]?key|token|password)\s*[=:]\s*\S+|\b(?:Basic|Bearer)\s+\S+/gi, ' ')
    .replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
  return translate(text.slice(0, limit), variant);
};

// 真站的 main 内还有脚本、SVG 和成百个装饰节点。整页建 DOM 会超过单步预算。
const mainHtml = html => {
  const start = html.indexOf('<main');
  const end = html.lastIndexOf('</main>');
  const body = start >= 0 && end > start ? html.slice(start, end) : html;
  return body.replace(/<script\b[^<>]*>[\s\S]*?<\/script>/gi, '');
};

const configTag = (html, name) => {
  const index = html.search(new RegExp('\\sid=["\']' + name + '["\']'));
  if (index < 0) return '';
  const start = html.lastIndexOf('<', index);
  const end = html.indexOf('>', index);
  return start >= 0 && end > index && end - start < 8192 ? html.slice(start, end + 1) : '';
};

// 介绍面板内有多层 div，按层数定位末尾，排除面板后的推荐作品。
const panel = (html, name) => {
  const tag = configTag(html, name);
  if (!tag) return '';
  const start = html.indexOf(tag) + tag.length;
  const body = html.slice(start, start + 65536);
  let depth = 1;
  for (const match of body.matchAll(/<\/?div\b[^<>]*>/g)) {
    depth += match[0][1] === '/' ? -1 : 1;
    if (depth === 0) return body.slice(0, match.index);
  }
  return '';
};

const entities = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', nbsp: ' ' };
const decodeText = text => text.replace(/&(amp|apos|quot|lt|gt|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});/g, (_, name) => {
  if (name[0] !== '#') return entities[name];
  const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
});

const attributes = tag => {
  const values = Object.create(null);
  const pattern = /\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of tag.matchAll(pattern)) values[match[1]] = decodeText(match[2] ?? match[3]);
  return values;
};

// 同一作品的榜单、接口、搜索后缀会不同。站点允许用独立的 mid 直接访问作品。
const bookKey = raw => {
  if (!validKey(raw) || raw === 'go') return null;
  const match = /^(bTo[A-Za-z0-9]+)-/.exec(raw);
  return match ? match[1] : raw;
};

const siteLink = url => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return null;
  const match = /^https:\/\/(?:m\.)?hipmh\.com(?::443)?(\/[^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(url);
  if (!match) return null;
  const path = match[1].replace(/^\/zh(?=\/)/, '').replace(/\/$/, '') || '/';
  const work = /^\/works\/([A-Za-z0-9_-]+)$/.exec(path);
  if (work) return { mangaKey: bookKey(work[1]) };
  const browse = path === '/' && match[3] === 'recent' ? '/#recent' : path;
  if (!FILTERS[0].options.includes(browse) && !categoryPath(browse)) return null;
  const sort = /(?:^|&)sort=(popular|latest|updated)(?:&|$)/.exec(match[2] || '');
  return { browse, sort: sort ? sort[1] : 'updated' };
};

const categoryPath = path => /^\/(category|genre|tag|status|author)\/[A-Za-z0-9_-]{1,160}$/.test(path);
const workLink = href => siteLink(href?.startsWith('/') ? SITE + href : href)?.mangaKey;

const imageUrl = (origin, raw, prefix) => {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 ||
      /[\s\\?#\x00-\x1f\x7f]|%(?:[01][\da-f]|25|2e|2f|3b|5c|7f)|(?:^|\/)\.\.?(?:[;/]|$)/i.test(raw)) return null;
  // 常规绝对地址和站内根路径无需跨桥解析。双斜线可能切换主机，交给宿主解析后再校验。
  const base = origin + prefix;
  let url;
  try {
    if (raw.startsWith(base)) url = raw;
    else if (raw.startsWith('/') && !raw.startsWith('//')) url = origin + raw;
    else url = __urlResolve(origin + '/', raw);
  } catch {
    return null;
  }
  return url.length <= 4096 && url.startsWith(base) && url.length > base.length ? url : null;
};

const summary = (key, rawTitle, rawCover, variant) => {
  const title = clean(rawTitle, variant);
  if (!key || !title || title === 'COVER IMAGE') return null;
  const cover = imageUrl(COVER, rawCover, '/');
  return cover ? { key, title, cover } : { key, title };
};

const pageResult = (items, state, hasNext) => done({
  items,
  nextCursor: hasNext && items.length ? (state.page + 1) + '-' + state.scope : null,
});

const apiList = (data, state, variant) => {
  const rows = state.search ? data.data : data.items;
  if (!Array.isArray(rows) || rows.length > 500 || data.page !== state.page ||
      !Number.isSafeInteger(data.total_pages) || data.total_pages < 0) return fail();
  const items = new Map();
  for (const row of rows) {
    const key = bookKey(state.search ? row?.id : row?.mid);
    if (!key || items.has(key)) continue;
    const item = summary(key, row.title, row.vertical_image_url || row.cover_image_url, variant);
    if (item) items.set(key, item);
  }
  if (rows.length && !items.size) return fail();
  return pageResult([...items.values()], state, data.page < data.total_pages);
};

const catalogue = (state, params = '') => get(API + '/v1/mangas?' + params +
  'sort=' + state.sort + '&page=' + state.page + '&per_page=18', { ...state, json: true });

// 分类 ID 取自页面，不能根据题材名称或显示顺序推算。
const category = (html, state) => {
  const config = attributes(configTag(html, 'manga-list-container'));
  let params = '';
  for (const field of ['genre', 'tag', 'category', 'author', 'status']) {
    const value = config[field === 'status' ? 'data-status' : 'data-' + field + '-id'];
    if (!value) continue;
    if (!validKey(value)) return fail();
    params += field + '=' + __urlEncode(value) + '&';
  }
  return params ? catalogue(state, params) : fail();
};

const htmlList = (html, state, variant) => {
  let body = mainHtml(html);
  const { browse, page } = state;
  if (categoryPath(browse)) return category(body, state);
  if (browse === '/random') {
    const count = Number(attributes(/<body\b[^<>]*>/.exec(html)?.[0] || '')['data-total-count']);
    if (!Number.isSafeInteger(count) || count < 1) return fail();
    return get(SITE + '/works/go?m=' + (1 + Math.floor(Math.random() * count)), { random: true });
  }
  const recent = browse === '/#recent';
  const home = browse === '/';
  if (recent) {
    const start = body.indexOf('recent-updates-list');
    const end = body.indexOf('</ul>', start);
    if (start < 0 || end < 0) return fail();
    body = body.slice(start, end);
  }
  let more = false;
  const items = new Map();
  for (const match of body.matchAll(/<a\s[^<>]*>/g)) {
    const link = attributes(match[0]);
    const classes = (link.class || '').split(/\s+/);
    if (classes.includes('pagination-next')) {
      more = !recent && !home && link['aria-disabled'] !== 'true' && link.href === browse + '?page=' + (page + 1);
      continue;
    }
    if (!recent && !classes.includes('manga-card-link') &&
        !(home && (classes.includes('featured-card-link') || classes.includes('banner-link')))) continue;
    const key = workLink(link.href);
    if (!key || items.has(key)) continue;
    if (items.size >= 500) return fail();
    const start = match.index + match[0].length;
    const card = body.slice(start, start + 8192).split('</a>', 1)[0];
    const image = attributes(/<img\s[^<>]*>/.exec(card)?.[0] || '');
    const heading = /<(?:h[23]|[\w-]+\s[^<>]*manga-card-title)[^<>]*>([^<]*)</.exec(card);
    const title = link['aria-label'] || (heading && decodeText(heading[1])) || image.alt;
    const item = summary(key, title, image.src, variant);
    if (item) items.set(key, item);
  }
  if (!items.size && !body.includes('暫無內容')) return fail();
  return pageResult([...items.values()], state, more);
};

const list = method => (input, state) => {
  const variant = input.preferences?.chineseVariant;
  if (state !== null) return readResponse(input, state, data => {
    if (state.json) return apiList(data, state, variant);
    if (state.random) {
      const key = workLink(input.response.uri);
      const item = key && readBook(mainHtml(data), key, variant);
      return item ? done({ items: [item], nextCursor: null }) : fail();
    }
    return htmlList(data, state, variant);
  });

  const query = method === 'search' ? input.query?.trim() : '';
  if (method === 'search' && !query) return done({ items: [], nextCursor: null });
  const { browse = '/popularity', sort = 'updated' } = method === 'popular' ? input.filters || {} : {};
  if ((!FILTERS[0].options.includes(browse) && !categoryPath(browse)) || !FILTERS[1].options.includes(sort)) return fail();
  const scope = __sha256(JSON.stringify([method, query, browse, sort])).slice(0, 12);
  const cursor = /^([1-9]\d{0,6})-([0-9a-f]{12})$/.exec(input.cursor || '');
  const page = cursor && cursor[2] === scope ? Number(cursor[1]) : 1;
  const next = { page, scope, browse, sort };
  if (query) return get(API + '/v1/search?q=' + __urlEncode(query) + '&page=' + page + '&page_size=20',
    { ...next, json: true, search: true });
  if (method === 'latest') return catalogue(next);
  const path = browse === '/#recent' ? '/' : browse;
  return get(SITE + path + (page > 1 ? '?page=' + page : ''), next);
};

const popular = list('popular');
const resolveLink = (input, state) => {
  if (state !== null) return popular(input, state);
  const link = siteLink(input.url);
  if (link?.browse) return popular({ ...input, filters: link }, null);
  return done(link?.mangaKey ? link : null);
};

// 独立调用都从作品页开始，Engine v2 同步时自动复用完全相同的 GET。
const openBook = ({ mangaKey }) => bookKey(mangaKey)
  ? get(SITE + '/works/' + mangaKey, { key: mangaKey }) : fail();

const readBook = (html, key, variant) => {
  const config = attributes(configTag(html, 'chapters-config'));
  if (config['data-mid'] !== bookKey(key)) return null;
  const heading = /<h1\b[^<>]*>([\s\S]*?)<\/h1>/.exec(html);
  if (!heading) return null;
  const book = summary(key, decodeText(heading[1]), config['data-cover'], variant);
  if (!book) return null;

  const authors = new Set();
  const tags = new Set();
  const links = /(<a\s[^<>]*>)([\s\S]*?)<\/a>/g;
  for (const match of html.matchAll(links)) {
    const link = attributes(match[1]);
    if (!link.href) continue;
    if (link.href.startsWith('/author/')) {
      const author = clean(decodeText(match[2]), variant);
      if (author) authors.add(author);
    } else if (/^\/(?:status\/)?ongoing$/.test(link.href) && link.title === '連載中') {
      book.status = 'ongoing';
    } else if (/^\/(?:status\/)?completed$/.test(link.href) && link.title === '完結') {
      book.status = 'completed';
    }
  }
  for (const match of panel(html, 'd-tab-info').matchAll(links)) {
    if (!attributes(match[1]).href?.startsWith('/tag/')) continue;
    const tag = clean(decodeText(match[2]), variant).replace(/^#/, '');
    if (tag && tags.size < 64) tags.add(tag);
  }
  if (authors.size) book.author = [...authors].join(', ').slice(0, 512);
  if (tags.size) book.tags = [...tags];

  const description = [];
  const content = panel(html, 'd-info-content');
  for (const paragraph of content.matchAll(/<p\b[^<>]*>([\s\S]*?)<\/p>/g)) {
    const text = clean(decodeText(paragraph[1]), variant, 4096);
    if (text) description.push(text);
  }
  const aliases = new Set();
  const aliasList = html.indexOf('data-alt-title-list');
  if (aliasList >= 0) {
    const section = html.slice(aliasList, aliasList + 24576).split('</div>', 1)[0];
    for (const match of section.matchAll(/<[\w-]+\s[^<>]*>/g)) {
      const alias = clean(attributes(match[0]).title, variant);
      if (alias) aliases.add(alias);
    }
  }
  if (aliases.size) description.push(translate('别名：', variant) + [...aliases].join(' / '));
  if (description.length) book.description = description.join('\n\n').slice(0, 4096);
  return book;
};

const details = (input, state) => {
  if (state === null) return openBook(input);
  return readResponse(input, state, html => {
    const book = readBook(mainHtml(html), state.key, input.preferences?.chineseVariant);
    return book ? done(book) : fail();
  });
};

const uploadedSeconds = raw => {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(raw)) return 0;
  const time = Date.parse(raw.replace(/\.\d+/, ''));
  return time > 0 ? time / 1000 : 0;
};

const utf8Bytes = text => {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      index++;
    } else {
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    }
  }
  return bytes;
};

const chapterRequest = state => {
  const json = JSON.stringify(state);
  if (json.length > 54 * 1024 || (json.length > 18 * 1024 && utf8Bytes(json) > 54 * 1024)) return fail();
  return get(API + '/v1/manga/chapters?mid=' + state.key + '&page=' + state.page + '&per_page=50&order=desc', state);
};

const chapters = (input, state) => {
  if (state === null) return openBook(input);
  return readResponse(input, state, data => {
    if (!state.json) {
      const key = attributes(configTag(mainHtml(data), 'chapters-config'))['data-mid'];
      if (!validKey(key) || key !== bookKey(state.key)) return fail();
      return chapterRequest({ key, page: 1, json: true, rows: [], prefix: '' });
    }

    const { page, total, total_pages: count, items } = data;
    if (page !== state.page || !Number.isInteger(count) || count < page || count > 19 ||
        !Number.isInteger(total) || total < 1 || total > count * 50 ||
        !Array.isArray(items) || !items.length || items.length > 50 ||
        (page > 1 && (total !== state.total || count !== state.count))) return fail();

    // 长篇的 hid 有公共前缀。仅在续页时存一次，日期存秒，避免 64 KiB 截断。
    const rows = state.rows;
    const seen = new Set(rows.map(row => state.prefix + row[0]));
    const before = rows.length;
    let prefix = before ? state.prefix : items[0]?.hid;
    for (const item of items) {
      const key = item?.hid;
      if (!validKey(key)) return fail();
      if (seen.has(key)) continue;
      const title = clean(item.title, input.preferences?.chineseVariant);
      if (!title) return fail();
      seen.add(key);
      while (!key.startsWith(prefix)) prefix = prefix.slice(0, -1);
      rows.push([key, title, uploadedSeconds(item.updated_at)]);
    }
    if (rows.length === before || rows.length > total) return fail();
    for (let index = prefix === state.prefix ? before : 0; index < rows.length; index++) {
      const fullKey = index < before ? state.prefix + rows[index][0] : rows[index][0];
      rows[index][0] = fullKey.slice(prefix.length);
    }
    if (page < count) return chapterRequest({ ...state, page: page + 1, total, count, rows, prefix });
    if (rows.length !== total) return fail();
    return done(rows.map(([suffix, title, seconds]) => {
      const chapter = { key: prefix + suffix, title };
      if (seconds) chapter.uploadDate = seconds * 1000;
      return chapter;
    }));
  });
};

// 兼容公开阅读接口的两种图片列表载荷。字符串只还原为 UTF-8 JSON，不运行网页脚本。
const imageList = payload => {
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== 'string' || payload.length <= 10 || payload.length > 512 * 1024 ||
      !payload.startsWith('qM9') || !payload.endsWith('Z7')) return null;
  const size = payload.length - 10;
  const front = size - Math.floor(size / 3);
  const first = 3 + Math.floor(front / 2);
  const second = 5 + front;
  if (!payload.startsWith('Vx', first) || !payload.startsWith('pL0', second)) return null;
  const blocks = payload.slice(second + 3, -2) + payload.slice(3, first) + payload.slice(first + 2, second);
  const alphabet = '_-9876543210abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const standard = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let encoded = '';
  for (let index = 0; index < size; index++) {
    const start = index - index % 7;
    const offset = index % 14 < 7 ? index : Math.min(start + 7, size) - 1 - index % 7;
    const position = alphabet.indexOf(blocks[offset]);
    if (position < 0) return null;
    encoded += standard[position];
  }
  try {
    return JSON.parse(__base64Decode(encoded.padEnd(Math.ceil(size / 4) * 4, '=')));
  } catch {
    return null;
  }
};

const readPages = (data, state) => {
  if (String(data.manga_id) !== state.mangaId) return fail();
  const branch = data.line === 9 ? 1 : 0;
  if (!state.available[branch]) return fail();
  const images = imageList(data.images);
  if (!Array.isArray(images) || !images.length || images.length > 10000) return fail();
  // 部分章节的列表含一个非正文项。按站点页序计算索引，保留乘积的高位。
  if (data.order_id != null || data.sid != null) {
    const unsigned = number => Number.isInteger(number) && number >= 0 && number <= 0xffffffff;
    if (!unsigned(data.order_id) || !unsigned(data.sid)) return fail();
    const length = BigInt(images.length);
    const mask = (BigInt(data.sid) * 2654435761n ^ length * 2246822507n) % length;
    const skip = Number(BigInt(data.order_id) ^ mask);
    if (skip >= images.length) return fail();
    images.splice(skip, 1);
  }
  const origin = LINES[state.line][branch];
  const pages = new Map();
  for (const path of images) {
    const url = imageUrl(origin, path, '/i/');
    if (!url) return fail();
    if (!pages.has(url)) pages.set(url, { url, headers: { Referer: READER + '/' } });
  }
  return pages.size && pages.size < 10000 ? done([...pages.values()]) : fail();
};

const pages = (input, state) => {
  if (state === null) {
    if (!bookKey(input.mangaKey) || !validKey(input.chapterKey)) return fail();
    return get(READER + '/chapter/' + input.chapterKey, {});
  }
  return readResponse(input, state, data => {
    if (state.json) return readPages(data, state);
    const config = attributes(configTag(mainHtml(data), 'chapcontent'));
    const attribute = name => config['data-' + name];
    const chapter = attribute('frontend-hid');
    const mangaId = attribute('manga-id');
    const hid = attribute('api-hid');
    if (!validKey(hid) || chapter !== input.chapterKey || !/^\d{1,16}$/.test(mangaId) ||
        __base64Encode('m:' + mangaId).replace(/=+$/, '') !== bookKey(input.mangaKey)) return fail();
    const line = input.preferences?.readingLine === 'line2' ? 'line2' : 'line1';
    const base = name => attribute(name)?.replace(/\/$/, '');
    if (base('api-base-url-' + line) !== API) return fail();
    const available = LINES[line].map((origin, index) =>
      base('chapter-img-base-' + line + (index ? 's' : '')) === origin);
    if (!available.some(Boolean)) return fail();
    return get(API + '/v2/chapter?hid=' + hid, { json: true, line, mangaId, available });
  });
};

defineMangaSource({
  popular,
  latest: list('latest'),
  search: list('search'),
  filters: () => done(FILTERS),
  details,
  chapters,
  pages,
  resolveLink,
});

// 同文堂 tongwen-dict 1.0.2（MIT，见 LICENSE）。同一位置的字成对，单向异体字独立存放。
const SIMP_PAIRS =
  '㑇㖞㘎㤘㧏㧐㧟㭎㳠䁖䅟䌷䎬䏝䓖䙌䞍䥺䥽䦂䦃䦅䦆䦶䦷䲟䲡䲢䲣䴓䴔䴕䴖䴗䴘䴙䶮万与专业丛东丝丢两严丧个丰临为丽举么义乌乐乔习乡书买乱争于亏云亘亚产亩亲亵亿仅仆从仑仓仪们价众优会伛伞' +
  '伟传伤伥伦伧伪伫体佣佥侠侣侥侦侧侨侩侪侬俣俦俨俩俪俭债倾偬偻偾偿傥傧储傩儿兑兖党兰关兴兹养兽冁内冈册写军农冯冲决况冻净凄凉减凑凛几凤凫凭凯击凿刍划刘则刚创删别刬刭刹刽刿剀剂剐剑' +
  '剥剧劝办务劢动励劲劳势勋勚匀匦匮区医华协单卖占卢卤卧卫却卺厂厅历厉压厌厍厕厘厢厣厦厨厩厮县参叆叇双发变叙叠叶号叹叽吁后吓吕吗吨听启吴呐呒呓呕呖呗员呙呛呜咏咙咛咝响哑哒哓哔哕哗哙' +
  '哜哝哟唛唠唡唢唤啧啬啭啮啰啸喷喽喾嗫嗳嘘嘤嘱噜嚣团园囱围囵国图圆圣圹场坏块坚坛坜坝坞坟坠垄垆垒垦垩垫垭垲垴埘埙埚堑堕墒墙壮声壳壶处备复够头夸夹夺奁奂奋奖奥妆妇妈妩妪妫姗娄娅娆娇' +
  '娈娱娲娴婳婴婵婶媪嫒嫔嫱嬷孙学孪宁宝实宠审宪宫宽宾寝对寻导寿将尔尘尝尧尴尸尽层屉届属屡屦屿岁岂岖岗岘岚岛岭岽岿峃峄峡峣峤峥峦崂崃崭嵘嵚嵛嵝巅巩巯币帅师帏帐帘帜带帧帮帱帻帼幂并广' +
  '庄庆庐庑库应庙庞废庼廪开异弃弑张弥弪弯弹强归当录彦彻径徕忆忏忧忾怀态怂怃怄怅怆怜总怼怿恋恒恳恶恸恹恺恻恼恽悦悫悬悭悯惊惧惨惩惫惬惭惮惯愠愤愦愿慑懑懒懔戆戋戏戗战戬户扑执扩扪扫扬' +
  '扰抚抛抟抠抡抢护报担拟拢拣拥拦拧拨择挂挚挛挜挝挞挟挠挡挢挣挤挥挦捞损捡换捣据掳掴掷掸掺掼揽揿搀搁搂搅携摄摅摆摇摈摊撄撑撵撷撸撺擀擞攒敌敛数斋斓斩断无旧时旷昙昵昼昽显晋晒晓晔晕晖' +
  '暂暧术机杀杂权杆杠条来杨杩杰极构枞枢枣枥枧枨枪枫枭柜柠柽栀栅标栈栉栊栋栌栎栏树栖样栾桠桡桢档桤桥桦桧桨桩梦检棂椁椟椠椤椭楼榄榇榈榉槚槛槟槠横樯樱橥橱橹橼檐檩欢欤欧歼殁殇残殒殓殚' +
  '殡殴毁毂毕毙毡毵氇气氢氩氲汇汉汤汹沟没沣沤沥沦沧沨沩沪泄泞泪泶泷泸泺泻泼泽泾洁洒洼浃浅浆浇浈浉浊测浍济浏浐浑浒浓浔浕涌涛涝涞涟涠涡涢涣涤润涧涨涩渊渌渍渎渐渑渔渗温湾湿溃溅溆溇滗' +
  '滚滞滟滠满滢滤滥滦滨滩滪潆潇潋潍潜潴澜濑濒灏灭灯灵灾灿炀炉炖炜炝点炼炽烁烂烃烛烟烦烧烨烩烫烬热焕焖焘爱爷牍牦牵牺犊状犷犸犹狈狝狞独狭狮狯狰狱狲猃猎猕猡猪猫猬献獭玑玛玮环现玱玺珏' +
  '珐珑珲琎琏琐琼瑶瑷璎瓒瓮瓯电画畅畲畴疖疗疟疠疡疬疮疯疱疴痈痉痒痖痨痪痫痹瘅瘗瘘瘪瘫瘾瘿癞癣癫皑皱皲盏盐监盖盗盘眍眦眬着睁睐睑瞒瞩矫矶矾矿砀码砖砗砚砜砺砻砾础硕硖硗硙硚确硷碍碛碜' +
  '礼祎祯祷祸禀禄禅离秃秆种积称秽税稣稳穑穷窃窍窎窑窜窝窥窦窭竖竞笃笋笔笕笺笼笾筑筚筛筝筹签简箓箦箧箨箩箪箫篑篓篮篱簖籁籴类籼粜粝粤粪粮糁糇糍紧絷纠纡红纣纤纥约级纨纩纪纫纬纭纮纯纰' +
  '纱纲纳纴纵纶纷纸纹纺纼纽纾线绀绁绂练组绅细织终绉绊绋绌绍绎经绐绑绒结绔绕绖绗绘给绚绛络绝绞统绠绡绢绣绥绦继绨绩绪绫续绮绯绰绱绲绳维绵绶绷绸绺绻综绽绾绿缀缁缂缃缄缅缆缇缈缉缊缋缌' +
  '缍缎缏缑缒缓缔缕编缗缘缙缚缛缜缝缞缟缠缡缢缣缤缥缦缧缨缩缪缫缬缭缮缯缰缱缲缳缴缵罂网罗罚罢罴羁羟羡翘翚耢耧耸耻聂聋职聍联聩聪肃肠肤肮肾肿胀胁胆胜胧胨胪胫胶脉脍脏脐脑脓脔脚脱脶脸' +
  '腊腌腘腭腻腼腽腾膑膻臜舆舣舰舱舻艰艳艺节芈芗芜芦苁苇苈苋苌苍苎苏苹茎茏茑茔茕茧荆荐荚荛荜荞荟荠荡荣荤荥荦荧荨荩荪荫荬荭荮药莅莱莲莳莴莶获莸莹莺莼萚萝萤营萦萧萨葱蒇蒉蒋蒌蓝蓟蓠蓣' +
  '蓥蓦蔷蔹蔺蔼蕲蕴薮藓蘖虏虑虚虫虬虮虱虽虾虿蚀蚁蚂蚕蚬蛊蛎蛏蛮蛰蛱蛲蛳蛴蜕蜗蜡蝇蝈蝉蝎蝼蝾螨蟏蟮衅衔补衬衮袄袅袜袭装裆裢裣裤裥褛褴见观觃规觅视觇览觉觊觋觌觎觏觐觑觞触觯誉誊计订讣' +
  '认讥讦讧讨让讪讫训议讯记讲讳讴讵讶讷许讹论讻讼讽设访诀证诂诃评诅识诇诈诉诊诋诌词诎诏译诒诓诔试诖诗诘诙诚诛诜话诞诟诠诡询诣诤该详诧诨诩诫诬语诮误诰诱诲诳说诵诶请诸诹诺读诼诽课诿' +
  '谀谁谂调谄谅谆谇谈谉谊谋谌谍谎谏谐谑谒谓谔谕谖谗谘谙谚谛谜谝谞谟谠谡谢谣谤谥谦谧谨谩谪谫谬谭谮谯谰谱谲谳谴谵谶豮贝贞负贡财责贤败账货质贩贪贫贬购贮贯贰贱贲贳贴贵贶贷贸费贺贻贼贽' +
  '贾贿赀赁赂赃资赅赆赇赈赉赊赋赌赍赎赏赐赒赓赔赕赖赗赘赙赚赛赜赝赞赠赡赢赣赵赶趋趱趸跃跄跞践跷跸跹跻踊踌踪踬踯蹑蹒蹰蹿躏躜躯车轧轨轩轫转轭轮软轰轱轲轳轴轵轶轷轸轹轺轻轼载轾轿辁辂' +
  '较辄辅辆辇辈辉辊辋辍辎辏辐辑输辔辕辖辗辘辙辚辞辩辫边辽达迁过迈运还这进远违连迟迩迳迹适选逊递逦逻遗遥邓邝邬邮邹邺邻郏郐郑郓郦郧郸酝酱酽酾酿释里鉴銮錾钆钇针钉钊钋钌钍钎钏钐钒钓钔' +
  '钕钖钗钘钙钚钛钜钝钞钟钠钡钢钣钤钥钦钧钨钩钪钫钬钭钮钯钰钱钲钳钴钵钶钷钸钹钺钻钼钽钾钿铀铁铂铃铄铅铆铈铉铊铋铌铍铎铏铐铑铒铓铕铖铗铘铙铛铜铝铞铟铠铡铢铣铤铥铧铨铩铪铫铬铭铮铯铰' +
  '铱铲铳铴铵银铷铸铹铺铼铽链铿销锁锂锃锄锅锆锇锈锉锊锋锌锍锎锏锐锑锒锓锔锕锖锗锘错锚锛锝锞锟锡锢锣锤锥锦锧锨锩锪锫锬锭键锯锰锱锲锴锵锶锷锸锹锻锼锾锿镀镁镂镃镄镅镆镇镉镊镋镌镍镎镏' +
  '镐镑镒镓镔镕镖镗镘镙镚镛镜镝镞镟镡镢镣镤镥镦镧镨镩镪镫镬镭镮镯镰镱镲镳镴镶长门闩闪闫闭问闯闰闱闲闳间闵闶闷闸闹闺闻闼闽闾闿阀阁阂阃阄阅阆阈阉阊阋阌阍阎阏阐阑阒阔阕阖阗阙阚队阳阴' +
  '阵阶际陆陇陈陉陕陧陨险随隐隶隽难雏雠雳雾霁霉霭靓静靥鞑鞯韦韧韨韩韪韫韬韵页顶顷顸项顺须顼顽顾顿颀颁颂颃预颅领颇颈颉颊颋颌颍颏颐频颓颔颖颗题颙颛颜额颞颟颠颡颢颤颥颦颧风飑飒飓飔飕' +
  '飗飘飙飚飞飨餍饥饦饧饨饩饪饫饬饭饮饯饰饱饲饳饴饵饶饷饸饹饺饻饼饽饿馁馃馄馅馆馇馈馉馊馋馍馎馏馐馑馒馓馔馕马驭驮驯驰驱驳驴驵驶驷驸驹驺驻驼驽驾驿骀骁骂骄骅骆骇骈骊骋验骎骏骐骑骒骓' +
  '骖骗骘骚骛骜骝骞骟骠骡骢骣骤骥骧髅髋髌鬓魇魉鱼鱽鱿鲁鲂鲅鲆鲇鲈鲊鲋鲍鲎鲏鲐鲑鲒鲔鲕鲖鲗鲙鲚鲛鲜鲝鲞鲟鲠鲡鲢鲣鲤鲥鲦鲧鲨鲩鲫鲭鲮鲰鲱鲲鲳鲴鲵鲷鲸鲺鲻鲼鲽鲿鳁鳃鳄鳅鳆鳇鳊鳋鳌鳍鳎鳏' +
  '鳐鳑鳒鳓鳔鳕鳖鳗鳘鳙鳛鳜鳝鳞鳟鳢鳣鸟鸠鸡鸢鸣鸥鸦鸧鸨鸩鸪鸫鸬鸭鸮鸯鸰鸱鸲鸳鸵鸶鸷鸸鸹鸺鸻鸼鸽鸾鸿鹁鹂鹃鹄鹅鹆鹇鹈鹉鹊鹋鹌鹎鹏鹐鹑鹒鹕鹖鹗鹘鹙鹚鹛鹜鹞鹡鹣鹤鹥鹦鹧鹨鹩鹪鹫鹬鹭鹯鹰' +
  '鹱鹳鹾麦麸黄黉黡黩黪黾鼋鼍鼹齐齑齿龀龃龄龅龆龇龈龉龊龋龌龙龚龛龟';
const TRAD_PAIRS =
  '㑳喎㘚㥮掆㩳擓棡澾瞜穇紬䎱膞藭䙡䝼釾鏺䥇鐯鐥钁䦛䦟鮣鰌鰧䱷鳾鵁鴷鶄鶪鷉鸊龑萬與專業叢東絲丟兩嚴喪個豐臨為麗舉麼義烏樂喬習鄉書買亂爭於虧雲亙亞產畝親褻億僅僕從侖倉儀們價眾優會傴傘' +
  '偉傳傷倀倫傖偽佇體傭僉俠侶僥偵側僑儈儕儂俁儔儼倆儷儉債傾傯僂僨償儻儐儲儺兒兌兗黨蘭關興茲養獸囅內岡冊寫軍農馮沖決況凍淨淒涼減湊凜幾鳳鳧憑凱擊鑿芻劃劉則剛創刪別剗剄剎劊劌剴劑剮劍' +
  '剝劇勸辦務勱動勵勁勞勢勳勩勻匭匱區醫華協單賣佔盧鹵臥衛卻巹廠廳歷厲壓厭厙廁釐廂厴廈廚廄廝縣參靉靆雙發變敘疊葉號嘆嘰籲後嚇呂嗎噸聽啟吳吶嘸囈嘔嚦唄員咼嗆嗚詠嚨嚀噝響啞噠嘵嗶噦嘩噲' +
  '嚌噥喲嘜嘮啢嗩喚嘖嗇囀齧囉嘯噴嘍嚳囁噯噓嚶囑嚕囂團園囪圍圇國圖圓聖壙場壞塊堅壇壢壩塢墳墜壟壚壘墾堊墊埡塏堖塒壎堝塹墮墑牆壯聲殼壺處備復夠頭誇夾奪奩奐奮獎奧妝婦媽嫵嫗媯姍婁婭嬈嬌' +
  '孌娛媧嫻嫿嬰嬋嬸媼嬡嬪嬙嬤孫學孿寧寶實寵審憲宮寬賓寢對尋導壽將爾塵嘗堯尷屍盡層屜屆屬屢屨嶼歲豈嶇崗峴嵐島嶺崠巋嶨嶧峽嶢嶠崢巒嶗崍嶄嶸嶔崳嶁巔鞏巰幣帥師幃帳簾幟帶幀幫幬幘幗冪並廣' +
  '莊慶廬廡庫應廟龐廢廎廩開異棄弒張彌弳彎彈強歸當錄彥徹徑徠憶懺憂愾懷態慫憮慪悵愴憐總懟懌戀恆懇惡慟懨愷惻惱惲悅愨懸慳憫驚懼慘懲憊愜慚憚慣慍憤憒願懾懣懶懍戇戔戲戧戰戩戶撲執擴捫掃揚' +
  '擾撫拋摶摳掄搶護報擔擬攏揀擁攔擰撥擇掛摯攣掗撾撻挾撓擋撟掙擠揮撏撈損撿換搗據擄摑擲撣摻摜攬撳攙擱摟攪攜攝攄擺搖擯攤攖撐攆擷擼攛搟擻攢敵斂數齋斕斬斷無舊時曠曇暱晝曨顯晉曬曉曄暈暉' +
  '暫曖術機殺雜權桿槓條來楊榪傑極構樅樞棗櫪梘棖槍楓梟櫃檸檉梔柵標棧櫛櫳棟櫨櫟欄樹棲樣欒椏橈楨檔榿橋樺檜槳樁夢檢櫺槨櫝槧欏橢樓欖櫬櫚櫸檟檻檳櫧橫檣櫻櫫櫥櫓櫞簷檁歡歟歐殲歿殤殘殞殮殫' +
  '殯毆毀轂畢斃氈毿氌氣氫氬氳匯漢湯洶溝沒灃漚瀝淪滄渢溈滬洩濘淚澩瀧瀘濼瀉潑澤涇潔灑窪浹淺漿澆湞溮濁測澮濟瀏滻渾滸濃潯濜湧濤澇淶漣潿渦溳渙滌潤澗漲澀淵淥漬瀆漸澠漁滲溫灣濕潰濺漵漊潷' +
  '滾滯灩灄滿瀅濾濫灤濱灘澦瀠瀟瀲濰潛瀦瀾瀨瀕灝滅燈靈災燦煬爐燉煒熗點煉熾爍爛烴燭煙煩燒燁燴燙燼熱煥燜燾愛爺牘犛牽犧犢狀獷獁猶狽獮獰獨狹獅獪猙獄猻獫獵獼玀豬貓蝟獻獺璣瑪瑋環現瑲璽玨' +
  '琺瓏琿璡璉瑣瓊瑤璦瓔瓚甕甌電畫暢畬疇癤療瘧癘瘍癧瘡瘋皰痾癰痙癢瘂癆瘓癇痺癉瘞瘻癟癱癮癭癩癬癲皚皺皸盞鹽監蓋盜盤瞘眥矓著睜睞瞼瞞矚矯磯礬礦碭碼磚硨硯碸礪礱礫礎碩硤磽磑礄確鹼礙磧磣' +
  '禮禕禎禱禍稟祿禪離禿稈種積稱穢稅穌穩穡窮竊竅窵窯竄窩窺竇窶豎競篤筍筆筧箋籠籩築篳篩箏籌簽簡籙簀篋籜籮簞簫簣簍籃籬籪籟糴類秈糶糲粵糞糧糝餱餈緊縶糾紆紅紂纖紇約級紈纊紀紉緯紜紘純紕' +
  '紗綱納紝縱綸紛紙紋紡紖紐紓線紺紲紱練組紳細織終縐絆紼絀紹繹經紿綁絨結絝繞絰絎繪給絢絳絡絕絞統綆綃絹繡綏絛繼綈績緒綾續綺緋綽緔緄繩維綿綬繃綢綹綣綜綻綰綠綴緇緙緗緘緬纜緹緲緝縕繢緦' +
  '綞緞緶緱縋緩締縷編緡緣縉縛縟縝縫縗縞纏縭縊縑繽縹縵縲纓縮繆繅纈繚繕繒韁繾繰繯繳纘罌網羅罰罷羆羈羥羨翹翬耮耬聳恥聶聾職聹聯聵聰肅腸膚骯腎腫脹脅膽勝朧腖臚脛膠脈膾髒臍腦膿臠腳脫腡臉' +
  '臘醃膕顎膩靦膃騰臏羶臢輿艤艦艙艫艱豔藝節羋薌蕪蘆蓯葦藶莧萇蒼苧蘇蘋莖蘢蔦塋煢繭荊薦莢蕘蓽蕎薈薺蕩榮葷滎犖熒蕁藎蓀蔭蕒葒葤藥蒞萊蓮蒔萵薟獲蕕瑩鶯蓴蘀蘿螢營縈蕭薩蔥蕆蕢蔣蔞藍薊蘺蕷' +
  '鎣驀薔蘞藺藹蘄蘊藪蘚蘗虜慮虛蟲虯蟣蝨雖蝦蠆蝕蟻螞蠶蜆蠱蠣蟶蠻蟄蛺蟯螄蠐蛻蝸蠟蠅蟈蟬蠍螻蠑蟎蠨蟺釁銜補襯袞襖裊襪襲裝襠褳襝褲襉褸襤見觀覎規覓視覘覽覺覬覡覿覦覯覲覷觴觸觶譽謄計訂訃' +
  '認譏訐訌討讓訕訖訓議訊記講諱謳詎訝訥許訛論訩訟諷設訪訣證詁訶評詛識詗詐訴診詆謅詞詘詔譯詒誆誄試詿詩詰詼誠誅詵話誕詬詮詭詢詣諍該詳詫諢詡誡誣語誚誤誥誘誨誑說誦誒請諸諏諾讀諑誹課諉' +
  '諛誰諗調諂諒諄誶談讅誼謀諶諜謊諫諧謔謁謂諤諭諼讒諮諳諺諦謎諞諝謨讜謖謝謠謗謚謙謐謹謾謫譾謬譚譖譙讕譜譎讞譴譫讖豶貝貞負貢財責賢敗賬貨質販貪貧貶購貯貫貳賤賁貰貼貴貺貸貿費賀貽賊贄' +
  '賈賄貲賃賂贓資賅贐賕賑賚賒賦賭齎贖賞賜賙賡賠賧賴賵贅賻賺賽賾贋贊贈贍贏贛趙趕趨趲躉躍蹌躒踐蹺蹕躚躋踴躊蹤躓躑躡蹣躕躥躪躦軀車軋軌軒軔轉軛輪軟轟軲軻轤軸軹軼軤軫轢軺輕軾載輊轎輇輅' +
  '較輒輔輛輦輩輝輥輞輟輜輳輻輯輸轡轅轄輾轆轍轔辭辯辮邊遼達遷過邁運還這進遠違連遲邇逕跡適選遜遞邐邏遺遙鄧鄺鄔郵鄒鄴鄰郟鄶鄭鄆酈鄖鄲醞醬釅釃釀釋裡鑑鑾鏨釓釔針釘釗釙釕釷釺釧釤釩釣鍆' +
  '釹鍚釵鈃鈣鈈鈦鉅鈍鈔鐘鈉鋇鋼鈑鈐鑰欽鈞鎢鉤鈧鈁鈥鈄鈕鈀鈺錢鉦鉗鈷缽鈳鉕鈽鈸鉞鑽鉬鉭鉀鈿鈾鐵鉑鈴鑠鉛鉚鈰鉉鉈鉍鈮鈹鐸鉶銬銠鉺鋩銪鋮鋏鋣鐃鐺銅鋁銱銦鎧鍘銖銑鋌銩鏵銓鎩鉿銚鉻銘錚銫鉸' +
  '銥鏟銃鐋銨銀銣鑄鐒鋪錸鋱鏈鏗銷鎖鋰鋥鋤鍋鋯鋨鏽銼鋝鋒鋅鋶鐦鐧銳銻鋃鋟鋦錒錆鍺鍩錯錨錛鍀錁錕錫錮鑼錘錐錦鑕鍁錈鍃錇錟錠鍵鋸錳錙鍥鍇鏘鍶鍔鍤鍬鍛鎪鍰鎄鍍鎂鏤鎡鐨鎇鏌鎮鎘鑷钂鐫鎳鎿鎦' +
  '鎬鎊鎰鎵鑌鎔鏢鏜鏝鏍鏰鏞鏡鏑鏃鏇鐔鐝鐐鏷鑥鐓鑭鐠鑹鏹鐙鑊鐳鐶鐲鐮鐿鑔鑣鑞鑲長門閂閃閆閉問闖閏闈閒閎間閔閌悶閘鬧閨聞闥閩閭闓閥閣閡閫鬮閱閬閾閹閶鬩閿閽閻閼闡闌闃闊闋闔闐闕闞隊陽陰' +
  '陣階際陸隴陳陘陝隉隕險隨隱隸雋難雛讎靂霧霽黴靄靚靜靨韃韉韋韌韍韓韙韞韜韻頁頂頃頇項順須頊頑顧頓頎頒頌頏預顱領頗頸頡頰頲頜潁頦頤頻頹頷穎顆題顒顓顏額顳顢顛顙顥顫顬顰顴風颮颯颶颸颼' +
  '飀飄飆飈飛饗饜飢飥餳飩餼飪飫飭飯飲餞飾飽飼飿飴餌饒餉餄餎餃餏餅餑餓餒餜餛餡館餷饋餶餿饞饃餺餾饈饉饅饊饌饟馬馭馱馴馳驅駁驢駔駛駟駙駒騶駐駝駑駕驛駘驍罵驕驊駱駭駢驪騁驗駸駿騏騎騍騅' +
  '驂騙騭騷騖驁騮騫騸驃騾驄驏驟驥驤髏髖髕鬢魘魎魚魛魷魯魴鮁鮃鯰鱸鮓鮒鮑鱟鮍鮐鮭鮚鮪鮞鮦鰂鱠鱭鮫鮮鮺鯗鱘鯁鱺鰱鰹鯉鰣鰷鯀鯊鯇鯽鯖鯪鯫鯡鯤鯧鯝鯢鯛鯨鯴鯔鱝鰈鱨鰛鰓鱷鰍鰒鰉鯿鰠鰲鰭鰨鰥' +
  '鰩鰟鰜鰳鰾鱈鱉鰻鰵鱅鰼鱖鱔鱗鱒鱧鱣鳥鳩雞鳶鳴鷗鴉鶬鴇鴆鴣鶇鸕鴨鴞鴦鴒鴟鴝鴛鴕鷥鷙鴯鴰鵂鴴鵃鴿鸞鴻鵓鸝鵑鵠鵝鵒鷴鵜鵡鵲鶓鵪鵯鵬鵮鶉鶊鶘鶡鶚鶻鶖鶿鶥鶩鷂鶺鶼鶴鷖鸚鷓鷚鷯鷦鷲鷸鷺鸇鷹' +
  '鸌鸛鹺麥麩黃黌黶黷黲黽黿鼉鼴齊齏齒齔齟齡齙齠齜齦齬齪齲齷龍龔龕龜';

const TO_TRAD_SRC =
  '䜣䜩伲倮凇処凼剳勛勦叁哌唝嗬嚮囯坂垅奬寀尜峯崐巌幷彔彚捜旸暸朮桔榘槼歎氽沲浜渖溼炤煅爲牀獃珉琯産癡皰眎碱礡禰稭紥綫罎肀脣脩葯蔴蝰衆裏証贜赟躰郃郄醖鈈鈡鉆銼鋻錘録鑒锜锺閑閧靣鞒颚' +
  '馀騃鲶鶏鷄麽齶';
const TO_TRAD_DST =
  '訢讌你裸淞處幽劄勳剿參呱嗊呵向國阪壟獎采嘎峰崑巖並录彙搜暘瞭術橘矩規嘆汆沱濱瀋濕照鍛為床呆玟管產痴疱視鹼礴祢秸紮線罈聿唇修藥麻虺眾裡證贓贇體合隙醞鈽鐘鑽剉鑑鎚錄鑑錡鍾閒鬨面橇顎' +
  '餘呆鯰雞雞麼顎';

const TO_SIMP_SRC =
  '丼乾伕佈佪併侚侷係倖倣偪偺傚傢僊僞僣僱儅儘儸兇冑凅凈剉剋剷劄劻勗勛勣勦匋卄卬卹叡吋呎咷唝唸啓啗啣喫噁噹嚐嚙嚥嚮囌囓圏坵埜埼塗塚塤墫墻姦姪婬媮媿嫋嬝嬭孃寘屝崑崙嵒嶽巖幷幹庂廱弔彆' +
  '彙彚彫彿徬徵悽惇惷慄慇慼慾懃懞戉扐扞扱扺抃抔抴拑挌挶捨捲採揹搆搥搨搯搾摀摃撚撢撦擡擣攷旂旛昇晞晢晳晻暘暸曆曏朢朮杇枴柺栒桮梱楄楙楜榦槃樑樸橦檯櫂櫐欞欸歎殀殭殽毌毘毬氾汍汎汙沍泝' +
  '洟浬湣準溼滷潟澂澔澱濛濬瀁瀋瀰灕炤炰煖燄燐燬燻燿爲牠牴狚獃玅玆珪珮琱瑯璿瓖産甦甪疿痠痲痳瘉瘺癒癡癥皁盃盪睏睪瞇矇砲硃碕碪祂祅祇祐祼禦秏稜稨穀穨穫笻筴箄箇箠範篛篠篲簑籐籤籥粧糰紮' +
  '絃綑綫綵緻縚縯縳縴繈繙繫纍纔缾罈罦耑耡耤肏肐胇胊脣脩膆臕臙臟臺舋舖艣艷艸苺茍荅荳菫菴葯蒐蓆蔆蔔薑薙藷虖蜺蠔蠷衆衊衒衚衝衹袪裏製複褎襬襾覈覜觔觝託訢註証詶詻誌説諠謼譁譆譔譟譭讌讚' +
  '谿豖貍賸跼踡踫踰蹟蹠蹧輓迆迴迺週遊酖醆醜醱醼釆釦鉆鉋鉢銲銹鋻錶鍊鍼鍾鎌鎗鎚鐉鑒鑤鑪鑵閑閤闆闇闢阨阬阯陏陞隄隤隻霤鞦韆頫顔颱颳颺餔餘餚餬餵餽饑駮騃騣髣髮鬆鬍鬚鬥鬨鬱魨鴈鵰鶏鶱鷰鷳' +
  '鹹麵鼇鼕齣齶兀';
const TO_SIMP_DST =
  '井干夫布徊并徇局系幸仿逼咱效家仙伪僭雇当尽罗凶胄涸净锉克铲札匡勖勋绩剿陶廿昂恤睿寸尺啕嗊念启啖衔吃恶当尝啮咽向苏啮圈丘野崎涂冢埙樽墙奸侄淫偷愧袅袅奶娘置扉昆仑岩岳岩并干仄痈吊别' +
  '汇汇雕佛旁征凄敦蠢栗殷戚欲勤蒙钺仂捍插抵拚抱曳钳格局舍卷采背构捶打掏榨捂扛拈掸扯抬捣考旗幡升曦晰晰暗阳了历向望术圬拐拐旬杯捆匾茂胡干盘梁朴幢台棹累棂唉叹夭僵肴毋毗球泛丸泛污冱溯' +
  '涕里闵准湿卤舄澄浩淀蒙浚漾沈弥漓照炮暖焰磷毁熏耀为它抵旦呆妙兹圭佩雕琅璇镶产苏角痱酸麻麻愈瘘愈痴症皂杯荡困睾眯蒙炮朱崎砧他祆只佑裸御耗棱扁谷颓获筇策箅个棰范箬筱彗蓑藤签龠妆团扎' +
  '弦捆线彩致绦演缚纤襁翻系累才瓶坛罘端助藉操胳肺朐唇修嗉膘胭脏台衅铺橹艳艹莓苟答豆堇庵药搜席菱卜姜剃薯呼霓蚝蠼众蔑炫胡冲只祛里制复袖摆西核眺筋抵托欣注证酬咯志说喧呼哗嘻撰噪毁宴赞' +
  '溪亍狸剩局蜷碰逾迹跖糟挽迤回乃周游鸩盏丑发宴采扣钻刨钵焊锈鉴表炼针钟镰枪锤铣鉴刨炉罐闲合板暗辟厄坑址隋升堤颓只溜秋千俯颜台刮扬哺余肴糊喂馈饥驳呆鬃仿发松胡须斗哄郁豚雁雕鸡骞燕鹇' +
  '咸面鳌冬出腭兀';

// 只保留书名、简介中常见的双字例外，不处理图片、键和搜索词。
const TRADITIONAL_WORDS = {
  皇后: '皇后', 王后: '王后', 太后: '太后', 影后: '影后', 白发: '白髮', 长发: '長髮',
  发丝: '髮絲', 秀发: '秀髮', 黑发: '黑髮', 短发: '短髮', 发型: '髮型', 头发: '頭髮',
  发色: '髮色', 理发: '理髮', 台风: '颱風', 回复: '回覆', 重复: '重複', 复制: '複製',
  战斗: '戰鬥', 格斗: '格鬥', 决斗: '決鬥', 打斗: '打鬥', 争斗: '爭鬥', 斗士: '鬥士',
  奋斗: '奮鬥', 斗争: '鬥爭', 搏斗: '搏鬥', 斗气: '鬥氣', 激斗: '激鬥', 斗神: '鬥神',
  游戏: '遊戲', 游侠: '遊俠', 游记: '遊記', 游玩: '遊玩', 西游: '西遊', 旅游: '旅遊',
  英里: '英里', 千里: '千里', 万里: '萬里', 公里: '公里', 里程: '里程', 干掉: '幹掉',
  干杯: '乾杯', 干嘛: '幹嘛', 干净: '乾淨', 干活: '幹活', 干事: '幹事', 干部: '幹部',
  干面: '乾麵', 钟爱: '鍾愛', 钟情: '鍾情', 钟馗: '鍾馗', 只身: '隻身', 一只: '一隻',
  两只: '兩隻', 恶心: '噁心', 计划: '計畫', 了解: '瞭解', 干脆: '乾脆', 斗法: '鬥法',
  干爹: '乾爹', 干妈: '乾媽', 干儿: '乾兒', 舍弃: '捨棄', 舍得: '捨得', 舍命: '捨命',
  不舍: '不捨', 干涸: '乾涸', 干粮: '乾糧', 舍身: '捨身', 升华: '昇華', 念书: '唸書',
  有余: '有餘', 制造: '製造', 制作: '製作', 周刊: '週刊', 本周: '本週', 每周: '每週',
  周末: '週末', 上周: '上週', 胡子: '鬍子', 胡须: '鬍鬚', 几只: '幾隻', 银发: '銀髮',
  红发: '紅髮', 金发: '金髮', 美发: '美髮', 斗罗: '鬥羅', 斗破: '鬥破', 宫斗: '宮鬥',
  下周: '下週', 台词: '臺詞', 台湾: '臺灣', 舞台: '舞臺', 三只: '三隻', 面包: '麵包',
  面条: '麵條', 游龙: '遊龍',
};

const SIMPLIFIED_WORDS = {
  原著: '原著', 著作: '著作', 著者: '著者', 著名: '著名', 乾坤: '乾坤', 乾隆: '乾隆',
  著書: '著书', 著述: '著述', 名著: '名著', 巨著: '巨著', 編著: '编著',
};

// QuickJS 每步重新载入脚本，直接查字符串，避免为短标题重建整张字表。
const translate = (text, variant) => {
  if (!text) return text;
  const traditional = variant === 'traditional';
  const words = traditional ? TRADITIONAL_WORDS : SIMPLIFIED_WORDS;
  const source = traditional ? SIMP_PAIRS : TRAD_PAIRS;
  const target = traditional ? TRAD_PAIRS : SIMP_PAIRS;
  const extraSource = traditional ? TO_TRAD_SRC : TO_SIMP_SRC;
  const extraTarget = traditional ? TO_TRAD_DST : TO_SIMP_DST;
  let output = '';
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) < 0x3400) {
      output += text[index];
      continue;
    }
    const word = words[text.slice(index, index + 2)];
    if (word) {
      output += word;
      index++;
      continue;
    }
    const character = text[index];
    const position = source.indexOf(character);
    if (position >= 0) {
      output += target[position];
    } else {
      const extra = extraSource.indexOf(character);
      output += extra >= 0 ? extraTarget[extra] : character;
    }
  }
  return output;
};
