const ORIGIN = 'https://books.example.com';
const validKey = key => typeof key === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(key);
const done = value => ({ type: 'Done', value });
const corrupt = () => ({ type: 'Fail', code: 'corrupt' });
const get = (path, continuation = {}) => ({
  type: 'NeedHttp',
  plan: { method: 'GET', uri: ORIGIN + path, headers: { Accept: 'text/html' } },
  continuation,
});

// 这个站把导航、推荐及大段脚本放在 <main> 外。只把正文交给 DOM 助手。
const fromHtml = (start, parse) => (input, state) => {
  if (state === null) return start(input);
  const { status, uri, body } = input.response;
  if (status === 429) return { type: 'Fail', code: 'rateLimited' };
  if (status !== 200) return { type: 'Fail', code: 'network' };
  if (typeof body !== 'string') return corrupt();
  const begin = body.indexOf('<main>');
  const end = body.indexOf('</main>', begin);
  if (begin < 0 || end < 0) return corrupt();
  const root = __domParse(body.slice(begin, end + '</main>'.length));
  return parse(root, state, uri);
};

// 分享链接和列表链接使用同一条规则。仅允许本站书页，忽略查询参数和片段。
const bookKey = url => {
  const prefix = ORIGIN + '/book/';
  if (typeof url !== 'string' || !url.startsWith(prefix) || /[\\\s\x00-\x1f\x7f]/.test(url)) return null;
  const key = url.slice(prefix.length).split(/[?#]/, 1)[0].replace(/\/$/, '');
  return validKey(key) ? key : null;
};

const resolveLink = (input, state) => {
  const mangaKey = bookKey(input.url);
  return done(mangaKey ? { mangaKey } : null);
};

// data-src 是原图，src 可能是占位图。相对路径按响应的最终地址解析。
const imageUrl = (node, uri) => {
  if (node === null) return null;
  const src = __domAttr(node, 'data-src') || __domAttr(node, 'src');
  if (!src) return null;
  try {
    const url = __urlResolve(uri, src);
    return url.startsWith(ORIGIN + '/images/') ? url : null;
  } catch {
    return null;
  }
};

const readShelf = (root, state, uri) => {
  const shelf = __domSelectOne(root, '.shelf');
  if (shelf === null) return corrupt();
  const items = [];
  const seen = new Set();
  const links = __domSelect(shelf, 'a.book');
  if (links.length > 500) return corrupt();
  for (const link of links) {
    const href = __domAttr(link, 'href') || '';
    const key = bookKey(href.startsWith('/') ? ORIGIN + href : href);
    if (!key || seen.has(key)) continue;
    const title = __domText(link);
    if (!title) continue;
    seen.add(key);
    const cover = imageUrl(__domSelectOne(link, 'img'), uri);
    items.push(cover ? { key, title, cover } : { key, title });
  }
  if (links.length && !items.length) return corrupt();
  return done({ items, nextCursor: null });
};

const openSearch = input => {
  const query = (input.query || '').trim();
  if (!query) return done({ items: [], nextCursor: null });
  return get('/shelf/search?q=' + __urlEncode(query));
};

// 详情和章节发出完全相同的 GET，支持宿主在一次同步内复用响应。
const openBook = ({ mangaKey }) => validKey(mangaKey)
  ? get('/book/' + mangaKey, { key: mangaKey })
  : corrupt();

const readDetails = (root, { key }, uri) => {
  const heading = __domSelectOne(root, 'h1');
  const title = heading === null ? '' : __domText(heading);
  if (!title) return corrupt();
  const book = { key, title };
  const author = __domSelectOne(root, '.author');
  if (author !== null) book.author = __domText(author);
  const cover = imageUrl(__domSelectOne(root, 'img.cover'), uri);
  if (cover) book.cover = cover;
  return done(book);
};

const readChapters = root => {
  const chapters = [];
  const seen = new Set();
  for (const link of __domSelect(root, 'a.chapter')) {
    const key = __domAttr(link, 'data-id');
    const title = __domText(link);
    if (!validKey(key) || !title) return corrupt();
    if (seen.has(key)) continue;
    seen.add(key);
    const scanlator = __domAttr(link, 'data-group');
    chapters.push(scanlator ? { key, title, scanlator } : { key, title });
  }
  return chapters.length ? done(chapters) : corrupt();
};

const openChapter = ({ mangaKey, chapterKey }) => validKey(mangaKey) && validKey(chapterKey)
  ? get('/book/' + mangaKey + '/' + chapterKey)
  : corrupt();

const readPages = (root, state, uri) => {
  const pages = new Set();
  for (const node of __domSelect(root, 'img.page')) {
    const url = imageUrl(node, uri);
    if (!url) return corrupt(); // 避免把缺页章节当作完整结果。
    pages.add(url);
  }
  return pages.size ? done([...pages]) : corrupt();
};

defineMangaSource({
  popular: fromHtml(() => get('/shelf/popular'), readShelf),
  latest: fromHtml(() => get('/shelf/latest'), readShelf),
  search: fromHtml(openSearch, readShelf),
  details: fromHtml(openBook, readDetails),
  chapters: fromHtml(openBook, readChapters),
  pages: fromHtml(openChapter, readPages),
  resolveLink,
});
