// 示例 API 只接受短标识符。用固定域名和校验过的 ID 构造地址。
const BOOKS = 'https://api.example.com/books';
const IMAGES = 'https://api.example.com/images/';
const isId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const isText = (text, max) => typeof text === 'string' && text.trim() !== '' &&
  text.length <= max && !/[<>\x00-\x1f\x7f]/.test(text);
const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });

// 首步只提交请求计划。宿主取得响应后会在新引擎中再次调用同一入口。
function getJson(input, state, uri, consume) {
  if (state === null) {
    return {
      type: 'NeedHttp',
      plan: { method: 'GET', uri, headers: { Accept: 'application/json' } },
      continuation: { step: 'read' },
    };
  }
  const { status, body } = input.response;
  if (status === 429) return fail('rateLimited');
  if (status !== 200) return fail('network');
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return fail();
  }
  return data && typeof data === 'object' ? consume(data) : fail();
}

const filters = () => done([
  { id: 'status', type: 'select', options: ['all', 'ongoing', 'completed'] },
]);

function book(row) {
  if (!isId(row?.id) || !isText(row.name, 256)) return null;
  return { key: row.id, title: row.name.trim(), cover: IMAGES + row.id + '-cover.jpg' };
}

const list = mode => (input, state) => {
  const query = (input.query ?? '').trim();
  if (mode === 'search' && !query) return done({ items: [], nextCursor: null });

  const status = input.filters?.status;
  const cursor = input.cursor ?? '';
  let uri = BOOKS + (mode === 'search' ? '?q=' + __urlEncode(query) : '?sort=' + mode);
  if (status && status !== 'all') uri += '&status=' + __urlEncode(status);
  if (cursor) uri += '&cursor=' + __urlEncode(cursor);

  return getJson(input, state, uri, data => {
    if (!Array.isArray(data.books) || data.books.length > 500) return fail();
    const unique = new Map();
    for (const row of data.books) {
      const item = book(row);
      if (!item) return fail();
      unique.set(item.key, item);
    }
    // 服务端可能在末页重复返回本页游标。
    const next = data.next;
    const nextCursor = unique.size && isId(next) && next !== cursor ? next : null;
    return done({ items: [...unique.values()], nextCursor });
  });
};

function details(input, state) {
  if (!isId(input.mangaKey)) return fail();
  return getJson(input, state, BOOKS + '/' + input.mangaKey, data => {
    const item = book(data);
    if (item?.key !== input.mangaKey || !isText(data.summary, 4096)) return fail();
    return done({ ...item, description: data.summary.trim() });
  });
}

function chapters(input, state) {
  if (!isId(input.mangaKey)) return fail();
  return getJson(input, state, BOOKS + '/' + input.mangaKey + '/chapters', data => {
    const rows = data.chapters;
    if (!Array.isArray(rows) || !rows.length || rows.length > 10000) return fail();
    const unique = new Map();
    for (const row of rows) {
      if (!isId(row?.id) || !isText(row.name, 256) || !isText(row.group, 120)) return fail();
      unique.set(row.id, { key: row.id, title: row.name.trim(), scanlator: row.group.trim() });
    }
    return done([...unique.values()]);
  });
}

function pages(input, state) {
  const { mangaKey, chapterKey } = input;
  if (!isId(mangaKey) || !isId(chapterKey)) return fail();
  const uri = BOOKS + '/' + mangaKey + '/chapters/' + chapterKey;
  return getJson(input, state, uri, data => {
    const ids = data.images;
    if (!Array.isArray(ids) || !ids.length || ids.length > 9999 || !ids.every(isId)) return fail();
    const headers = {
      Referer: BOOKS + '/' + mangaKey,
      webp: input.preferences?.format === 'webp' ? '1' : '0',
    };
    // API 已按阅读顺序排列，保留每张图第一次出现的位置。
    return done([...new Set(ids)].map(id => ({ url: IMAGES + id, headers })));
  });
}

function resolveLink(input, state) {
  if (typeof input.url !== 'string') return done(null);
  const match = /^https:\/\/api\.example\.com\/books\/([^/?#]+)\/?(?:[?#]\S*)?$/.exec(input.url);
  return done(match && isId(match[1]) ? { mangaKey: match[1] } : null);
}

defineMangaSource({
  popular: list('popular'),
  latest: list('latest'),
  search: list('search'),
  filters,
  details,
  chapters,
  pages,
  resolveLink,
});
