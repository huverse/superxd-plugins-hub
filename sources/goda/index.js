const SITE_HOSTS = ['m.g-mh.org', 'g-mh.org', 'baozimh.org', 'godamh.com', 'bzmh.org'];
const IMAGE_HOSTS = ['c-nd2-1.6wm.top', 't-nd2-1.6wm.top'];
const API = 'https://api-get-v3.mgsearcher.com/api/';
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,511}$/;
const ID = /^[1-9]\d{0,11}$/;
const GENRES = [
  'all', 'fuchou', 'gufeng', 'qihuan', 'nixi', 'yineng', 'zhaixiang', 'chuanyue',
  'rexue', 'chunai', 'xitong', 'zhongsheng', 'maoxian', 'lingyi', 'danvzhu', 'juqing',
  'lianai', 'xuanhuan', 'nvshen', 'kehuan', 'mohuan', 'tuili', 'lieqi', 'zhiyu',
  'doushi', 'yixing', 'qingchun', 'mori', 'xuanyi', 'xiuxian', 'zhandou',
];
const STATUSES = ['all', 'ongoing', 'completed'];
const STATUS_BATCH = 6;
const filters = () => done([
  { id: 'genre', type: 'select', options: GENRES },
  { id: 'status', type: 'select', options: STATUSES },
]);

const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });
const empty = () => done({ items: [], nextCursor: null });
const site = input => 'https://' + (SITE_HOSTS.includes(input.preferences?.siteHost)
  ? input.preferences.siteHost : SITE_HOSTS[0]);
const validSlug = key => typeof key === 'string' && SLUG.test(key);

const resolveLink = ({ url }) => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/manga\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(url);
  return done(match && SITE_HOSTS.includes(match[1].toLowerCase()) && validSlug(match[2])
    ? { mangaKey: match[2] } : null);
};

const get = (input, path, continuation, api = false) => {
  const origin = site(input);
  const headers = { 'user-agent': UA, accept: api ? 'application/json' : 'text/html' };
  if (api) {
    headers.origin = origin;
    headers.referer = origin + '/';
  }
  return {
    type: 'NeedHttp',
    plan: { method: 'GET', uri: (api ? API : origin) + path, headers },
    continuation,
  };
};

const httpError = response => {
  if (response?.status === 429) return fail('rateLimited');
  if (response?.status === 403) return fail('restricted');
  if (response?.status !== 200) return fail('network');
  return typeof response.body === 'string' ? null : fail();
};

const parseJson = text => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const clean = (value, limit = 256) => {
  if (typeof value !== 'string') return '';
  return value.replace(/<[^<>]*>|https?:\/\/\S+/gi, ' ')
    .replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .slice(0, limit).trim();
};

const imagePath = path => typeof path === 'string' && path.length <= 2048 &&
  /^\/[a-zA-Z0-9_./@~-]+\.(?:webp|jpe?g|png)$/i.test(path) &&
  !path.includes('..') && !path.includes('//') && !path.includes('/./');

const coverOf = url => {
  const origin = 'https://c-nc-1.6wm.top';
  if (typeof url !== 'string' || !url.startsWith(origin) || !imagePath(url.slice(origin.length))) return undefined;
  return { url, headers: { 'user-agent': UA } };
};

const readSeries = html => {
  const tag = /<script\b[^<>]*type="application\/ld\+json"[^<>]*>/gi;
  while (tag.test(html)) {
    const end = html.indexOf('</script>', tag.lastIndex);
    if (end < 0) break;
    const series = parseJson(html.slice(tag.lastIndex, end));
    if (series?.['@type'] === 'ComicSeries') return series;
    tag.lastIndex = end + 9;
  }
  return null;
};

const statusOf = series => {
  switch (series.creativeWorkStatus) {
    case '連載中': case '连载中': return 'ongoing';
    case '完結': case '完结': return 'completed';
    case '停止更新': return 'cancelled';
    case '休刊': return 'onHiatus';
  }
};

const readCards = (body, page) => {
  // 空搜索下方的推荐列表和正常结果使用同一套卡片。
  if (/總數:\s*<span[^<>]*>0<\/span>/.test(body)) return { items: [], nextCursor: null };
  const start = /<div\b[^<>]*class="[^"]*\bcardlist\b[^"]*"[^<>]*>/.exec(body);
  if (!start) return null;
  const end = body.indexOf('</main>', start.index);
  const section = body.slice(start.index, end < 0 ? undefined : end);
  const links = /<a\b[^<>]*\bhref="\/manga\/([^"<>]+)"[^<>]*>/g;
  const items = [];
  const seen = new Set();
  let link;
  while ((link = links.exec(section)) !== null) {
    const key = link[1];
    if (!validSlug(key) || seen.has(key)) continue;
    const stop = section.indexOf('</a>', links.lastIndex);
    if (stop < 0 || stop - links.lastIndex > 4096) return null;
    const card = section.slice(links.lastIndex, stop);
    links.lastIndex = stop + 4;
    const heading = /<h3\b[^<>]*class="cardtitle"[^<>]*>([^<>]+)<\/h3>/.exec(card)?.[1];
    const title = clean(heading);
    if (!title) continue;
    seen.add(key);
    const cover = coverOf(/<img\b[^<>]*\bsrc="([^"<>]+)"/.exec(card)?.[1]);
    items.push(cover ? { key, title, cover } : { key, title });
    if (items.length > 500) return null;
  }
  if (!items.length) return null;
  // 需要还原实体时合并标题，只解析一次 DOM。
  if (items.some(item => item.title.includes('&'))) {
    const root = __domParse(items.map(item => '<p>' + item.title + '</p>').join(''));
    const titles = __domSelect(root, 'p');
    if (titles.length !== items.length) return null;
    titles.forEach((node, index) => { items[index].title = clean(__domText(node)); });
  }
  // 末页的下一页链接仍在，目标为当前页。
  const next = /<a\b[^<>]*aria-label="下一頁"[^<>]*>/.exec(section);
  const target = next && /\bhref="([^"<>]+)"/.exec(next[0])?.[1];
  const number = /(?:\/page\/|\?page=)(\d+)$/.exec(target);
  return { items, nextCursor: number && Number(number[1]) === page + 1 ? number[1] : null };
};

const nextStatus = (input, state) => state.pending.length
  ? get(input, '/manga/' + state.pending[0].key, state)
  : done({ items: state.items, nextCursor: state.nextCursor });

const browse = kind => (input, state) => {
  const genre = kind === 'popular' && GENRES.includes(input.filters?.genre) ? input.filters.genre : 'all';
  const status = kind === 'popular' && STATUSES.includes(input.filters?.status) ? input.filters.status : 'all';
  const prefix = genre + '.' + status + '.';
  if (state === null) {
    const cursor = input.cursor || '';
    const position = status !== 'all' && cursor.startsWith(prefix)
      ? /^([1-9]\d{0,4})\.(\d{1,3})$/.exec(cursor.slice(prefix.length)) : null;
    const page = position ? Number(position[1]) : status === 'all' && /^[1-9]\d{0,4}$/.test(cursor) ? Number(cursor) : 1;
    const offset = position ? Number(position[2]) : 0;
    if (kind === 'search') {
      const query = (input.query || '').trim().slice(0, 200);
      if (!query) return empty();
      if (/^\.{1,2}$|[/\\\x00-\x1f\x7f]/.test(query)) return fail();
      return get(input, '/s/' + __urlEncode(query).replace(/\+/g, '%20') + '?page=' + page, { page });
    }
    const path = kind === 'latest' ? '/dayup' : genre === 'all' ? '/hots' : '/manga-tag/' + genre;
    return get(input, path + (page > 1 ? '/page/' + page : ''), { page, offset });
  }
  const error = httpError(input.response);
  if (error) return error;
  if (state.pending) {
    const series = readSeries(input.response.body);
    if (!series) return fail();
    const item = state.pending.shift();
    if (statusOf(series) === status) state.items.push({ ...item, status });
    return nextStatus(input, state);
  }
  const catalog = readCards(input.response.body, state.page);
  if (!catalog) return fail();
  if (status === 'all') return done(catalog);
  // 列表没有状态。只将当前六张卡片传给后续步骤，整批最多七次 HTTP。
  const end = state.offset + STATUS_BATCH;
  const pending = catalog.items.slice(state.offset, end);
  const nextCursor = end < catalog.items.length ? prefix + state.page + '.' + end
    : catalog.nextCursor ? prefix + catalog.nextCursor + '.0' : null;
  return nextStatus(input, { pending, items: [], nextCursor });
};

const bookRequest = input => validSlug(input.mangaKey)
  ? get(input, '/manga/' + input.mangaKey, { key: input.mangaKey }) : fail();

const details = (input, state) => {
  if (state === null) return bookRequest(input);
  const error = httpError(input.response);
  if (error) return error;
  const series = readSeries(input.response.body);
  const title = clean(series?.name);
  if (!title) return fail();
  const item = { key: state.key, title, status: statusOf(series), cover: coverOf(series.image) };
  const description = clean(series.description, 4096);
  if (description) item.description = description;
  if (Array.isArray(series.author)) {
    const author = series.author.slice(0, 16).map(person => clean(person?.name)).filter(Boolean).join('、');
    if (author) item.author = author.slice(0, 256);
  }
  if (Array.isArray(series.genre)) {
    const tags = series.genre.slice(0, 64).map(tag => clean(tag, 48)).filter(Boolean);
    if (tags.length) item.tags = [...new Set(tags)];
  }
  return done(item);
};

const chapters = (input, state) => {
  if (state === null) return bookRequest(input);
  const error = httpError(input.response);
  if (error) return error;
  const body = input.response.body;
  if (!state.mid) {
    const tag = /<div\b[^<>]*\bid="mangachapters"[^<>]*>/i.exec(body);
    const mid = tag && /\bdata-mid="(\d+)"/.exec(tag[0])?.[1];
    if (!mid || !ID.test(mid)) return /章[節节]下架|章[節节]已下架/.test(body) ? fail('restricted') : fail();
    return get(input, 'manga/get?mid=' + mid + '&mode=all', { key: state.key, mid }, true);
  }
  const data = parseJson(body)?.data;
  const rows = data?.chapters;
  if (data?.slug !== state.key || String(data.id) !== state.mid ||
      !Array.isArray(rows) || !rows.length || rows.length > 10000) return fail();
  const result = [];
  const seen = new Set();
  // 按最坏每个 UTF-16 单元三个字节估算，给每个键和 JSON 结构留出空间。
  const limit = Math.min(200, Math.floor((2000000 / rows.length - 56) / 3));
  for (const row of rows) {
    const id = String(row?.id);
    if (!ID.test(id)) return fail();
    if (seen.has(id)) continue;
    const title = clean(row.attributes?.title, limit);
    if (!title) return fail();
    seen.add(id);
    result.push({ key: state.mid + '_' + id, title });
  }
  return done(result);
};

// v2 把 JSON 按自定义 Base64 字母表编码，交错反转七字符块，再轮换三段。
// 标记也可能出现在正文中，按段长定位。
const decodeImages = encoded => {
  if (Array.isArray(encoded)) return encoded;
  if (typeof encoded !== 'string' || !encoded.startsWith('J7r') || !encoded.endsWith('nQ')) return null;
  const length = encoded.length - 10;
  if (length <= 0 || length > 512 * 1024 || length % 4 === 1) return null;
  const first = Math.floor(length / 3);
  const markOne = 3 + Math.floor((length - first) / 2);
  const markTwo = encoded.length - first - 5;
  if (!encoded.startsWith('kD', markOne) || !encoded.startsWith('W4s', markTwo)) return null;
  const payload = encoded.slice(markTwo + 3, -2) + encoded.slice(3, markOne) + encoded.slice(markOne + 2, markTwo);
  const custom = '_-9876543210abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const standard = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const characters = new Array(length);
  for (let index = 0; index < length; index++) {
    const start = index - index % 7;
    const position = start % 14 === 0 ? index : Math.min(start + 7, length) - 1 - index % 7;
    const digit = custom.indexOf(payload[position]);
    if (digit < 0) return null;
    characters[index] = standard[digit];
  }
  try {
    return parseJson(__base64Decode(characters.join('') + '='.repeat((4 - length % 4) % 4)));
  } catch {
    return null;
  }
};

const pages = (input, state) => {
  if (state === null) {
    const match = /^([1-9]\d{0,11})_([1-9]\d{0,11})$/.exec(input.chapterKey);
    if (!validSlug(input.mangaKey) || !match) return fail();
    return get(input, 'v2/chapter/getinfo?m=' + match[1] + '&c=' + match[2], { mid: match[1], id: match[2] }, true);
  }
  const error = httpError(input.response);
  if (error) return error;
  const info = parseJson(input.response.body)?.data?.info;
  if (info?.slug !== input.mangaKey || String(info.mid) !== state.mid || String(info.id) !== state.id) return fail();
  const images = decodeImages(info.images?.images);
  if (!Array.isArray(images) || !images.length || images.length >= 10000) return fail();
  const choice = input.preferences?.imageHost;
  const host = IMAGE_HOSTS.includes(choice) ? choice : IMAGE_HOSTS[0];
  const origin = 'https://' + (Number(info.images.line) === 2 ? host : host.replace('nd2', 'nd3'));
  const order = new Set();
  for (const image of images) {
    if (!imagePath(image?.url) || !Number.isSafeInteger(image.order) || image.order < 0 || order.has(image.order)) return fail();
    order.add(image.order);
  }
  images.sort((left, right) => left.order - right.order);
  return done([...new Set(images.map(image => origin + image.url))]);
};

const resolveImage = ({ uri }) => {
  const match = /^https:\/\/[ct]-nd[23]-1\.6wm\.top(\/.*)$/.exec(uri);
  if (!match || !imagePath(match[1])) return fail('restricted');
  return done({ url: uri, headers: { 'user-agent': UA } });
};

defineMangaSource({
  popular: browse('popular'),
  latest: browse('latest'),
  search: browse('search'),
  filters,
  details,
  chapters,
  pages,
  resolveImage,
  resolveLink,
});
