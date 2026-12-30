const HOSTS = ['komiic.cc', 'komiic.com'];
const PAGE_SIZE = 24;
const COMIC_FIELDS = 'id title imageUrl status authors { name } categories { name }';
const COVER = /^https:\/\/public\.komiic\.(?:cc|com)(\/comics\/[\w-]{1,128}\/cover\.(?:jpe?g|webp|png))$/i;
const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });
const isId = value => typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
const siteHost = input => HOSTS.includes(input.preferences?.siteHost) ? input.preferences.siteHost : HOSTS[0];
const origin = input => 'https://' + siteHost(input);

// 每组最多 40 项。保留 allCategory 的稳定 ID，组合筛选由站点求交集。
const choice = (id, label, type, entries, hint) => ({
  id, label, type, options: entries.map(entry => entry[0]), optionLabels: Object.fromEntries(entries), hint,
});
const category = (id, label, entries) =>
  choice(id, label, 'select', entries, '可与其他分类组合，作品需同时符合所选分类。关键词搜索时无效。');

const SORT = choice('orderBy', '排序', 'sort', [
  ['MONTH_VIEWS', '本月人气'], ['VIEWS', '总浏览量'], ['DATE_UPDATED', '最近更新'],
  ['FAVORITE_COUNT', '收藏最多'],
], '仅对浏览列表生效。月榜不支持分类，选定分类后改按总浏览量排序。');
const STATUS = choice('status', '连载状态', 'select', [
  ['all', '全部状态'], ['ONGOING', '连载中'], ['END', '已完结'],
], '筛选浏览列表中的连载或完结作品。');
const CATEGORIES = [
  category('category', '题材', [
    ['1', '爱情'], ['5', '搞笑'], ['97', '剧情'], ['58', '戏剧'], ['8', '冒险'], ['13', '格斗'],
    ['64', '动作'], ['54', '战斗'], ['59', '生存'], ['35', '武侠'], ['11', '魔幻'], ['12', '魔法'],
    ['57', '黑暗奇幻'], ['17', '科幻'], ['36', '机战'], ['277', '赛博朋克'], ['7', '悬疑'],
    ['23', '推理'], ['25', '侦探'], ['93', '犯罪'], ['9', '恐怖'], ['48', '惊悚'], ['60', '策略'],
    ['3', '神鬼'], ['87', '心理'], ['55', '复仇'], ['42', '黑道'], ['114', '赌博'], ['22', '竞技'],
  ]),
  category('theme', '背景与关系', [
    ['4', '校园'], ['10', '职场'], ['6', '生活'], ['78', '日常'], ['276', '家庭'], ['47', '异世界'],
    ['56', '转生'], ['88', '穿越'], ['31', '社会'], ['61', '政治'], ['32', '历史'], ['255', '宫廷'],
    ['33', '战争'], ['27', '美食'], ['85', '医疗'], ['37', '音乐'], ['34', '舞蹈'], ['40', '体育'],
    ['92', '友情'], ['247', '亲情'], ['70', '性别转换'], ['26', '伪娘'], ['2', '后宫'],
    ['18', '百合'], ['16', '耽美'],
  ]),
  category('style', '风格与受众', [
    ['164', '同人'], ['81', '青春'], ['21', '热血'], ['15', '励志'], ['184', '成长'],
    ['19', '治愈'], ['129', '温馨'], ['20', '萌系'], ['62', '黑暗'], ['86', '致郁'],
    ['113', '少女'], ['246', '青年'], ['123', '女性向'], ['14', '宅男'], ['51', '成人'],
    ['28', '四格'], ['24', '杂志'],
  ]),
];
const filters = () => done([SORT, STATUS, ...CATEGORIES]);

const queryApi = (input, query, variables, continuation = {}) => ({
  type: 'NeedHttp',
  plan: {
    method: 'POST',
    uri: origin(input) + '/api/query',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ query, variables }),
    responseEncoding: 'utf-8',
  },
  continuation,
});

const readData = (response, consume) => {
  if (response?.status === 429) return fail('rateLimited');
  if (response?.status === 401) return fail('unauthorized');
  if (response?.status === 403) return fail('restricted');
  if (response?.status !== 200) return fail('network');
  let result;
  try {
    result = JSON.parse(response.body);
  } catch {
    return fail();
  }
  // GraphQL 即使只返回了部分字段，也可能是 HTTP 200。
  if (result?.errors?.length || !result?.data) return fail();
  return consume(result.data);
};

const clean = (value, limit, multiline = false) => {
  if (typeof value !== 'string') return '';
  let text = value.slice(0, limit * 4).replace(/<[^<>]*>|[<>]/g, ' ')
    .replace(/https?:\/\/\S+/gi, '').replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ');
  text = multiline
    ? text.split('\n').map(line => line.trim().replace(/\s+/g, ' ')).join('\n')
    : text.replace(/\s+/g, ' ');
  return text.trim().slice(0, limit).replace(/[\ud800-\udbff]$/, '').trim();
};

const names = rows => Array.isArray(rows)
  ? [...new Set(rows.slice(0, 64).map(row => clean(row?.name, 80)).filter(Boolean))]
  : [];

const book = (row, host) => {
  if (!isId(row?.id)) return null;
  const title = clean(row.title, 256);
  if (!title) return null;
  const item = { key: row.id, title };
  const author = clean(names(row.authors).join('、'), 256);
  const tags = names(row.categories);
  if (author) item.author = author;
  if (tags.length) item.tags = tags;
  const coverPath = typeof row.imageUrl === 'string' && COVER.exec(row.imageUrl)?.[1];
  if (coverPath) {
    // 两个原生图床使用同一路径，旧版宿主只读取所选线路对应的 url。
    const coverUrl = domain => 'https://public.' + domain + coverPath;
    item.cover = { url: coverUrl(host), alternates: HOSTS.filter(domain => domain !== host).map(coverUrl) };
  }
  if (row.status === 'ONGOING') item.status = 'ongoing';
  if (row.status === 'END') item.status = 'completed';
  return item;
};

const catalog = (rows, host, offset) => {
  const paged = offset !== undefined;
  if (!Array.isArray(rows) || rows.length > (paged ? PAGE_SIZE + 1 : 500)) return fail();
  const items = new Map();
  const more = paged && rows.length > PAGE_SIZE;
  for (const row of more ? rows.slice(0, PAGE_SIZE) : rows) {
    const item = book(row, host);
    if (!item) return fail();
    if (!items.has(item.key)) items.set(item.key, item);
  }
  return done({ items: [...items.values()], nextCursor: more ? String(offset + PAGE_SIZE) : null });
};

const browse = defaultOrder => (input, state) => {
  if (state !== null) return readData(input.response, data => catalog(data.comics, siteHost(input), state.offset));
  const selected = input.filters || {};
  const offset = input.cursor ? Number(input.cursor) : 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647 - PAGE_SIZE) return fail();
  const categoryId = [];
  for (const field of CATEGORIES) {
    if (field.options.includes(selected[field.id])) categoryId.push(selected[field.id]);
  }
  let orderBy = SORT.options.includes(selected.orderBy) ? selected.orderBy : defaultOrder;
  const status = selected.status === 'ONGOING' || selected.status === 'END' ? selected.status : '';
  // 分类接口不支持月榜，直接传 MONTH_VIEWS 会错误地按作品 ID 排序。
  if (orderBy === 'MONTH_VIEWS' && categoryId.length) orderBy = 'VIEWS';
  // 列表无总数，多取一条判断是否存在下一页。
  const pagination = { limit: PAGE_SIZE + 1, offset, orderBy, asc: false, status };
  if (categoryId.length || orderBy === 'FAVORITE_COUNT') {
    return queryApi(input, 'query comicByCategories($categoryId: [ID!]!, $pagination: Pagination!) { ' +
      'comics: comicByCategories(categoryId: $categoryId, pagination: $pagination) { ' + COMIC_FIELDS + ' } }',
      { categoryId, pagination }, { offset });
  }
  const field = orderBy === 'DATE_UPDATED' ? 'recentUpdate' : 'hotComics';
  return queryApi(input, 'query ' + field + '($pagination: Pagination!) { comics: ' +
    field + '(pagination: $pagination) { ' + COMIC_FIELDS + ' } }', { pagination }, { offset });
};

const search = (input, state) => {
  if (state !== null) return readData(input.response, data => catalog(data.searchComicsAndAuthors?.comics, siteHost(input)));
  const keyword = clean(input.query, 200);
  if (!keyword || input.cursor) return done({ items: [], nextCursor: null });
  return queryApi(input, 'query searchComicAndAuthorQuery($keyword: String!) { ' +
    'searchComicsAndAuthors(keyword: $keyword) { comics { ' + COMIC_FIELDS + ' } } }', { keyword });
};

const details = (input, state) => {
  if (!isId(input.mangaKey)) return fail();
  if (state === null) {
    return queryApi(input, 'query comicById($comicId: ID!) { comicById(comicId: $comicId) { ' +
      COMIC_FIELDS + ' description } }', { comicId: input.mangaKey });
  }
  return readData(input.response, data => {
    const item = book(data.comicById, siteHost(input));
    if (item?.key !== input.mangaKey) return fail();
    const description = clean(data.comicById.description, 4096, true);
    if (description) item.description = description;
    return done(item);
  });
};

const chapters = (input, state) => {
  if (!isId(input.mangaKey)) return fail();
  if (state === null) {
    return queryApi(input, 'query chaptersByComicId($comicId: ID!) { chaptersByComicId(comicId: $comicId) ' +
      '{ id serial type size dateCreated dateUpdated } }', { comicId: input.mangaKey });
  }
  return readData(input.response, data => {
    const rows = data.chaptersByComicId;
    if (!Array.isArray(rows) || !rows.length || rows.length > 10000) return fail();
    const seen = new Set();
    const chapters = [];
    const books = [];
    // 站点按序号升序混排连载与单行本，分组后各自从新到旧展示。
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if (!isId(row?.id) || (row.type !== 'chapter' && row.type !== 'book')) return fail();
      if (seen.has(row.id) || row.size === 0) continue;
      seen.add(row.id);
      const serial = clean(Number.isFinite(row.serial) ? String(row.serial) : row.serial, 96);
      if (!serial) return fail();
      const volume = row.type === 'book';
      const number = Number(serial);
      const title = Number.isFinite(number) ? '第' + serial + (volume ? '卷' : '话') : serial;
      const entry = { key: row.id, title, scanlator: volume ? '单行本' : '连载' };
      if (Number.isFinite(number)) entry.number = number;
      const created = Date.parse(row.dateCreated);
      const uploadDate = created > 0 ? created : Date.parse(row.dateUpdated);
      if (uploadDate > 0 && Number.isSafeInteger(uploadDate)) entry.uploadDate = uploadDate;
      (volume ? books : chapters).push(entry);
    }
    return seen.size ? done(chapters.concat(books)) : fail();
  });
};

const imageHeaders = (base, mangaKey, chapterKey) => ({
  Referer: base + '/comic/' + mangaKey + '/chapter/' + chapterKey + '/images/all',
});

const pages = (input, state) => {
  const { mangaKey, chapterKey } = input;
  if (!isId(mangaKey) || !isId(chapterKey)) return fail();
  if (state === null) {
    return queryApi(input, 'query imagesByChapterId($chapterId: ID!) { imagesByChapterId(chapterId: $chapterId) ' +
      '{ kid } }', { chapterId: chapterKey });
  }
  return readData(input.response, data => {
    const rows = data.imagesByChapterId;
    if (!Array.isArray(rows) || !rows.length || rows.length >= 10000) return fail();
    const base = origin(input);
    const headers = imageHeaders(base, mangaKey, chapterKey);
    const context = '?comicId=' + mangaKey + '&chapterId=' + chapterKey;
    const images = new Set();
    for (const row of rows) {
      if (typeof row?.kid !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.kid)) return fail();
      images.add(row.kid);
    }
    return done([...images].map(key => ({ url: base + '/api/image/' + key + context, headers })));
  });
};

// 只传递图片地址时也能还原阅读页来源。实际取图前移除本地章节参数。
const resolveImage = input => {
  const uri = input.uri;
  if (typeof uri !== 'string' || uri.length > 512) return fail();
  if (COVER.test(uri)) return done(uri);
  const match = /^https:\/\/([a-z0-9.-]+)\/api\/image\/([\w-]{1,128})\?comicId=(\d+)&chapterId=(\d+)$/.exec(uri);
  if (!match || !HOSTS.includes(match[1]) || !isId(match[3]) || !isId(match[4])) return fail();
  const base = 'https://' + match[1];
  return done({ url: base + '/api/image/' + match[2], headers: imageHeaders(base, match[3], match[4]) });
};

const resolveLink = input => {
  const url = input.url;
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/comic\/(\d+)\/?(?:[?#].*)?$/i.exec(url);
  return done(match && HOSTS.includes(match[1].toLowerCase()) && isId(match[2]) ? { mangaKey: match[2] } : null);
};

defineMangaSource({
  popular: browse('MONTH_VIEWS'),
  latest: browse('DATE_UPDATED'),
  search,
  filters,
  details,
  chapters,
  pages,
  resolveImage,
  resolveLink,
});
