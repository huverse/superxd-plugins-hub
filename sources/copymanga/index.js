const PAGE_SIZE = 21;
const CHAPTER_LIMIT = 100;
const MAX_CHAPTER_PAGES = 19;
const MAX_CONT_BYTES = 54 * 1024;
const ALLOWED_HOSTS = ['api.copy4000.com', 'api.copy5000.com', 'api.copy3000.com', 'api.2026copy.com', 'api.mangacopy.com'];
const ALLOWED_LINK_HOSTS = ALLOWED_HOSTS.concat([
  '2025copy.com', 'www.2025copy.com', 'mangacopy.com', 'www.mangacopy.com',
  'copy20.com', 'www.copy20.com',
]);
const IMAGE_SUFFIXES = ['.mangafunb.fun', '.mangafuna.xyz', '.mangafunc.fun', '.mangafund.fun'];
const IMAGE_HOSTS = ['mangafunb.fun', 'mangafuna.xyz', 'mangafunc.fun', 'mangafund.fun'];
const SAFE_KEY = /^[a-zA-Z0-9_:.~-]{1,512}$/;

const done = value => ({ type: 'Done', value });
const fail = code => ({ type: 'Fail', code });

const clean = (value, maxLen, keepNewlines) => {
  if (typeof value !== 'string') return '';
  let text = value.replace(/<[^>]+>/g, ' ');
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

const hostOf = url => {
  const m = /^https:\/\/([^\/:?#]+)/i.exec(url);
  return m ? m[1].toLowerCase() : '';
};

const isAllowedImage = url => {
  if (typeof url !== 'string' || !url.startsWith('https://') || url.length > 4096) return false;
  const host = hostOf(url);
  if (!host) return false;
  return IMAGE_HOSTS.includes(host) || IMAGE_SUFFIXES.some(suffix => host.endsWith(suffix));
};

const applyResolution = (url, res) => {
  if (!isAllowedImage(url)) return null;
  return url.replace(/\d+(?=x\.(?:jpg|webp)$)/i, res);
};

const fitsContinuation = state => {
  const json = JSON.stringify(state);
  // 每个 UTF-16 单元最多占三个 UTF-8 字节，小状态无需跨宿主编码。
  if (json.length * 3 <= MAX_CONT_BYTES) return true;
  return json.length <= MAX_CONT_BYTES && __hexEncode(json).length <= 2 * MAX_CONT_BYTES;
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
  const parsed = JSON.parse(input.response.body);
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

const mapSummary = (raw, res) => {
  const key = raw && typeof raw.path_word === 'string' ? raw.path_word.trim() : '';
  const title = clean(raw && raw.name, 256, false);
  if (!SAFE_KEY.test(key) || !title) return null;
  const authors = Array.isArray(raw.author)
    ? raw.author.map(a => clean(a && a.name, 80, false)).filter(Boolean)
    : [];
  const tags = Array.isArray(raw.theme)
    ? raw.theme.map(t => clean(t && t.name, 48, false)).filter(Boolean)
    : [];
  const cover = applyResolution(raw.cover, res);
  const item = { key, title };
  if (authors.length > 0) item.author = authors.join(', ').slice(0, 256);
  if (tags.length > 0) item.tags = tags.slice(0, 32);
  if (cover) item.cover = cover;
  return item;
};

const parseDateMs = text => {
  if (typeof text !== 'string') return 0;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text.trim());
  if (!m) return 0;
  const ms = Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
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
  const list = Array.isArray(env.results.list) ? env.results.list : [];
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
  const list = Array.isArray(env.results.list) ? env.results.list : [];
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
  const authors = Array.isArray(comic.author)
    ? comic.author.map(a => clean(a && a.name, 80, false)).filter(Boolean)
    : [];
  const tags = [];
  if (comic.region && comic.region.display) {
    const r = clean(comic.region.display, 48, false);
    if (r) tags.push(r);
  }
  if (Array.isArray(comic.theme)) {
    for (const t of comic.theme) {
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
  if (tags.length > 0) item.tags = tags.slice(0, 64);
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

  const finalize = rows => {
    const out = [];
    const seen = Object.create(null);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !SAFE_KEY.test(r[0]) || seen[r[0]]) continue;
      seen[r[0]] = true;
      const entry = { key: r[0], title: r[1] };
      if (r[2]) entry.scanlator = r[2];
      if (r[3] > 0) entry.uploadDate = r[3];
      out.push(entry);
    }
    return out.length > 0 ? done(out) : fail('corrupt');
  };

  if (state.step === 'groups') {
    const rawGroups = env.results.groups;
    const queue = [];
    if (rawGroups && typeof rawGroups === 'object') {
      const keys = Object.keys(rawGroups);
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
    const nextState = { step: 'page', key, queue, idx: 0, calls: 1, rows: [] };
    return fitsContinuation(nextState) ? httpGet(uri, prefs, nextState) : fail('corrupt');
  }

  const list = Array.isArray(env.results.list) ? env.results.list : [];
  const total = typeof env.results.total === 'number' ? env.results.total : 0;
  const rows = Array.isArray(state.rows) ? state.rows : [];
  const queue = state.queue;
  const idx = state.idx;
  const cur = queue[idx];
  const groupName = cur[1];

  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const cid = c && typeof c.uuid === 'string' ? c.uuid.trim() : '';
    const cname = clean(c && c.name, 200, false);
    if (!SAFE_KEY.test(cid) || !cname) continue;
    rows.push([cid, cname, groupName, parseDateMs(c.datetime_created) + i]);
  }

  const nextOffset = cur[2] + CHAPTER_LIMIT;
  let nextIdx = idx;
  if (list.length > 0 && nextOffset < total) {
    queue[idx] = [cur[0], cur[1], nextOffset];
  } else {
    nextIdx = idx + 1;
  }

  if (nextIdx >= queue.length || state.calls >= MAX_CHAPTER_PAGES) {
    return finalize(rows);
  }

  const nextState = { step: 'page', key, queue, idx: nextIdx, calls: state.calls + 1, rows };
  if (!fitsContinuation(nextState)) {
    return finalize(rows);
  }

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
  const chapter = env.results.chapter;
  if (!chapter || !Array.isArray(chapter.contents) || chapter.contents.length === 0) return fail('corrupt');
  const contents = chapter.contents;
  const words = Array.isArray(chapter.words) && chapter.words.length === contents.length ? chapter.words : null;
  const ordered = words
    ? contents.map((item, i) => [item, words[i]]).sort((a, b) => a[1] - b[1]).map(pair => pair[0])
    : contents;
  const res = resolutionOf(prefs);
  const urls = [];
  for (const item of ordered) {
    const u = item && applyResolution(item.url, res);
    if (u) urls.push(u);
  }
  return urls.length > 0 ? done(urls) : fail('corrupt');
};

const resolveLink = (input, state) => {
  const url = input.url;
  if (typeof url !== 'string' || url.length > 4096) return done(null);
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/comic\/([^/?#]+)\/?(?:[?#][^\s\\]*)?$/i.exec(url);
  if (!match || !ALLOWED_LINK_HOSTS.includes(match[1].toLowerCase())) return done(null);
  const mangaKey = match[2];
  if (!SAFE_KEY.test(mangaKey) || mangaKey === '.' || mangaKey === '..') return done(null);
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
