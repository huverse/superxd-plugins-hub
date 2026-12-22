const SITE = 'https://www.dongmanmanhua.cn';
const MOBILE = 'https://m.dongmanmanhua.cn';
const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const ID = /^[1-9]\d{0,9}$/;
const IMAGE = /^https:\/\/cdn\.dongmanmanhua\.cn\/[a-zA-Z0-9_./-]+\.(?:jpg|jpeg|png|webp)(?:\?x-oss-process=image\/quality,q_\d{1,2})?$/i;
const isImage = url => typeof url === 'string' && url.length <= 4096 && IMAGE.test(url) && !url.includes('..');
const done = value => ({ type: 'Done', value });
const fail = code => ({ type: 'Fail', code });

const get = (uri, continuation) => ({
  type: 'NeedHttp',
  plan: {
    method: 'GET',
    uri,
    headers: { Accept: 'text/html', 'User-Agent': uri.startsWith(MOBILE) ? MOBILE_UA : DESKTOP_UA },
    responseEncoding: 'utf-8',
  },
  continuation,
});

const check = response => {
  if (!response || typeof response.body !== 'string') return 'corrupt';
  if (response.status === 429) return 'rateLimited';
  if (response.status === 401 || response.status === 403) return 'restricted';
  if (response.status !== 200) return 'network';
  return null;
};

const clean = (text, limit) => text.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, limit);
const field = (node, selector, limit) => {
  const value = __domSelectOne(node, selector);
  return value === null ? '' : clean(__domText(value), limit);
};

const bookKey = url => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return null;
  const match = /^https:\/\/(?:www|m)\.dongmanmanhua\.cn(?::443)?\/(?:[a-z0-9_-]+\/[a-z0-9_-]+\/list\?title_no=|episodeList\?titleNo=)([1-9]\d{0,9})(?:&page=[1-9]\d{0,4})?(?:#.*)?$/i.exec(url);
  return match ? match[1] : null;
};

const resolveLink = input => {
  const mangaKey = bookKey(input.url);
  return done(mangaKey ? { mangaKey } : null);
};

const setCover = (item, cover) => {
  if (!cover) return;
  const path = cover.split('?')[0];
  if (isImage(path)) item.cover = path + '?x-oss-process=image/quality,q_70';
};

// 更新页包含全站已完结作品，仅提取本周列表中标记 UP 的卡片。
const updates = body => {
  const start = body.indexOf('id="dailyList"');
  if (start < 0) return null;
  const result = [];
  let hasCards = false;
  const cards = /<a\b[^<>]*class="daily_card_item\b[^<>]*>/gi;
  cards.lastIndex = start;
  let match;
  while ((match = cards.exec(body))) {
    if (match[0].includes('PC_week-page_end-list-item')) break;
    hasCards = true;
    const end = body.indexOf('</a>', cards.lastIndex);
    if (end < 0 || end - match.index > 8192) return null;
    const card = body.slice(match.index, end + 4);
    if (card.includes('txt_ico_up2')) {
      if (result.length >= 300) return null;
      result.push(card);
    }
    cards.lastIndex = end + 4;
  }
  return hasCards ? result.join('') : null;
};

const catalogue = (kind, input, state) => {
  if (state === null) {
    if (kind === 'popular') return get(SITE + '/top', {});
    if (kind === 'latest') return get(SITE + '/dailySchedule', {});
    const query = (input.query || '').trim();
    if (!query) return done({ items: [], nextCursor: null });
    const page = /^[1-9]\d{0,4}$/.test(input.cursor) ? Number(input.cursor) : 1;
    return get(SITE + '/search?keyword=' + __urlEncode(query) + '&page=' + page, { page });
  }
  const error = check(input.response);
  if (error) return fail(error);
  const body = kind === 'latest' ? updates(input.response.body) : input.response.body;
  if (body === null) return fail('corrupt');
  if (kind === 'latest' && !body) return done({ items: [], nextCursor: null });
  const root = __domParse(body);
  const selector = kind === 'popular' ? '.ranking_lst.top .lst_type1 a[href]' :
    kind === 'latest' ? 'a.daily_card_item[href]' : '.card_wrap.search .card_lst a[href]';
  const cards = __domSelect(root, selector);
  if (cards.length > 300) return fail('corrupt');
  if (!cards.length && kind === 'search' && __domSelectOne(root, '.card_wrap.search .card_nodata') !== null) {
    return done({ items: [], nextCursor: null });
  }
  const items = [];
  const seen = new Set();
  for (const card of cards) {
    const link = __domAttr(card, 'href');
    const key = bookKey(link.startsWith('//') ? 'https:' + link : link.startsWith('/') ? SITE + link : link);
    if (!key || seen.has(key)) continue;
    const title = field(card, '.subj', 256);
    if (!title) continue;
    const item = { key, title };
    const author = field(card, '.author', 256);
    if (author) item.author = author;
    const genre = field(card, '.genre', 48);
    if (genre) item.tags = [genre];
    const image = __domSelectOne(card, 'img[src]');
    if (image !== null) setCover(item, __domAttr(image, 'src'));
    seen.add(key);
    items.push(item);
  }
  if (!items.length) return fail('corrupt');
  const pagination = kind === 'search' && /\brecordCount:\s*(\d+),\s*currentPage:\s*(\d+)/.exec(body);
  if (pagination && Number(pagination[2]) !== state.page) return fail('corrupt');
  const nextCursor = pagination && state.page * 18 < Number(pagination[1]) ? String(state.page + 1) : null;
  return done({ items, nextCursor });
};

const details = (key, body) => {
  const start = body.indexOf('class="detail_info');
  if (start < 0) return fail('corrupt');
  const root = __domParse(body.slice(body.lastIndexOf('<', start), start + 16000).replace(/<br\s*\/?>/gi, ' '));
  const info = __domSelectOne(root, '.detail_info');
  if (info === null) return fail('corrupt');
  const title = field(info, '.subj', 256);
  if (!title) return fail('corrupt');
  const item = { key, title };
  const author = field(info, '.author', 256);
  const description = field(info, '.summary', 4096);
  const genre = field(info, '.genre', 128);
  if (author) item.author = author;
  if (description) item.description = description;
  if (genre) item.tags = genre.split(' ').slice(0, 16);
  const cover = /url\(([^)]+)\)/.exec(__domAttr(info, 'style') || '');
  if (cover) setCover(item, cover[1]);
  return done(item);
};

// 移动版按阅读顺序提供完整目录及逐话免费标志。长篇不为每一话创建 DOM 句柄。
const chapters = (mangaKey, body) => {
  const start = body.indexOf('id="_episodeList"');
  const end = body.indexOf('</ul>', start);
  if (start < 0 || end < 0) return fail('corrupt');
  const list = body.slice(start, end);
  const entries = /<li\b[^<>]*data-episode-no="(\d+)"[^<>]*>\s*<a\b([^<>]*)>/gi;
  const result = [];
  const seen = new Set();
  let match;
  let locked = false;
  while ((match = entries.exec(list))) {
    const key = match[1];
    const attrs = match[2];
    const close = list.indexOf('</li>', entries.lastIndex);
    if (close < 0 || !ID.test(key) || !attrs.includes(' data-titleNo="' + mangaKey + '"') ||
        !attrs.includes(' data-episodeNo="' + key + '"')) return fail('corrupt');
    const row = list.slice(entries.lastIndex, close);
    if (row.includes('<li')) return fail('corrupt');
    entries.lastIndex = close + 5;
    if (attrs.includes(' data-free="false"')) {
      locked = true;
      continue;
    }
    if (!attrs.includes(' data-free="true"')) return fail('corrupt');
    if (seen.has(key)) continue;
    const text = /<span class="ellipsis">([^<>]*)<\/span>/.exec(row);
    const title = text && clean(text[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'"), 256);
    if (!title || result.length >= 10000) return fail('corrupt');
    seen.add(key);
    result.push({ key, title });
  }
  return result.length ? done(result) : fail(locked ? 'restricted' : 'corrupt');
};

const book = (parse, input, state) => {
  const key = input.mangaKey;
  if (!ID.test(key)) return fail('corrupt');
  if (state === null) return get(MOBILE + '/episodeList?titleNo=' + key, {});
  const error = check(input.response);
  if (error) return fail(error);
  if (bookKey(input.response.uri) !== key) return fail('corrupt');
  return parse(key, input.response.body);
};

const pages = (input, state) => {
  const { mangaKey, chapterKey } = input;
  if (!ID.test(mangaKey) || !ID.test(chapterKey)) return fail('corrupt');
  if (state === null) return get(MOBILE + '/viewer?titleNo=' + mangaKey + '&episodeNo=' + chapterKey, {});
  const error = check(input.response);
  if (error) return fail(error);
  const body = input.response.body;
  const start = body.indexOf('var imageList = [');
  const end = body.indexOf('];', start);
  if (start < 0 || end < 0) return fail('corrupt');
  const ids = /\btitleNo\s*:\s*(\d+),\s*episodeNo\s*:\s*(\d+)/.exec(body.slice(end, end + 2048));
  if (!ids || ids[1] !== mangaKey || ids[2] !== chapterKey) return fail('corrupt');
  const images = body.slice(start + 'var imageList = ['.length, end).trim();
  if (!images) return fail('restricted');
  if (!images.endsWith('}')) return fail('corrupt');
  const result = [];
  const records = /\s*(,\s*)?\{\s*url\s*:\s*"([^"]+)"[^{}]*\}/y;
  while (records.lastIndex < images.length) {
    const value = records.exec(images);
    if (!value || Boolean(value[1]) !== (result.length > 0) || !isImage(value[2]) || result.length >= 9999) return fail('corrupt');
    // 沿用桌面版的图片质量，避免条漫原图过大。
    const url = value[2].split('?')[0] + '?x-oss-process=image/quality,q_90';
    result.push({ url, headers: { Referer: MOBILE + '/' } });
  }
  return result.length ? done(result) : fail('corrupt');
};

const resolveImage = input => isImage(input.uri)
  ? done({ url: input.uri, headers: { Referer: MOBILE + '/' } }) : fail('corrupt');

defineMangaSource({
  popular: (input, state) => catalogue('popular', input, state),
  latest: (input, state) => catalogue('latest', input, state),
  search: (input, state) => catalogue('search', input, state),
  resolveLink,
  details: (input, state) => book(details, input, state),
  chapters: (input, state) => book(chapters, input, state),
  pages,
  resolveImage,
});
