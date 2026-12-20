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
      /[\s\\#\x00-\x1f\x7f]|%(?:2f|5c|2e)|(?:^|\/)\.\.?(?:\/|$)/i.test(raw)) return null;
  try {
    const url = __urlResolve(origin + '/', raw);
    return url.startsWith(origin + prefix) && url.length > origin.length + prefix.length ? url : null;
  } catch {
    return null;
  }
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

const chapterRequest = state => {
  const json = JSON.stringify(state);
  if (json.length > 54 * 1024 || (json.length > 18 * 1024 && __hexEncode(json).length > 108 * 1024)) return fail();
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

// 同文堂 tongwen-dict 1.0.2（MIT，见 LICENSE）。可逆字对按简、繁交替存放，单向异体字独立处理。
const VARIANT_PAIRS =
  '㑇㑳㖞喎㘎㘚㤘㥮㧏掆㧐㩳㧟擓㭎棡㳠澾䁖瞜䅟穇䌷紬䎬䎱䏝膞䓖藭䙌䙡䞍䝼䥺釾䥽鏺䦂䥇䦃鐯䦅鐥䦆钁䦶䦛䦷䦟䲟鮣䲡鰌䲢鰧䲣䱷䴓鳾䴔鵁䴕鴷䴖鶄䴗鶪䴘鷉䴙鸊䶮龑万萬与與专專业業丛叢东東丝絲' +
  '丢丟两兩严嚴丧喪个個丰豐临臨为為丽麗举舉么麼义義乌烏乐樂乔喬习習乡鄉书書买買乱亂争爭于於亏虧云雲亘亙亚亞产產亩畝亲親亵褻亿億仅僅仆僕从從仑侖仓倉仪儀们們价價众眾优優会會伛傴伞傘' +
  '伟偉传傳伤傷伥倀伦倫伧傖伪偽伫佇体體佣傭佥僉侠俠侣侶侥僥侦偵侧側侨僑侩儈侪儕侬儂俣俁俦儔俨儼俩倆俪儷俭儉债債倾傾偬傯偻僂偾僨偿償傥儻傧儐储儲傩儺儿兒兑兌兖兗党黨兰蘭关關兴興兹茲' +
  '养養兽獸冁囅内內冈岡册冊写寫军軍农農冯馮冲沖决決况況冻凍净淨凄淒凉涼减減凑湊凛凜几幾凤鳳凫鳧凭憑凯凱击擊凿鑿刍芻划劃刘劉则則刚剛创創删刪别別刬剗刭剄刹剎刽劊刿劌剀剴剂劑剐剮剑劍' +
  '剥剝剧劇劝勸办辦务務劢勱动動励勵劲勁劳勞势勢勋勳勚勩匀勻匦匭匮匱区區医醫华華协協单單卖賣占佔卢盧卤鹵卧臥卫衛却卻卺巹厂廠厅廳历歷厉厲压壓厌厭厍厙厕廁厘釐厢廂厣厴厦廈厨廚厩廄厮廝' +
  '县縣参參叆靉叇靆双雙发發变變叙敘叠疊叶葉号號叹嘆叽嘰吁籲后後吓嚇吕呂吗嗎吨噸听聽启啟吴吳呐吶呒嘸呓囈呕嘔呖嚦呗唄员員呙咼呛嗆呜嗚咏詠咙嚨咛嚀咝噝响響哑啞哒噠哓嘵哔嗶哕噦哗嘩哙噲' +
  '哜嚌哝噥哟喲唛嘜唠嘮唡啢唢嗩唤喚啧嘖啬嗇啭囀啮齧啰囉啸嘯喷噴喽嘍喾嚳嗫囁嗳噯嘘噓嘤嚶嘱囑噜嚕嚣囂团團园園囱囪围圍囵圇国國图圖圆圓圣聖圹壙场場坏壞块塊坚堅坛壇坜壢坝壩坞塢坟墳坠墜' +
  '垄壟垆壚垒壘垦墾垩堊垫墊垭埡垲塏垴堖埘塒埙壎埚堝堑塹堕墮墒墑墙牆壮壯声聲壳殼壶壺处處备備复復够夠头頭夸誇夹夾夺奪奁奩奂奐奋奮奖獎奥奧妆妝妇婦妈媽妩嫵妪嫗妫媯姗姍娄婁娅婭娆嬈娇嬌' +
  '娈孌娱娛娲媧娴嫻婳嫿婴嬰婵嬋婶嬸媪媼嫒嬡嫔嬪嫱嬙嬷嬤孙孫学學孪孿宁寧宝寶实實宠寵审審宪憲宫宮宽寬宾賓寝寢对對寻尋导導寿壽将將尔爾尘塵尝嘗尧堯尴尷尸屍尽盡层層屉屜届屆属屬屡屢屦屨' +
  '屿嶼岁歲岂豈岖嶇岗崗岘峴岚嵐岛島岭嶺岽崠岿巋峃嶨峄嶧峡峽峣嶢峤嶠峥崢峦巒崂嶗崃崍崭嶄嵘嶸嵚嶔嵛崳嵝嶁巅巔巩鞏巯巰币幣帅帥师師帏幃帐帳帘簾帜幟带帶帧幀帮幫帱幬帻幘帼幗幂冪并並广廣' +
  '庄莊庆慶庐廬庑廡库庫应應庙廟庞龐废廢庼廎廪廩开開异異弃棄弑弒张張弥彌弪弳弯彎弹彈强強归歸当當录錄彦彥彻徹径徑徕徠忆憶忏懺忧憂忾愾怀懷态態怂慫怃憮怄慪怅悵怆愴怜憐总總怼懟怿懌恋戀' +
  '恒恆恳懇恶惡恸慟恹懨恺愷恻惻恼惱恽惲悦悅悫愨悬懸悭慳悯憫惊驚惧懼惨慘惩懲惫憊惬愜惭慚惮憚惯慣愠慍愤憤愦憒愿願慑懾懑懣懒懶懔懍戆戇戋戔戏戲戗戧战戰戬戩户戶扑撲执執扩擴扪捫扫掃扬揚' +
  '扰擾抚撫抛拋抟摶抠摳抡掄抢搶护護报報担擔拟擬拢攏拣揀拥擁拦攔拧擰拨撥择擇挂掛挚摯挛攣挜掗挝撾挞撻挟挾挠撓挡擋挢撟挣掙挤擠挥揮挦撏捞撈损損捡撿换換捣搗据據掳擄掴摑掷擲掸撣掺摻掼摜' +
  '揽攬揿撳搀攙搁擱搂摟搅攪携攜摄攝摅攄摆擺摇搖摈擯摊攤撄攖撑撐撵攆撷擷撸擼撺攛擀搟擞擻攒攢敌敵敛斂数數斋齋斓斕斩斬断斷无無旧舊时時旷曠昙曇昵暱昼晝昽曨显顯晋晉晒曬晓曉晔曄晕暈晖暉' +
  '暂暫暧曖术術机機杀殺杂雜权權杆桿杠槓条條来來杨楊杩榪杰傑极極构構枞樅枢樞枣棗枥櫪枧梘枨棖枪槍枫楓枭梟柜櫃柠檸柽檉栀梔栅柵标標栈棧栉櫛栊櫳栋棟栌櫨栎櫟栏欄树樹栖棲样樣栾欒桠椏桡橈' +
  '桢楨档檔桤榿桥橋桦樺桧檜桨槳桩樁梦夢检檢棂櫺椁槨椟櫝椠槧椤欏椭橢楼樓榄欖榇櫬榈櫚榉櫸槚檟槛檻槟檳槠櫧横橫樯檣樱櫻橥櫫橱櫥橹櫓橼櫞檐簷檩檁欢歡欤歟欧歐歼殲殁歿殇殤残殘殒殞殓殮殚殫' +
  '殡殯殴毆毁毀毂轂毕畢毙斃毡氈毵毿氇氌气氣氢氫氩氬氲氳汇匯汉漢汤湯汹洶沟溝没沒沣灃沤漚沥瀝沦淪沧滄沨渢沩溈沪滬泄洩泞濘泪淚泶澩泷瀧泸瀘泺濼泻瀉泼潑泽澤泾涇洁潔洒灑洼窪浃浹浅淺浆漿' +
  '浇澆浈湞浉溮浊濁测測浍澮济濟浏瀏浐滻浑渾浒滸浓濃浔潯浕濜涌湧涛濤涝澇涞淶涟漣涠潿涡渦涢溳涣渙涤滌润潤涧澗涨漲涩澀渊淵渌淥渍漬渎瀆渐漸渑澠渔漁渗滲温溫湾灣湿濕溃潰溅濺溆漵溇漊滗潷' +
  '滚滾滞滯滟灩滠灄满滿滢瀅滤濾滥濫滦灤滨濱滩灘滪澦潆瀠潇瀟潋瀲潍濰潜潛潴瀦澜瀾濑瀨濒瀕灏灝灭滅灯燈灵靈灾災灿燦炀煬炉爐炖燉炜煒炝熗点點炼煉炽熾烁爍烂爛烃烴烛燭烟煙烦煩烧燒烨燁烩燴' +
  '烫燙烬燼热熱焕煥焖燜焘燾爱愛爷爺牍牘牦犛牵牽牺犧犊犢状狀犷獷犸獁犹猶狈狽狝獮狞獰独獨狭狹狮獅狯獪狰猙狱獄狲猻猃獫猎獵猕獼猡玀猪豬猫貓猬蝟献獻獭獺玑璣玛瑪玮瑋环環现現玱瑲玺璽珏玨' +
  '珐琺珑瓏珲琿琎璡琏璉琐瑣琼瓊瑶瑤瑷璦璎瓔瓒瓚瓮甕瓯甌电電画畫畅暢畲畬畴疇疖癤疗療疟瘧疠癘疡瘍疬癧疮瘡疯瘋疱皰疴痾痈癰痉痙痒癢痖瘂痨癆痪瘓痫癇痹痺瘅癉瘗瘞瘘瘻瘪癟瘫癱瘾癮瘿癭癞癩' +
  '癣癬癫癲皑皚皱皺皲皸盏盞盐鹽监監盖蓋盗盜盘盤眍瞘眦眥眬矓着著睁睜睐睞睑瞼瞒瞞瞩矚矫矯矶磯矾礬矿礦砀碭码碼砖磚砗硨砚硯砜碸砺礪砻礱砾礫础礎硕碩硖硤硗磽硙磑硚礄确確硷鹼碍礙碛磧碜磣' +
  '礼禮祎禕祯禎祷禱祸禍禀稟禄祿禅禪离離秃禿秆稈种種积積称稱秽穢税稅稣穌稳穩穑穡穷窮窃竊窍竅窎窵窑窯窜竄窝窩窥窺窦竇窭窶竖豎竞競笃篤笋筍笔筆笕筧笺箋笼籠笾籩筑築筚篳筛篩筝箏筹籌签簽' +
  '简簡箓籙箦簀箧篋箨籜箩籮箪簞箫簫篑簣篓簍篮籃篱籬簖籪籁籟籴糴类類籼秈粜糶粝糲粤粵粪糞粮糧糁糝糇餱糍餈紧緊絷縶纠糾纡紆红紅纣紂纤纖纥紇约約级級纨紈纩纊纪紀纫紉纬緯纭紜纮紘纯純纰紕' +
  '纱紗纲綱纳納纴紝纵縱纶綸纷紛纸紙纹紋纺紡纼紖纽紐纾紓线線绀紺绁紲绂紱练練组組绅紳细細织織终終绉縐绊絆绋紼绌絀绍紹绎繹经經绐紿绑綁绒絨结結绔絝绕繞绖絰绗絎绘繪给給绚絢绛絳络絡绝絕' +
  '绞絞统統绠綆绡綃绢絹绣繡绥綏绦絛继繼绨綈绩績绪緒绫綾续續绮綺绯緋绰綽绱緔绲緄绳繩维維绵綿绶綬绷繃绸綢绺綹绻綣综綜绽綻绾綰绿綠缀綴缁緇缂緙缃緗缄緘缅緬缆纜缇緹缈緲缉緝缊縕缋繢缌緦' +
  '缍綞缎緞缏緶缑緱缒縋缓緩缔締缕縷编編缗緡缘緣缙縉缚縛缛縟缜縝缝縫缞縗缟縞缠纏缡縭缢縊缣縑缤繽缥縹缦縵缧縲缨纓缩縮缪繆缫繅缬纈缭繚缮繕缯繒缰韁缱繾缲繰缳繯缴繳缵纘罂罌网網罗羅罚罰' +
  '罢罷罴羆羁羈羟羥羡羨翘翹翚翬耢耮耧耬耸聳耻恥聂聶聋聾职職聍聹联聯聩聵聪聰肃肅肠腸肤膚肮骯肾腎肿腫胀脹胁脅胆膽胜勝胧朧胨腖胪臚胫脛胶膠脉脈脍膾脏髒脐臍脑腦脓膿脔臠脚腳脱脫脶腡脸臉' +
  '腊臘腌醃腘膕腭顎腻膩腼靦腽膃腾騰膑臏膻羶臜臢舆輿舣艤舰艦舱艙舻艫艰艱艳豔艺藝节節芈羋芗薌芜蕪芦蘆苁蓯苇葦苈藶苋莧苌萇苍蒼苎苧苏蘇苹蘋茎莖茏蘢茑蔦茔塋茕煢茧繭荆荊荐薦荚莢荛蕘荜蓽' +
  '荞蕎荟薈荠薺荡蕩荣榮荤葷荥滎荦犖荧熒荨蕁荩藎荪蓀荫蔭荬蕒荭葒荮葤药藥莅蒞莱萊莲蓮莳蒔莴萵莶薟获獲莸蕕莹瑩莺鶯莼蓴萚蘀萝蘿萤螢营營萦縈萧蕭萨薩葱蔥蒇蕆蒉蕢蒋蔣蒌蔞蓝藍蓟薊蓠蘺蓣蕷' +
  '蓥鎣蓦驀蔷薔蔹蘞蔺藺蔼藹蕲蘄蕴蘊薮藪藓蘚蘖蘗虏虜虑慮虚虛虫蟲虬虯虮蟣虱蝨虽雖虾蝦虿蠆蚀蝕蚁蟻蚂螞蚕蠶蚬蜆蛊蠱蛎蠣蛏蟶蛮蠻蛰蟄蛱蛺蛲蟯蛳螄蛴蠐蜕蛻蜗蝸蜡蠟蝇蠅蝈蟈蝉蟬蝎蠍蝼螻蝾蠑' +
  '螨蟎蟏蠨蟮蟺衅釁衔銜补補衬襯衮袞袄襖袅裊袜襪袭襲装裝裆襠裢褳裣襝裤褲裥襉褛褸褴襤见見观觀觃覎规規觅覓视視觇覘览覽觉覺觊覬觋覡觌覿觎覦觏覯觐覲觑覷觞觴触觸觯觶誉譽誊謄计計订訂讣訃' +
  '认認讥譏讦訐讧訌讨討让讓讪訕讫訖训訓议議讯訊记記讲講讳諱讴謳讵詎讶訝讷訥许許讹訛论論讻訩讼訟讽諷设設访訪诀訣证證诂詁诃訶评評诅詛识識诇詗诈詐诉訴诊診诋詆诌謅词詞诎詘诏詔译譯诒詒' +
  '诓誆诔誄试試诖詿诗詩诘詰诙詼诚誠诛誅诜詵话話诞誕诟詬诠詮诡詭询詢诣詣诤諍该該详詳诧詫诨諢诩詡诫誡诬誣语語诮誚误誤诰誥诱誘诲誨诳誑说說诵誦诶誒请請诸諸诹諏诺諾读讀诼諑诽誹课課诿諉' +
  '谀諛谁誰谂諗调調谄諂谅諒谆諄谇誶谈談谉讅谊誼谋謀谌諶谍諜谎謊谏諫谐諧谑謔谒謁谓謂谔諤谕諭谖諼谗讒谘諮谙諳谚諺谛諦谜謎谝諞谞諝谟謨谠讜谡謖谢謝谣謠谤謗谥謚谦謙谧謐谨謹谩謾谪謫谫譾' +
  '谬謬谭譚谮譖谯譙谰讕谱譜谲譎谳讞谴譴谵譫谶讖豮豶贝貝贞貞负負贡貢财財责責贤賢败敗账賬货貨质質贩販贪貪贫貧贬貶购購贮貯贯貫贰貳贱賤贲賁贳貰贴貼贵貴贶貺贷貸贸貿费費贺賀贻貽贼賊贽贄' +
  '贾賈贿賄赀貲赁賃赂賂赃贓资資赅賅赆贐赇賕赈賑赉賚赊賒赋賦赌賭赍齎赎贖赏賞赐賜赒賙赓賡赔賠赕賧赖賴赗賵赘贅赙賻赚賺赛賽赜賾赝贋赞贊赠贈赡贍赢贏赣贛赵趙赶趕趋趨趱趲趸躉跃躍跄蹌跞躒' +
  '践踐跷蹺跸蹕跹躚跻躋踊踴踌躊踪蹤踬躓踯躑蹑躡蹒蹣蹰躕蹿躥躏躪躜躦躯軀车車轧軋轨軌轩軒轫軔转轉轭軛轮輪软軟轰轟轱軲轲軻轳轤轴軸轵軹轶軼轷軤轸軫轹轢轺軺轻輕轼軾载載轾輊轿轎辁輇辂輅' +
  '较較辄輒辅輔辆輛辇輦辈輩辉輝辊輥辋輞辍輟辎輜辏輳辐輻辑輯输輸辔轡辕轅辖轄辗輾辘轆辙轍辚轔辞辭辩辯辫辮边邊辽遼达達迁遷过過迈邁运運还還这這进進远遠违違连連迟遲迩邇迳逕迹跡适適选選' +
  '逊遜递遞逦邐逻邏遗遺遥遙邓鄧邝鄺邬鄔邮郵邹鄒邺鄴邻鄰郏郟郐鄶郑鄭郓鄆郦酈郧鄖郸鄲酝醞酱醬酽釅酾釃酿釀释釋里裡鉴鑑銮鑾錾鏨钆釓钇釔针針钉釘钊釗钋釙钌釕钍釷钎釺钏釧钐釤钒釩钓釣钔鍆' +
  '钕釹钖鍚钗釵钘鈃钙鈣钚鈈钛鈦钜鉅钝鈍钞鈔钟鐘钠鈉钡鋇钢鋼钣鈑钤鈐钥鑰钦欽钧鈞钨鎢钩鉤钪鈧钫鈁钬鈥钭鈄钮鈕钯鈀钰鈺钱錢钲鉦钳鉗钴鈷钵缽钶鈳钷鉕钸鈽钹鈸钺鉞钻鑽钼鉬钽鉭钾鉀钿鈿铀鈾' +
  '铁鐵铂鉑铃鈴铄鑠铅鉛铆鉚铈鈰铉鉉铊鉈铋鉍铌鈮铍鈹铎鐸铏鉶铐銬铑銠铒鉺铓鋩铕銪铖鋮铗鋏铘鋣铙鐃铛鐺铜銅铝鋁铞銱铟銦铠鎧铡鍘铢銖铣銑铤鋌铥銩铧鏵铨銓铩鎩铪鉿铫銚铬鉻铭銘铮錚铯銫铰鉸' +
  '铱銥铲鏟铳銃铴鐋铵銨银銀铷銣铸鑄铹鐒铺鋪铼錸铽鋱链鏈铿鏗销銷锁鎖锂鋰锃鋥锄鋤锅鍋锆鋯锇鋨锈鏽锉銼锊鋝锋鋒锌鋅锍鋶锎鐦锏鐧锐銳锑銻锒鋃锓鋟锔鋦锕錒锖錆锗鍺锘鍩错錯锚錨锛錛锝鍀锞錁' +
  '锟錕锡錫锢錮锣鑼锤錘锥錐锦錦锧鑕锨鍁锩錈锪鍃锫錇锬錟锭錠键鍵锯鋸锰錳锱錙锲鍥锴鍇锵鏘锶鍶锷鍔锸鍤锹鍬锻鍛锼鎪锾鍰锿鎄镀鍍镁鎂镂鏤镃鎡镄鐨镅鎇镆鏌镇鎮镉鎘镊鑷镋钂镌鐫镍鎳镎鎿镏鎦' +
  '镐鎬镑鎊镒鎰镓鎵镔鑌镕鎔镖鏢镗鏜镘鏝镙鏍镚鏰镛鏞镜鏡镝鏑镞鏃镟鏇镡鐔镢鐝镣鐐镤鏷镥鑥镦鐓镧鑭镨鐠镩鑹镪鏹镫鐙镬鑊镭鐳镮鐶镯鐲镰鐮镱鐿镲鑔镳鑣镴鑞镶鑲长長门門闩閂闪閃闫閆闭閉问問' +
  '闯闖闰閏闱闈闲閒闳閎间間闵閔闶閌闷悶闸閘闹鬧闺閨闻聞闼闥闽閩闾閭闿闓阀閥阁閣阂閡阃閫阄鬮阅閱阆閬阈閾阉閹阊閶阋鬩阌閿阍閽阎閻阏閼阐闡阑闌阒闃阔闊阕闋阖闔阗闐阙闕阚闞队隊阳陽阴陰' +
  '阵陣阶階际際陆陸陇隴陈陳陉陘陕陝陧隉陨隕险險随隨隐隱隶隸隽雋难難雏雛雠讎雳靂雾霧霁霽霉黴霭靄靓靚静靜靥靨鞑韃鞯韉韦韋韧韌韨韍韩韓韪韙韫韞韬韜韵韻页頁顶頂顷頃顸頇项項顺順须須顼頊' +
  '顽頑顾顧顿頓颀頎颁頒颂頌颃頏预預颅顱领領颇頗颈頸颉頡颊頰颋頲颌頜颍潁颏頦颐頤频頻颓頹颔頷颖穎颗顆题題颙顒颛顓颜顏额額颞顳颟顢颠顛颡顙颢顥颤顫颥顬颦顰颧顴风風飑颮飒颯飓颶飔颸飕颼' +
  '飗飀飘飄飙飆飚飈飞飛飨饗餍饜饥飢饦飥饧餳饨飩饩餼饪飪饫飫饬飭饭飯饮飲饯餞饰飾饱飽饲飼饳飿饴飴饵餌饶饒饷餉饸餄饹餎饺餃饻餏饼餅饽餑饿餓馁餒馃餜馄餛馅餡馆館馇餷馈饋馉餶馊餿馋饞馍饃' +
  '馎餺馏餾馐饈馑饉馒饅馓饊馔饌馕饟马馬驭馭驮馱驯馴驰馳驱驅驳駁驴驢驵駔驶駛驷駟驸駙驹駒驺騶驻駐驼駝驽駑驾駕驿驛骀駘骁驍骂罵骄驕骅驊骆駱骇駭骈駢骊驪骋騁验驗骎駸骏駿骐騏骑騎骒騍骓騅' +
  '骖驂骗騙骘騭骚騷骛騖骜驁骝騮骞騫骟騸骠驃骡騾骢驄骣驏骤驟骥驥骧驤髅髏髋髖髌髕鬓鬢魇魘魉魎鱼魚鱽魛鱿魷鲁魯鲂魴鲅鮁鲆鮃鲇鯰鲈鱸鲊鮓鲋鮒鲍鮑鲎鱟鲏鮍鲐鮐鲑鮭鲒鮚鲔鮪鲕鮞鲖鮦鲗鰂鲙鱠' +
  '鲚鱭鲛鮫鲜鮮鲝鮺鲞鯗鲟鱘鲠鯁鲡鱺鲢鰱鲣鰹鲤鯉鲥鰣鲦鰷鲧鯀鲨鯊鲩鯇鲫鯽鲭鯖鲮鯪鲰鯫鲱鯡鲲鯤鲳鯧鲴鯝鲵鯢鲷鯛鲸鯨鲺鯴鲻鯔鲼鱝鲽鰈鲿鱨鳁鰛鳃鰓鳄鱷鳅鰍鳆鰒鳇鰉鳊鯿鳋鰠鳌鰲鳍鰭鳎鰨鳏鰥' +
  '鳐鰩鳑鰟鳒鰜鳓鰳鳔鰾鳕鱈鳖鱉鳗鰻鳘鰵鳙鱅鳛鰼鳜鱖鳝鱔鳞鱗鳟鱒鳢鱧鳣鱣鸟鳥鸠鳩鸡雞鸢鳶鸣鳴鸥鷗鸦鴉鸧鶬鸨鴇鸩鴆鸪鴣鸫鶇鸬鸕鸭鴨鸮鴞鸯鴦鸰鴒鸱鴟鸲鴝鸳鴛鸵鴕鸶鷥鸷鷙鸸鴯鸹鴰鸺鵂鸻鴴' +
  '鸼鵃鸽鴿鸾鸞鸿鴻鹁鵓鹂鸝鹃鵑鹄鵠鹅鵝鹆鵒鹇鷴鹈鵜鹉鵡鹊鵲鹋鶓鹌鵪鹎鵯鹏鵬鹐鵮鹑鶉鹒鶊鹕鶘鹖鶡鹗鶚鹘鶻鹙鶖鹚鶿鹛鶥鹜鶩鹞鷂鹡鶺鹣鶼鹤鶴鹥鷖鹦鸚鹧鷓鹨鷚鹩鷯鹪鷦鹫鷲鹬鷸鹭鷺鹯鸇鹰鷹' +
  '鹱鸌鹳鸛鹾鹺麦麥麸麩黄黃黉黌黡黶黩黷黪黲黾黽鼋黿鼍鼉鼹鼴齐齊齑齏齿齒龀齔龃齟龄齡龅齙龆齠龇齜龈齦龉齬龊齪龋齲龌齷龙龍龚龔龛龕龟龜';

const TO_TRADITIONAL =
  '䜣訢䜩讌伲你倮裸凇淞処處凼幽剳劄勛勳勦剿叁參哌呱唝嗊嗬呵嚮向囯國坂阪垅壟奬獎寀采尜嘎峯峰崐崑巌巖幷並彔录彚彙捜搜旸暘暸瞭朮術桔橘榘矩槼規歎嘆氽汆沲沱浜濱渖瀋溼濕炤照煅鍛爲為牀床' +
  '獃呆珉玟琯管産產癡痴皰疱眎視碱鹼礡礴禰祢稭秸紥紮綫線罎罈肀聿脣唇脩修葯藥蔴麻蝰虺衆眾裏裡証證贜贓赟贇躰體郃合郄隙醖醞鈈鈽鈡鐘鉆鑽銼剉鋻鑑錘鎚録錄鑒鑑锜錡锺鍾閑閒閧鬨靣面鞒橇颚顎' +
  '馀餘騃呆鲶鯰鶏雞鷄雞麽麼齶顎';

const TO_SIMPLIFIED =
  '丼井乾干伕夫佈布佪徊併并侚徇侷局係系倖幸倣仿偪逼偺咱傚效傢家僊仙僞伪僣僭僱雇儅当儘尽儸罗兇凶冑胄凅涸凈净剉锉剋克剷铲劄札劻匡勗勖勛勋勣绩勦剿匋陶卄廿卬昂卹恤叡睿吋寸呎尺咷啕唝嗊' +
  '唸念啓启啗啖啣衔喫吃噁恶噹当嚐尝嚙啮嚥咽嚮向囌苏囓啮圏圈坵丘埜野埼崎塗涂塚冢塤埙墫樽墻墙姦奸姪侄婬淫媮偷媿愧嫋袅嬝袅嬭奶孃娘寘置屝扉崑昆崙仑嵒岩嶽岳巖岩幷并幹干庂仄廱痈弔吊彆别' +
  '彙汇彚汇彫雕彿佛徬旁徵征悽凄惇敦惷蠢慄栗慇殷慼戚慾欲懃勤懞蒙戉钺扐仂扞捍扱插扺抵抃拚抔抱抴曳拑钳挌格挶局捨舍捲卷採采揹背搆构搥捶搨打搯掏搾榨摀捂摃扛撚拈撢掸撦扯擡抬擣捣攷考旂旗' +
  '旛幡昇升晞曦晢晰晳晰晻暗暘阳暸了曆历曏向朢望朮术杇圬枴拐柺拐栒旬桮杯梱捆楄匾楙茂楜胡榦干槃盘樑梁樸朴橦幢檯台櫂棹櫐累欞棂欸唉歎叹殀夭殭僵殽肴毌毋毘毗毬球氾泛汍丸汎泛汙污沍冱泝溯' +
  '洟涕浬里湣闵準准溼湿滷卤潟舄澂澄澔浩澱淀濛蒙濬浚瀁漾瀋沈瀰弥灕漓炤照炰炮煖暖燄焰燐磷燬毁燻熏燿耀爲为牠它牴抵狚旦獃呆玅妙玆兹珪圭珮佩琱雕瑯琅璿璇瓖镶産产甦苏甪角疿痱痠酸痲麻痳麻' +
  '瘉愈瘺瘘癒愈癡痴癥症皁皂盃杯盪荡睏困睪睾瞇眯矇蒙砲炮硃朱碕崎碪砧祂他祅祆祇只祐佑祼裸禦御秏耗稜棱稨扁穀谷穨颓穫获笻筇筴策箄箅箇个箠棰範范篛箬篠筱篲彗簑蓑籐藤籤签籥龠粧妆糰团紮扎' +
  '絃弦綑捆綫线綵彩緻致縚绦縯演縳缚縴纤繈襁繙翻繫系纍累纔才缾瓶罈坛罦罘耑端耡助耤藉肏操肐胳胇肺胊朐脣唇脩修膆嗉臕膘臙胭臟脏臺台舋衅舖铺艣橹艷艳艸艹苺莓茍苟荅答荳豆菫堇菴庵葯药蒐搜' +
  '蓆席蔆菱蔔卜薑姜薙剃藷薯虖呼蜺霓蠔蚝蠷蠼衆众衊蔑衒炫衚胡衝冲衹只袪祛裏里製制複复褎袖襬摆襾西覈核覜眺觔筋觝抵託托訢欣註注証证詶酬詻咯誌志説说諠喧謼呼譁哗譆嘻譔撰譟噪譭毁讌宴讚赞' +
  '谿溪豖亍貍狸賸剩跼局踡蜷踫碰踰逾蹟迹蹠跖蹧糟輓挽迆迤迴回迺乃週周遊游酖鸩醆盏醜丑醱发醼宴釆采釦扣鉆钻鉋刨鉢钵銲焊銹锈鋻鉴錶表鍊炼鍼针鍾钟鎌镰鎗枪鎚锤鐉铣鑒鉴鑤刨鑪炉鑵罐閑闲閤合' +
  '闆板闇暗闢辟阨厄阬坑阯址陏隋陞升隄堤隤颓隻只霤溜鞦秋韆千頫俯顔颜颱台颳刮颺扬餔哺餘余餚肴餬糊餵喂餽馈饑饥駮驳騃呆騣鬃髣仿髮发鬆松鬍胡鬚须鬥斗鬨哄鬱郁魨豚鴈雁鵰雕鶏鸡鶱骞鷰燕鷳鹇' +
  '鹹咸麵面鼇鳌鼕冬齣出齶腭兀兀';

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

// 每步按实际使用的方向建表。仅请求网络和返回图片的步骤不必建表。
const variantMaps = {};
const translate = (text, variant) => {
  if (!text) return text;
  const traditional = variant === 'traditional';
  const direction = traditional ? 'traditional' : 'simplified';
  const words = traditional ? TRADITIONAL_WORDS : SIMPLIFIED_WORDS;
  if (!variantMaps[direction]) {
    const map = Object.create(null);
    const offset = traditional ? 0 : 1;
    for (let index = 0; index < VARIANT_PAIRS.length; index += 2) {
      map[VARIANT_PAIRS[index + offset]] = VARIANT_PAIRS[index + 1 - offset];
    }
    const extra = traditional ? TO_TRADITIONAL : TO_SIMPLIFIED;
    for (let index = 0; index < extra.length; index += 2) {
      map[extra[index]] = extra[index + 1];
    }
    variantMaps[direction] = map;
  }
  const characters = variantMaps[direction];
  let output = '';
  for (let index = 0; index < text.length; index++) {
    const word = words[text.slice(index, index + 2)];
    if (word) {
      output += word;
      index++;
    } else {
      const character = text[index];
      output += characters[character] || character;
    }
  }
  return output;
};
