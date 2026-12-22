const DESKTOP = 'www.dumanwu.com';
const MOBILE = 'm.dumanwu.com';
const RANKS = ['1', '2', '3', '4', '5', '6'];
const CATEGORIES = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'];
const validBook = key => typeof key === 'string' && /^[a-zA-Z]{7}$/.test(key);
const validChapter = key => typeof key === 'string' && /^[a-zA-Z]{7,8}$/.test(key);
const siteHost = input => input.preferences?.siteHost === MOBILE ? MOBILE : DESKTOP;
const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });
const empty = () => done({ items: [], nextCursor: null });

const resolveLink = ({ url }) => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/([a-z]{7})\/?(?:[?#].*)?$/i.exec(url);
  if (!match || ![DESKTOP, MOBILE].includes(match[1].toLowerCase())) return done(null);
  return done({ mangaKey: match[2] });
};

const filters = () => done([
  { id: 'rank', type: 'select', options: RANKS },
  { id: 'category', type: 'select', options: CATEGORIES },
]);

const request = (host, path, continuation, body) => {
  const plan = {
    method: 'GET',
    uri: 'https://' + host + path,
    headers: { accept: 'text/html' },
    responseEncoding: 'utf-8',
  };
  if (body) {
    plan.method = 'POST';
    plan.body = body;
    plan.headers = {
      accept: host === DESKTOP && path === '/s' ? 'text/html' : 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
      'x-requested-with': 'XMLHttpRequest',
    };
  }
  return { type: 'NeedHttp', plan, continuation };
};

const operation = (start, read) => (input, state) => {
  if (state === null) return start(input);
  const response = input.response;
  if (!response || typeof response.body !== 'string') return fail();
  if (response.status === 429) return fail('rateLimited');
  if (response.status === 403) return fail('restricted');
  if (response.status !== 200) return fail('network');
  return read(response.body, state);
};

const parseJson = text => {
  try { return JSON.parse(text); } catch { return null; }
};

const clean = (text, limit = 256) => typeof text !== 'string' ? '' : text
  .replace(/<[^<>]+>/g, ' ')
  .replace(/&(?:nbsp|quot|amp|lt|gt|#39);/g, entity => ({
    '&nbsp;': ' ', '&quot;': '"', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&#39;': "'",
  })[entity])
  .replace(/https?:\/\/\S+/gi, '')
  .replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ')
  .trim().slice(0, limit);

const book = (key, name, writer, image) => {
  const title = clean(name);
  if (!validBook(key) || !title) return null;
  const item = { key, title };
  const author = clean(writer).replace(/^作者[：:]\s*/, '');
  if (author) item.author = author;
  if (typeof image === 'string' && /^https:\/\/p6\.ecombdimg\.com\/tos-cn-i-scl3phc04j\/[\w~-]+\.\w+$/.test(image)) {
    item.cover = image;
  }
  return item;
};

const catalogue = (rows, parse, nextCursor = null) => {
  if (rows.length > 500) return fail();
  const unique = new Map();
  for (const row of rows) {
    const item = parse(row);
    if (item && !unique.has(item.key)) unique.set(item.key, item);
  }
  if (rows.length && !unique.size) return fail();
  return done({ items: [...unique.values()], nextCursor });
};

const readList = (body, state) => {
  const { mobile, search, page, section } = state;
  if (mobile && (search || page > 1)) {
    const response = parseJson(body);
    if (search && response?.code === '201' && response.data === '') return empty();
    if (response?.code !== '200' || !Array.isArray(response.data)) return fail();
    const next = !search && page < 5 && response.data.length === 20 ? section + ':' + (page + 1) : null;
    return catalogue(response.data, row => row && book(row.id, row.name, row.author, row.imgurl), next);
  }
  // 桌面榜单一次返回约百张卡片。按边界切片，避免逐项跨宿主调用 DOM。
  const start = body.indexOf(search ? 'class="item-data' : mobile ? 'class="rank-list"' : 'class="t-right"');
  if (start < 0) return fail();
  const markers = search ? /<div class="itemnar">/ : mobile ? /<li>/ : /<div class="likedata">/;
  const cards = body.slice(start).split(markers, 502).slice(1);
  if (!cards.length) return search && /^class="item-data[^"]*">\s*<\/div>/.test(body.slice(start)) ? empty() : fail();
  const next = mobile && body.includes('class="getmore"') ? section + ':2' : null;
  return catalogue(cards, card => {
    const head = card.slice(0, 3000);
    const key = /href="\/([a-zA-Z]{7})\/"/.exec(head)?.[1];
    const title = search ? /class="(?:e-)?title">\s*<a\b[^<>]*>([^<]+)/ : mobile ? /<h2>([^<]+)/ : /class="le-t">([^<]+)/;
    const author = search ? /class="tip">([^<]*)/ : /<p>([^<]*)/;
    const cover = /data-src="([^"]+)"/.exec(head)?.[1];
    return book(key, title.exec(head)?.[1], author.exec(head)?.[1], cover);
  }, next);
};

// 移动站的“加载更多”最多翻到第五页。桌面站一次返回整榜。
const openList = (input, latest) => {
  const host = siteHost(input);
  const mobile = host === MOBILE;
  const { rank, category } = input.filters || {};
  const byCategory = !latest && category !== '0' && CATEGORIES.includes(category);
  const kind = byCategory ? 'sort' : 'rank';
  const id = byCategory ? category : latest ? '5' : RANKS.includes(rank) ? rank : '1';
  const section = kind + id;
  if (mobile && typeof input.cursor === 'string' && input.cursor.startsWith(section + ':')) {
    const suffix = input.cursor.slice(section.length + 1);
    if (!/^[2-5]$/.test(suffix)) return fail();
    return request(host, '/data/' + kind, { mobile, section, page: Number(suffix) }, 's=' + id + '&p=' + suffix);
  }
  return request(host, '/' + kind + '/' + id, { mobile, section, page: 1 });
};

const popular = operation(input => openList(input, false), readList);
const latest = operation(input => openList(input, true), readList);
const search = operation(input => {
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (!query) return empty();
  const host = siteHost(input);
  const keyword = Array.from(query).slice(0, 12).join('');
  return request(host, '/s', { search: true, mobile: host === MOBILE }, 'k=' + __urlEncode(keyword));
}, readList);

// 移动站的目录会用 APP 提示代替部分链接，阅读页也只展示部分图片。
// 详情、目录和阅读统一取桌面站公开页面，详情与目录共用首个 GET。
const openBook = ({ mangaKey }) => validBook(mangaKey)
  ? request(DESKTOP, '/' + mangaKey + '/', { mangaKey })
  : fail();

const details = operation(openBook, (body, { mangaKey }) => {
  const start = body.indexOf('class="comicInfo"');
  if (start < 0) return fail();
  const info = body.slice(start, start + 32000).split('class="chapterList"', 1)[0];
  const title = /<h1\b[^<>]*>([^<]+)<\/h1>/.exec(info)?.[1];
  const item = book(mangaKey, title, '', /data-src="([^"]+)"/.exec(info)?.[1]);
  if (!item) return fail();
  const description = clean(/class="content">([\s\S]*?)<\/p>/.exec(info)?.[1], 4096);
  if (description) item.description = description;
  for (const node of info.matchAll(/<span>([^<]+)<\/span>/g)) {
    const field = /^(作\s*者|标\s*签|状\s*态)[：:]\s*(.+)$/.exec(clean(node[1]));
    if (!field) continue;
    const value = field[2];
    if (field[1][0] === '作') item.author = value;
    if (field[1][0] === '标') item.tags = [...new Set(value.split(' '))].slice(0, 32);
    if (field[1][0] === '状') {
      if (value.includes('连载')) item.status = 'ongoing';
      if (value.includes('完结')) item.status = 'completed';
    }
  }
  return done(item);
});

const chapters = operation(openBook, (body, { mangaKey, first }) => {
  const entries = new Map(first || []);
  if (first) {
    const response = parseJson(body);
    if (response?.code !== '200' || !Array.isArray(response.data) || !response.data.length || response.data.length > 10000) {
      return fail();
    }
    for (const row of response.data) {
      const key = row?.chapterid;
      const title = clean(row?.chaptername, 180);
      if (!validChapter(key) || !title) return fail();
      if (!entries.has(key)) entries.set(key, title);
    }
  } else {
    const start = body.indexOf('class="chapterlistload"');
    const end = body.indexOf('</ul>', start);
    if (start < 0 || end < 0 || end - start > 65536) return fail();
    const links = body.slice(start, end).split(/<a\b/).slice(1);
    if (!links.length || links.length > 100) return fail();
    for (const link of links) {
      const match = /^\s+href="\/([a-zA-Z]{7})\/([a-zA-Z]{7,8})\.html">([\s\S]*?)<\/a>/.exec(link);
      if (!match || match[1] !== mangaKey) return fail();
      const title = clean(match[3], 180);
      if (!title) return fail();
      if (!entries.has(match[2])) entries.set(match[2], title);
    }
    if (body.includes('class="chaplist-more"', end)) {
      const next = { mangaKey, first: [...entries] };
      if (__hexEncode(JSON.stringify(next)).length > 2 * 54 * 1024) return fail();
      return request(DESKTOP, '/morechapter', next, 'id=' + mangaKey);
    }
  }
  if (entries.size > 10000) return fail();
  return done([...entries].reverse().map(([key, title]) => ({ key, title })));
});

// 只读取 Packer 的字面量参数，按 0-9、a-z、A-Z 还原词典，绝不运行网页脚本。
const unpack = body => {
  const fields = /\}\('([\w+/=" ]+)',(\d{1,2}),(\d{1,4}),'([\w|]+)'\.split\('\|'\),0,\{\}\)\)/.exec(body);
  if (!fields) return null;
  const radix = Number(fields[2]);
  const words = fields[4].split('|');
  if (radix < 2 || radix > 62 || words.length !== Number(fields[3]) || words.length > 4096) return null;
  const digits = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const dictionary = new Map();
  for (let index = 0; index < words.length; index++) {
    if (!words[index]) continue;
    let code = '';
    let value = index;
    do {
      code = digits[value % radix] + code;
      value = Math.floor(value / radix);
    } while (value);
    dictionary.set(code, words[index]);
  }
  let size = fields[1].length;
  const restored = fields[1].replace(/\w+/g, code => {
    const word = dictionary.get(code) || code;
    size += word.length - code.length;
    return size <= 1024 * 1024 ? word : '';
  });
  if (size > 1024 * 1024) return null;
  return /^var __c0rst96="([a-zA-Z0-9+/]+={0,2})"$/.exec(restored)?.[1];
};

// 读漫屋 all2.js v2.3 的公开编码表，data-id 每次打开章节都可能变化。
const MASKS = ['smkhy258', 'smkd95fv', 'md496952', 'cdcsdwq', 'vbfsa256',
  'cawf151c', 'cd56cvda', '8kihnt9', 'dso15tlo', '5ko6plhy'];

const pages = operation(({ mangaKey, chapterKey }) =>
  validBook(mangaKey) && validChapter(chapterKey)
    ? request(DESKTOP, '/' + mangaKey + '/' + chapterKey + '.html', {})
    : fail(), body => {
  const index = /<div\b[^<>]*class="readerContainer"[^<>]*data-id="(\d)"/.exec(body)?.[1];
  if (index === undefined || body.length > 1024 * 1024) return fail();
  const encoded = unpack(body);
  if (!encoded) return fail();
  const mask = MASKS[Number(index)];
  let urls;
  try {
    const payload = __base64Decode(encoded);
    const characters = [];
    for (let offset = 0; offset < payload.length; offset++) {
      characters.push(String.fromCharCode(payload.charCodeAt(offset) ^ mask.charCodeAt(offset % mask.length)));
    }
    urls = JSON.parse(__base64Decode(characters.join('')));
  } catch {
    return fail();
  }
  if (!Array.isArray(urls) || !urls.length || urls.length >= 10000) return fail();
  for (const url of urls) {
    if (typeof url !== 'string' || url.length > 4096 ||
        !/^https:\/\/p[369]-zhuxiaobang-sign\.shimolife\.com\/tos-cn-i-0813\/[\w~-]+\.\w+(?:\?[^\s\\#\x00-\x1f\x7f]+)?$/.test(url)) return fail();
  }
  return done([...new Set(urls)]);
});

defineMangaSource({
  popular,
  latest,
  search,
  filters,
  details,
  chapters,
  pages,
  resolveLink,
});
