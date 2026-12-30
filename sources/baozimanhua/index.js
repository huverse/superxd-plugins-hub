const PAGE_SIZE = 36;
const SITE_HOSTS = ['cn.webmota.com', 'tw.webmota.com', 'www.baozimh.com', 'tw.twmanga.com'];
const READER_HOSTS = ['appgb-vdkr.baozimh.com', 'appgb1-vdkr.baozimh.com', 'appgb2-vdkr.baozimh.com'];
const COVER_HOSTS = ['s1.baozicdn.com', 's.baozicdn.com', 's1.bzcdn.net'];
const IMAGE_HOSTS = ['baozicdn.com', 'bzcdn.net'];
const IMAGE_SUFFIXES = ['.baozicdn.com', '.bzcdn.net'];
const UNSAFE_IMAGE_PATH = /(?:^|\/)\.{1,2}(?:\/|$)|\\|%(?:25|2e|2f|5c)/i;
const PLACEHOLDER_IMAGE = /(?:^|[-_/.])(?:qr(?:[-_]?code)?|erweima|placeholder|banner)(?:[-_/.\d]|$)/i;
const SAFE_KEY = /^(?!\.{1,2}$)[a-zA-Z0-9_:.~-]{1,512}$/;
const CHAPTER_KEY = /^(\d+)_(\d+)$/;
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const done = value => ({ type: 'Done', value });
const fail = code => ({ type: 'Fail', code });

const decodeEntities = text =>
  !text.includes('&') ? text : text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => {
      const code = parseInt(d, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    });

const clean = (value, maxLen, keepNewlines) => {
  if (typeof value !== 'string') return '';
  let text = decodeEntities(value.includes('<') ? value.replace(/<[^<>]+>/g, ' ') : value);
  text = keepNewlines
    ? text.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    : text.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ');
  text = text.trim();
  return maxLen && text.length > maxLen ? text.slice(0, maxLen).trim() : text;
};

const siteHostOf = prefs =>
  prefs && SITE_HOSTS.includes(prefs.siteHost) ? prefs.siteHost : SITE_HOSTS[0];

const readerHostOf = prefs =>
  prefs && READER_HOSTS.includes(prefs.readerHost) ? prefs.readerHost : READER_HOSTS[0];

const coverHostOf = prefs =>
  prefs && COVER_HOSTS.includes(prefs.coverHost) ? prefs.coverHost : COVER_HOSTS[0];

const resolveLink = (input, state) => {
  const url = input.url;
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/comic\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(url);
  if (!match || !SITE_HOSTS.includes(match[1].toLowerCase())) return done(null);
  const mangaKey = match[2];
  if (!SAFE_KEY.test(mangaKey)) return done(null);
  return done({ mangaKey });
};

const hostOf = url => {
  const m = /^https:\/\/([a-z0-9.-]+)(?::443)?(?:[/?]|$)/i.exec(url);
  return m ? m[1].toLowerCase() : '';
};

const isAllowedImage = url => {
  if (typeof url !== 'string' || !url.startsWith('https://') || url.length > 4096) return false;
  const host = hostOf(url);
  if (!host) return false;
  return IMAGE_HOSTS.includes(host) || IMAGE_SUFFIXES.some(suffix => host.endsWith(suffix));
};

const normalizeCover = (raw, prefs) => {
  if (typeof raw !== 'string') return null;
  const trimmed = decodeEntities(raw).trim();
  if (!trimmed || trimmed.includes('default_cover')) return null;
  let path = '';
  const m = /\/cover\/([^?#\s"']+)/i.exec(trimmed);
  if (m) {
    path = m[1];
  } else if (/^[a-zA-Z0-9._\/-]+$/.test(trimmed)) {
    path = trimmed.replace(/^\/+/, '');
  } else {
    return isAllowedImage(trimmed) ? trimmed : null;
  }
  if (!path || path.includes('..') || UNSAFE_IMAGE_PATH.test(path)) return null;
  const primary = coverHostOf(prefs);
  const coverUrl = host => 'https://' + host + '/baozimhapp/cover/' + path;
  const url = coverUrl(primary);
  if (!isAllowedImage(url)) return null;
  return { url, alternates: COVER_HOSTS.filter(host => host !== primary).map(coverUrl) };
};

const parsePage = cursor => {
  if (!cursor) return 1;
  const n = parseInt(String(cursor), 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
};

const httpGet = (uri, accept, continuation) => ({
  type: 'NeedHttp',
  plan: {
    method: 'GET',
    uri,
    headers: {
      Accept: accept,
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
      'User-Agent': UA,
    },
    responseEncoding: 'utf-8',
  },
  continuation,
});

const checkHttp = input => {
  if (!input.response || typeof input.response.body !== 'string') return 'corrupt';
  if (input.response.status === 429) return 'rateLimited';
  if (input.response.status < 200 || input.response.status >= 300) return 'network';
  return null;
};

// 跳过整个页头、脚本和样式。缺少闭合标签时停止，避免从每个起点重扫余下全文。
const stripHeadNoise = html => {
  const start = /<(head|style|script)\b/gi;
  const ends = { head: /<\/head\s*>/gi, style: /<\/style\s*>/gi, script: /<\/script\s*>/gi };
  const parts = [];
  let cursor = 0;
  let match;
  while ((match = start.exec(html)) !== null) {
    if (match.index > cursor) parts.push(html.slice(cursor, match.index));
    const end = ends[match[1].toLowerCase()];
    end.lastIndex = start.lastIndex;
    if (!end.test(html)) return parts.join('');
    cursor = start.lastIndex = end.lastIndex;
  }
  if (!cursor) return html;
  parts.push(html.slice(cursor));
  return parts.join('');
};

const parseCards = (html, prefs) => {
  const body = stripHeadNoise(html);
  const cards = /<div\s+class="comics-card\b/gi;
  const items = [];
  const seen = Object.create(null);
  let card = cards.exec(body);
  while (card) {
    const start = cards.lastIndex;
    card = cards.exec(body);
    const chunk = body.slice(start, Math.min(start + 3000, card ? card.index : body.length));
    const linkM = /href="\/comic\/([a-zA-Z0-9_:.~-]+)(?:[/?#"]|$)/i.exec(chunk);
    if (!linkM || !SAFE_KEY.test(linkM[1])) continue;
    const key = linkM[1];
    if (seen[key]) continue;
    const h3M = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(chunk);
    const titleAttrM = /title="([^"]+)"/i.exec(chunk);
    const title = clean(h3M ? h3M[1] : (titleAttrM ? titleAttrM[1] : ''), 256, false);
    if (!title) continue;
    seen[key] = true;
    const item = { key, title };
    const coverM = /src="(https?:\/\/[^"]+\/cover\/[^"]+)"/i.exec(chunk);
    if (coverM) {
      const cover = normalizeCover(coverM[1], prefs);
      if (cover) item.cover = cover;
    }
    const authorM = /<small[^>]*class="[^"]*tags[^"]*"[^>]*>([\s\S]*?)<\/small>/i.exec(chunk);
    if (authorM) {
      const author = clean(authorM[1], 256, false);
      if (author) item.author = author;
    }
    const tags = [];
    const tabRe = /<span[^>]*class="[^"]*\btab\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
    let tm;
    while ((tm = tabRe.exec(chunk)) !== null) {
      if (tags.length === 32) break;
      const name = clean(tm[1], 48, false);
      if (name && !tags.includes(name)) tags.push(name);
    }
    if (tags.length > 0) item.tags = tags;
    items.push(item);
    if (items.length > 500) return fail('corrupt');
  }
  return done({ items, nextCursor: null });
};

const popular = (input, state) => {
  const prefs = input.preferences || {};
  const filters = input.filters || {};
  const page = parsePage(input.cursor);
  if (state === null) {
    const host = siteHostOf(prefs);
    const type = filters.type && filters.type !== '' ? filters.type : 'all';
    const region = filters.region && filters.region !== '' ? filters.region : 'all';
    const stateFilter = filters.state && filters.state !== '' ? filters.state : 'all';
    const origin = 'https://' + host;
    const uri = origin + '/api/bzmhq/amp_comic_list?type=' + __urlEncode(type) +
      '&region=' + __urlEncode(region) +
      '&state=' + __urlEncode(stateFilter) +
      '&filter=*&page=' + page +
      '&limit=' + PAGE_SIZE +
      '&language=tw&__amp_source_origin=' + __urlEncode(origin);
    return httpGet(uri, 'application/json', { page });
  }
  const err = checkHttp(input);
  if (err) return fail(err);
  const parsed = JSON.parse(input.response.body);
  if (!Array.isArray(parsed?.items) || parsed.items.length > 500) return fail('corrupt');
  const items = [];
  for (const raw of parsed.items) {
    const key = raw && typeof raw.comic_id === 'string' ? raw.comic_id.trim() : '';
    const title = clean(raw && raw.name, 256, false);
    if (!SAFE_KEY.test(key) || !title) continue;
    const item = { key, title };
    const author = clean(raw.author, 256, false);
    if (author) item.author = author;
    const cover = normalizeCover(raw.topic_img, prefs);
    if (cover) item.cover = cover;
    const tags = [];
    if (Array.isArray(raw.type_names)) {
      for (const t of raw.type_names) {
        if (tags.length === 32) break;
        const name = clean(t, 48, false);
        if (name && !tags.includes(name)) tags.push(name);
      }
    }
    if (tags.length > 0) item.tags = tags;
    items.push(item);
  }
  const nextCursor = parsed.next && items.length > 0 ? String(state.page + 1) : null;
  return done({ items, nextCursor });
};

const latest = (input, state) => {
  const prefs = input.preferences || {};
  if (state === null) {
    const uri = 'https://' + siteHostOf(prefs) + '/list/new';
    return httpGet(uri, 'text/html', { loaded: true });
  }
  const err = checkHttp(input);
  if (err) return fail(err);
  return parseCards(input.response.body, prefs);
};

const search = (input, state) => {
  const prefs = input.preferences || {};
  if (state === null) {
    const query = clean(input.query || '', 200, false);
    if (!query) return done({ items: [], nextCursor: null });
    const uri = 'https://' + siteHostOf(prefs) + '/search?q=' + __urlEncode(query);
    return httpGet(uri, 'text/html', { loaded: true });
  }
  const err = checkHttp(input);
  if (err) return fail(err);
  return parseCards(input.response.body, prefs);
};

const mapStatus = tags => {
  for (const tag of tags) {
    if (tag.includes('連載') || tag.includes('连载')) return 'ongoing';
    if (tag.includes('完結') || tag.includes('完结')) return 'completed';
  }
  return undefined;
};

const details = (input, state) => {
  const prefs = input.preferences || {};
  const key = typeof input.mangaKey === 'string' ? input.mangaKey.trim() : '';
  if (!SAFE_KEY.test(key)) return fail('corrupt');
  if (state === null) {
    const uri = 'https://' + siteHostOf(prefs) + '/comic/' + __urlEncode(key);
    return httpGet(uri, 'text/html', { key });
  }
  const err = checkHttp(input);
  if (err) return fail(err);
  const body = stripHeadNoise(input.response.body);
  const cut = body.indexOf('id="chapter-items"');
  const detail = body.indexOf('class="comics-detail');
  const start = detail > 0 ? Math.max(0, body.lastIndexOf('<', detail)) : 0;
  const headSlice = body.slice(start, cut > start ? Math.min(cut, start + 32000) : start + 32000);
  const root = __domParse(headSlice);
  const titleNode = __domSelectOne(root, 'h1.comics-detail__title') || __domSelectOne(root, 'h1');
  const title = clean(titleNode !== null ? __domText(titleNode) : '', 256, false);
  if (!title) return fail('corrupt');
  const item = { key: state.key, title };
  const authorNode = __domSelectOne(root, '.comics-detail__author');
  if (authorNode !== null) {
    const author = clean(__domText(authorNode), 256, false);
    if (author) item.author = author;
  }
  const descNode = __domSelectOne(root, 'p.comics-detail__desc');
  if (descNode !== null) {
    const desc = clean(__domText(descNode), 4096, true);
    if (desc) item.description = desc;
  }
  const tagNodes = __domSelect(root, '.tag-list span.tag');
  const rawTags = [];
  for (const t of tagNodes.slice(0, 128)) {
    const name = clean(__domText(t), 48, false);
    if (name && !rawTags.includes(name)) rawTags.push(name);
  }
  const status = mapStatus(rawTags);
  if (status) item.status = status;
  const tags = rawTags.filter(t => !t.includes('連載') && !t.includes('连载') && !t.includes('完結') && !t.includes('完结'));
  if (tags.length > 0) item.tags = tags.slice(0, 64);
  const posterNode = __domSelectOne(root, '.comics-detail amp-img[src]') || __domSelectOne(root, 'amp-img[src*="/cover/"]');
  if (posterNode !== null) {
    const cover = normalizeCover(__domAttr(posterNode, 'src'), prefs);
    if (cover) item.cover = cover;
  }
  return done(item);
};

const chapters = (input, state) => {
  const prefs = input.preferences || {};
  const key = typeof input.mangaKey === 'string' ? input.mangaKey.trim() : '';
  if (!SAFE_KEY.test(key)) return fail('corrupt');
  if (state === null) {
    const uri = 'https://' + siteHostOf(prefs) + '/comic/' + __urlEncode(key);
    return httpGet(uri, 'text/html', { key });
  }
  const err = checkHttp(input);
  if (err) return fail(err);
  const body = stripHeadNoise(input.response.body);
  const idx = body.indexOf('id="chapter-items"');
  const re = /<a\b[^<>]*href="[^"<>]*section_slot=(\d+)&(?:amp;)?chapter_slot=(\d+)[^"<>]*"[^<>]*>/gi;
  re.lastIndex = Math.max(0, idx);
  const boundary = /<a\b|<\/a>/gi;
  const rows = [];
  const seen = Object.create(null);
  let m;
  while ((m = re.exec(body)) !== null) {
    // 不跨过下一个链接取标题，残缺锚点也只扫描一次。
    boundary.lastIndex = re.lastIndex;
    const end = boundary.exec(body);
    if (!end || end[0][1] !== '/') return fail('corrupt');
    const sec = parseInt(m[1], 10);
    const ch = parseInt(m[2], 10);
    if (!Number.isSafeInteger(sec) || !Number.isSafeInteger(ch)) return fail('corrupt');
    const ckey = sec + '_' + ch;
    if (seen[ckey]) continue;
    const title = clean(body.slice(re.lastIndex, end.index), 200, false);
    if (!title) continue;
    seen[ckey] = true;
    const entry = { key: ckey, title };
    if (sec > 0) entry.scanlator = '分卷 ' + sec;
    rows.push({ sec, ch, entry });
    if (rows.length > 10000) return fail('corrupt');
  }
  if (rows.length === 0) return fail('corrupt');
  rows.sort((a, b) => (a.sec !== b.sec ? a.sec - b.sec : a.ch - b.ch));
  return done(rows.map(r => r.entry));
};

const pages = (input, state) => {
  const prefs = input.preferences || {};
  const mangaKey = typeof input.mangaKey === 'string' ? input.mangaKey.trim() : '';
  const chapterKey = typeof input.chapterKey === 'string' ? input.chapterKey.trim() : '';
  if (!SAFE_KEY.test(mangaKey) || !CHAPTER_KEY.test(chapterKey)) return fail('corrupt');
  const readerRoot = 'https://' + readerHostOf(prefs) + '/';
  if (state === null) {
    const uri = readerRoot + 'baozimhapp/comic/chapter/' +
      __urlEncode(mangaKey) + '/' + chapterKey + '.html';
    return httpGet(uri, 'text/html', { loaded: true });
  }
  const err = checkHttp(input);
  if (err) return fail(err);
  const body = stripHeadNoise(input.response.body);
  const urls = [];
  const seen = Object.create(null);
  for (const [tag] of body.matchAll(/<img(?=\s)(?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attributes = Object.create(null);
    for (const match of tag.replace(/\/?>$/, '').slice(4).matchAll(/([^\s"'<>=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g)) {
      if (match[2] !== undefined || match[3] !== undefined || match[4] !== undefined) {
        attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4];
      }
    }
    if (!attributes.class?.split(/\s+/).includes('comic-contain__item')) continue;
    const raw = decodeEntities(attributes['data-src'] ?? attributes.src ?? '').trim();
    if (!raw || !isAllowedImage(raw)) return fail('corrupt');
    if (seen[raw]) continue;
    const image = /^https:\/\/[^/?#]+\/scomic\/([^/?#]+)\/([^?#]+)(?:\?[^#]*)?$/.exec(raw);
    if (!image || image[1] !== mangaKey || UNSAFE_IMAGE_PATH.test(image[2]) ||
        PLACEHOLDER_IMAGE.test(image[2])) return fail('corrupt');
    seen[raw] = true;
    // 正文图床缺少阅读站来源时会以 HTTP 200 返回二维码。
    urls.push({ url: raw, headers: { Referer: readerRoot } });
    if (urls.length >= 10000) return fail('corrupt');
  }
  return urls.length > 0 ? done(urls) : fail('corrupt');
};

const filters = () => done([
  { id: 'type', type: 'select', options: ['all', 'lianai', 'chunai', 'gufeng', 'yineng', 'xuanyi', 'juqing', 'kehuan', 'qihuan', 'xuanhuan', 'chuanyue', 'mouxian', 'tuili', 'wuxia', 'gedou', 'zhanzheng', 'rexie', 'gaoxiao', 'danuzhu', 'dushi', 'zongcai', 'hougong', 'richang', 'hanman', 'shaonian', 'qita'] },
  { id: 'region', type: 'select', options: ['all', 'cn', 'jp', 'kr', 'en'] },
  { id: 'state', type: 'select', options: ['all', 'serial', 'pub'] },
]);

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
