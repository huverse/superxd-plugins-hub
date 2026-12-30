const PAGE_SIZE = 21;
const CHAPTER_LIMIT = 100;
const MAX_CHAPTER_PAGES = 19;
const MAX_CONT_BYTES = 54 * 1024;
const ALLOWED_HOSTS = ['api.copy5000.com', 'api.mangacopy.com', 'api.copy4000.com', 'api.copy3000.com', 'api.2026copy.com'];
const ALLOWED_LINK_HOSTS = ALLOWED_HOSTS.concat([
  '2025copy.com', 'www.2025copy.com', 'mangacopy.com', 'www.mangacopy.com',
  'copy20.com', 'www.copy20.com',
]);
const IMAGE_SUFFIXES = ['.mangafunb.fun', '.mangafuna.xyz', '.mangafunc.fun', '.mangafund.fun'];
const IMAGE_HOSTS = ['mangafunb.fun', 'mangafuna.xyz', 'mangafunc.fun', 'mangafund.fun'];
const SAFE_KEY = /^(?!\.{1,2}$)[a-zA-Z0-9_:.~-]{1,512}$/;

const done = value => ({ type: 'Done', value });
const fail = code => ({ type: 'Fail', code });

const clean = (value, maxLen, keepNewlines) => {
  if (typeof value !== 'string') return '';
  let text = value.replace(/<[^<>]+>/g, ' ');
  text = keepNewlines
    ? text.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    : text.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ');
  text = text.trim();
  return maxLen && text.length > maxLen ? text.slice(0, maxLen).trim() : text;
};

const apiBase = prefs => {
  const host = prefs && ALLOWED_HOSTS.includes(prefs.apiHost) ? prefs.apiHost : ALLOWED_HOSTS[0];
  return 'https://' + host + '/api/v3';
};

const apiHeaders = prefs => ({
  Accept: 'application/json',
  'Accept-Language': 'en-US,en;q=0.9,zh-TW;q=0.8,zh;q=0.7',
  Origin: 'https://2025copy.com',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/114.0',
  Version: '2026.08.21',
  Region: prefs && prefs.region === '1' ? '1' : '0',
  Webp: '0',
  platform: prefs && /^[1-5]$/.test(String(prefs.platform || '')) ? String(prefs.platform) : '1',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'same-origin',
  'sec-fetch-user': '?1',
  'upgrade-insecure-requests': '1',
});

const resolutionOf = prefs =>
  prefs && (prefs.resolution === '800' || prefs.resolution === '1200' || prefs.resolution === '1500')
    ? prefs.resolution
    : '1500';

const isAllowedImage = url => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\x00-\x1f\x7f\\#]|%(?![\da-f]{2})/i.test(url)) return false;
  const match = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::443)?(\/[^?]+)(?:\?.*)?$/i.exec(url);
  if (!match) return false;
  const host = match[1].toLowerCase();
  const path = match[2];
  // 在宿主解析 URI、折叠点段之前拦截空文件名和路径穿越，查询参数不参与路径判断。
  if (path.endsWith('/') || path.includes('//') ||
      /\/\.{1,2}(?:[;/]|$)|%(?:[01][\da-f]|25|2e|2f|3b|5c|7f)/i.test(path)) return false;
  return IMAGE_HOSTS.includes(host) || IMAGE_SUFFIXES.some(suffix => host.endsWith(suffix));
};

const applyResolution = (url, res) => {
  if (!isAllowedImage(url)) return null;
  return url.replace(/(\D)\d+(x\.(?:jpg|webp))$/i, (_, prefix, extension) => prefix + res + extension);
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

const fitsContinuation = state => {
  const json = JSON.stringify(state);
  // 每个 UTF-16 单元最多占三个 UTF-8 字节，小状态无需逐字计数。
  if (json.length * 3 <= MAX_CONT_BYTES) return true;
  return json.length <= MAX_CONT_BYTES && utf8Bytes(json) <= MAX_CONT_BYTES;
};

const parseOffset = cursor => {
  if (!cursor) return 0;
  const n = parseInt(String(cursor), 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

const parseEnvelope = input => {
  if (!input.response || typeof input.response.body !== 'string') return null;
  if (input.response.status === 429) return { rateLimited: true };
  if (input.response.status < 200 || input.response.status >= 300) return { badStatus: input.response.status };
  let parsed;
  try {
    parsed = JSON.parse(input.response.body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.code === 210 || parsed.code === 429) return { rateLimited: true };
  if (parsed.code !== 200 || !parsed.results || typeof parsed.results !== 'object') return null;
  return { results: parsed.results };
};

const mapStatus = value => {
  if (value === 0) return 'ongoing';
  if (value === 1) return 'completed';
  if (value === 2) return 'publishingFinished';
  return undefined;
};

const namesOf = (items, count, maxLength, maxCombined = Infinity) => {
  const names = [];
  let length = 0;
  if (Array.isArray(items)) {
    for (const item of items) {
      const name = clean(item?.name, maxLength, false);
      if (!name) continue;
      length += (names.length ? 2 : 0) + name.length;
      names.push(name);
      if (names.length === count || length >= maxCombined) break;
    }
  }
  return names;
};

const mapSummary = (raw, res) => {
  const key = raw && typeof raw.path_word === 'string' ? raw.path_word.trim() : '';
  const title = clean(raw && raw.name, 256, false);
  if (!SAFE_KEY.test(key) || !title) return null;
  const authors = namesOf(raw.author, Infinity, 80, 256);
  const tags = namesOf(raw.theme, 32, 48);
  const cover = applyResolution(raw.cover, res);
  const item = { key, title };
  if (authors.length > 0) item.author = authors.join(', ').slice(0, 256);
  if (tags.length > 0) item.tags = tags;
  if (cover) item.cover = cover;
  return item;
};

const DAY_MS = 86400000;
const parseDateDays = text => {
  if (typeof text !== 'string') return 0;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text.trim());
  if (!m) return 0;
  const ms = Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  return Number.isFinite(ms) && ms > 0 ? ms / DAY_MS : 0;
};

const httpGet = (uri, prefs, continuation) => ({
  type: 'NeedHttp',
  plan: { method: 'GET', uri, headers: apiHeaders(prefs), responseEncoding: 'utf-8' },
  continuation,
});

const browseList = isLatest => (input, state) => {
  const prefs = input.preferences || {};
  const filters = input.filters || {};
  const offset = parseOffset(input.cursor);
  if (state === null) {
    const ordering = isLatest
      ? '-datetime_updated'
      : (filters.ordering && filters.ordering !== '' ? filters.ordering : '-popular');
    let uri = apiBase(prefs) + '/comics?limit=' + PAGE_SIZE + '&offset=' + offset +
      '&ordering=' + __urlEncode(ordering) + '&_update=true';
    if (!isLatest && filters.top && filters.top !== 'all') {
      uri += '&top=' + __urlEncode(filters.top);
    }
    if (!isLatest && filters.theme && filters.theme !== 'all') {
      uri += '&theme=' + __urlEncode(filters.theme);
    }
    return httpGet(uri, prefs, { offset });
  }
  const env = parseEnvelope(input);
  if (!env) return fail('corrupt');
  if (env.rateLimited) return fail('rateLimited');
  if (env.badStatus) return fail('network');
  const list = env.results.list;
  if (!Array.isArray(list) || list.length > 500) return fail('corrupt');
  const res = resolutionOf(prefs);
  const items = list.map(row => mapSummary(row, res)).filter(Boolean);
  const total = typeof env.results.total === 'number' ? env.results.total : 0;
  const nextOffset = state.offset + PAGE_SIZE;
  const nextCursor = list.length > 0 && nextOffset < total ? String(nextOffset) : null;
  return done({ items, nextCursor });
};

const search = (input, state) => {
  const prefs = input.preferences || {};
  const filters = input.filters || {};
  const offset = parseOffset(input.cursor);
  if (state === null) {
    const query = clean(input.query || '', 200, false);
    if (!query) return done({ items: [], nextCursor: null });
    const qType = filters.q_type && filters.q_type !== 'all' ? filters.q_type : '';
    let uri = apiBase(prefs) + '/search/comic?limit=' + PAGE_SIZE + '&offset=' + offset +
      '&q=' + __urlEncode(query) + '&_update=true';
    if (qType) uri += '&q_type=' + __urlEncode(qType);
    return httpGet(uri, prefs, { offset });
  }
  const env = parseEnvelope(input);
  if (!env) return fail('corrupt');
  if (env.rateLimited) return fail('rateLimited');
  if (env.badStatus) return fail('network');
  const list = env.results.list;
  if (!Array.isArray(list) || list.length > 500) return fail('corrupt');
  const res = resolutionOf(prefs);
  const items = list.map(row => mapSummary(row, res)).filter(Boolean);
  const total = typeof env.results.total === 'number' ? env.results.total : 0;
  const nextOffset = state.offset + PAGE_SIZE;
  const nextCursor = list.length > 0 && nextOffset < total ? String(nextOffset) : null;
  return done({ items, nextCursor });
};

const details = (input, state) => {
  const prefs = input.preferences || {};
  const key = typeof input.mangaKey === 'string' ? input.mangaKey.trim() : '';
  if (!SAFE_KEY.test(key)) return fail('corrupt');
  if (state === null) {
    return httpGet(apiBase(prefs) + '/comic2/' + __urlEncode(key), prefs, { key });
  }
  const env = parseEnvelope(input);
  if (!env) return fail('corrupt');
  if (env.rateLimited) return fail('rateLimited');
  if (env.badStatus) return fail('network');
  const comic = env.results.comic;
  if (!comic || typeof comic !== 'object') return fail('corrupt');
  const title = clean(comic.name, 256, false);
  if (!title) return fail('corrupt');
  const authors = namesOf(comic.author, Infinity, 80, 256);
  const tags = [];
  if (comic.region && comic.region.display) {
    const r = clean(comic.region.display, 48, false);
    if (r) tags.push(r);
  }
  if (Array.isArray(comic.theme)) {
    for (const t of comic.theme) {
      if (tags.length === 64) break;
      const name = clean(t && t.name, 48, false);
      if (name && !tags.includes(name)) tags.push(name);
    }
  }
  const status = comic.status && typeof comic.status.value === 'number' ? mapStatus(comic.status.value) : undefined;
  const description = clean(comic.brief, 4096, true);
  const cover = applyResolution(comic.cover, resolutionOf(prefs));
  const item = { key: state.key, title };
  if (authors.length > 0) item.author = authors.join(', ').slice(0, 256);
  if (status) item.status = status;
  if (tags.length > 0) item.tags = tags;
  if (description) item.description = description;
  if (cover) item.cover = cover;
  return done(item);
};

const chapters = (input, state) => {
  const prefs = input.preferences || {};
  const key = typeof input.mangaKey === 'string' ? input.mangaKey.trim() : '';
  if (!SAFE_KEY.test(key)) return fail('corrupt');

  if (state === null) {
    return httpGet(apiBase(prefs) + '/comic2/' + __urlEncode(key), prefs, { step: 'groups', key });
  }

  const env = parseEnvelope(input);
  if (!env) return fail('corrupt');
  if (env.rateLimited) return fail('rateLimited');
  if (env.badStatus) return fail('network');

  if (state.step === 'groups') {
    const rawGroups = env.results.groups;
    const queue = [];
    if (rawGroups && typeof rawGroups === 'object') {
      const keys = Object.keys(rawGroups);
      // 每组最短的 ["a","b",0] 也需 11 字节，过大的分组表无需排序。
      if (keys.length * 11 > MAX_CONT_BYTES) return fail('corrupt');
      keys.sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b)));
      for (const k of keys) {
        const g = rawGroups[k];
        if (!g || typeof g !== 'object') continue;
        const pathWord = typeof g.path_word === 'string' && SAFE_KEY.test(g.path_word) ? g.path_word : k;
        const count = typeof g.count === 'number' ? g.count : 0;
        if (count > 0 && SAFE_KEY.test(pathWord)) {
          queue.push([pathWord, clean(g.name || pathWord, 60, false) || '默认', 0]);
        }
      }
    }
    if (queue.length === 0) queue.push(['default', '默认', 0]);
    const [gPath] = queue[0];
    const uri = apiBase(prefs) + '/comic/' + __urlEncode(key) + '/group/' + __urlEncode(gPath) +
      '/chapters?limit=' + CHAPTER_LIMIT + '&offset=0&_update=true';
    const nextState = { step: 'page', key, queue, idx: 0, pages: [] };
    return fitsContinuation(nextState) ? httpGet(uri, prefs, nextState) : fail('corrupt');
  }

  const { list, total, offset } = env.results;
  const { queue, idx, pages } = state;
  const cur = queue[idx];
  if (!Array.isArray(list) || !list.length || list.length > CHAPTER_LIMIT ||
      !Number.isSafeInteger(total) || total < cur[2] + list.length ||
      (offset !== undefined && offset !== cur[2]) ||
      (cur[2] > 0 && cur[3] !== total)) return fail('corrupt');

  // 分组名只存一份，日期只存 UTC 日数，末步按原页内序号还原毫秒值。
  const rows = [];
  for (const chapter of list) {
    const chapterKey = typeof chapter?.uuid === 'string' ? chapter.uuid.trim() : '';
    const title = clean(chapter?.name, 200, false);
    if (!SAFE_KEY.test(chapterKey) || !title) return fail('corrupt');
    rows.push([chapterKey, title, parseDateDays(chapter.datetime_created)]);
  }
  pages.push([idx, rows]);

  const nextOffset = cur[2] + list.length;
  let nextIdx = idx;
  if (nextOffset < total) {
    queue[idx] = [cur[0], cur[1], nextOffset, total];
  } else {
    nextIdx = idx + 1;
  }

  if (nextIdx >= queue.length) {
    const chapters = [];
    const groups = new Map();
    for (const [group, entries] of pages) {
      for (let index = 0; index < entries.length; index++) {
        const [chapterKey, title, days] = entries[index];
        // 同一分组内重复说明翻页异常。跨组复用同一章键时沿用首次出现的位置。
        if (groups.get(chapterKey) === group) return fail('corrupt');
        const duplicate = groups.has(chapterKey);
        groups.set(chapterKey, group);
        if (duplicate) continue;
        const entry = { key: chapterKey, title, scanlator: queue[group][1] };
        const uploadDate = days * DAY_MS + index;
        if (uploadDate > 0) entry.uploadDate = uploadDate;
        chapters.push(entry);
      }
    }
    return done(chapters);
  }

  // 不把被请求次数或续页容量截断的章节表作为完整目录交给宿主。
  const nextState = { step: 'page', key, queue, idx: nextIdx, pages };
  if (pages.length >= MAX_CHAPTER_PAGES || !fitsContinuation(nextState)) return fail('corrupt');

  const target = queue[nextIdx];
  const uri = apiBase(prefs) + '/comic/' + __urlEncode(key) + '/group/' + __urlEncode(target[0]) +
    '/chapters?limit=' + CHAPTER_LIMIT + '&offset=' + target[2] + '&_update=true';
  return httpGet(uri, prefs, nextState);
};

const pages = (input, state) => {
  const prefs = input.preferences || {};
  const mangaKey = typeof input.mangaKey === 'string' ? input.mangaKey.trim() : '';
  const chapterKey = typeof input.chapterKey === 'string' ? input.chapterKey.trim() : '';
  if (!SAFE_KEY.test(mangaKey) || !SAFE_KEY.test(chapterKey)) return fail('corrupt');
  if (state === null) {
    const uri = apiBase(prefs) + '/comic/' + __urlEncode(mangaKey) + '/chapter2/' + __urlEncode(chapterKey);
    return httpGet(uri, prefs, { loaded: true });
  }
  const env = parseEnvelope(input);
  if (!env) return fail('corrupt');
  if (env.rateLimited) return fail('rateLimited');
  if (env.badStatus) return fail('network');
  const { chapter, comic } = env.results;
  if (!Array.isArray(chapter?.contents) || !chapter.contents.length || chapter.contents.length >= 10000) return fail('corrupt');
  if ((comic?.path_word !== undefined && comic.path_word !== mangaKey) ||
      (chapter.comic_path_word !== undefined && chapter.comic_path_word !== mangaKey) ||
      (chapter.uuid !== undefined && chapter.uuid !== chapterKey)) return fail('corrupt');
  const { contents, words } = chapter;
  if (words !== undefined && (!Array.isArray(words) || words.length !== contents.length ||
      words.some(word => !Number.isSafeInteger(word) || word < 0) || new Set(words).size !== words.length)) {
    return fail('corrupt');
  }
  const resolution = resolutionOf(prefs);
  const urls = [];
  for (const item of contents) {
    const url = applyResolution(item?.url, resolution);
    if (!url) return fail('corrupt');
    urls.push(url);
  }
  if (words === undefined) return done(urls);
  const order = words.map((_, index) => index).sort((a, b) => words[a] - words[b]);
  return done(order.map(index => urls[index]));
};

const resolveLink = (input, state) => {
  const url = input.url;
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/comic\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(url);
  if (!match || !ALLOWED_LINK_HOSTS.includes(match[1].toLowerCase())) return done(null);
  const mangaKey = match[2];
  if (!SAFE_KEY.test(mangaKey)) return done(null);
  return done({ mangaKey });
};

const filters = () => done([
  { id: 'ordering', type: 'sort', options: ['-popular', '-datetime_updated', 'popular', 'datetime_updated'] },
  { id: 'top', type: 'select', options: ['all', 'japan', 'korea', 'west'] },
  { id: 'theme', type: 'select', options: ['all', 'aiqing', 'huanle', 'maoxian', 'qihuan', 'baihe', 'xiaoyuan', 'kehuan', 'dongfang', 'danmei', 'shenghuo', 'gedou', 'qingsong', 'zhongsheng', 'shenmo', 'mofa', 'xuanyi', 'gaoxiao', 'rexue', 'zhichang', 'zhentan', 'lishi', 'zhanzheng', 'yishijie'] },
  { id: 'q_type', type: 'select', options: ['all', 'name', 'author', 'local'] },
]);

defineMangaSource({
  popular: browseList(false),
  latest: browseList(true),
  search,
  filters,
  details,
  chapters,
  pages,
  resolveLink,
});
