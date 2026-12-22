const PAGE_SIZE = 24;
const CHAPTER_LIMIT = 100;
const MAX_CHAPTER_PAGES = 20;
const MAX_CONT_BYTES = 54 * 1024;
const INCLUDES = 'includes[]=cover_art&includes[]=author';
const STATUSES = { ongoing: 'ongoing', completed: 'completed', hiatus: 'onHiatus', cancelled: 'cancelled' };
const DEMOGRAPHICS = ['shounen', 'shoujo', 'seinen', 'josei', 'none'];
const ORDERS = ['followedCount', 'latestUploadedChapter', 'rating', 'createdAt', 'title'];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const IMAGE_BASE = /^https:\/\/(?:uploads\.mangadex\.org|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+mangadex\.network)(?::443)?\/?$/i;
const IMAGE_NAME = /^[a-z0-9_-]{1,240}\.(?:jpe?g|png|gif|webp|avif)$/i;
const isUuid = value => typeof value === 'string' && UUID.test(value) && value !== '00000000-0000-0000-0000-000000000000';
const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });

const filters = () => done([
  {
    id: 'status', type: 'select', label: '连载状态', options: ['all', ...Object.keys(STATUSES)],
    optionLabels: { all: '全部状态', ongoing: '连载中', completed: '已完结', hiatus: '休刊中', cancelled: '已腰斩' },
    hint: '按原作的连载状态筛选。',
  },
  {
    id: 'demographic', type: 'select', label: '读者群', options: ['all', ...DEMOGRAPHICS],
    optionLabels: { all: '全部读者群', shounen: '少年漫画', shoujo: '少女漫画', seinen: '青年漫画', josei: '女性漫画', none: '未分类' },
    hint: '按原作出版时面向的读者群筛选。',
  },
  {
    id: 'order', type: 'sort', label: '排序', options: ['default', ...ORDERS],
    optionLabels: {
      default: '默认排序', followedCount: '收藏最多', latestUploadedChapter: '最新更新',
      rating: '评分最高', createdAt: '最新收录', title: '书名升序',
    },
    hint: '默认按热门、最近上传章节或搜索相关度排序。',
  },
]);

const languages = preferences => {
  const mode = preferences?.langMode;
  return mode === 'zh' || mode === 'zh-hk' ? [mode] : ['zh', 'zh-hk'];
};

const ratings = preferences => preferences?.contentRating === 'safe' ? ['safe'] : ['safe', 'suggestive'];
const arrayQuery = (name, values) => values.map(value => '&' + name + '[]=' + value).join('');
const getApi = (path, continuation = {}) => ({
  type: 'NeedHttp',
  plan: {
    method: 'GET',
    uri: 'https://api.mangadex.org' + path,
    headers: { Accept: 'application/json', 'User-Agent': 'SuperXD-Manga/2.0' },
    responseEncoding: 'utf-8',
  },
  continuation,
});

const readResponse = (response, consume) => {
  if (response?.status === 429) return fail('rateLimited');
  if (response?.status !== 200) return fail('network');
  let result;
  try {
    result = JSON.parse(response.body);
  } catch {
    return fail();
  }
  return result?.result === 'ok' ? consume(result) : fail();
};

const clean = (value, limit, multiline = false) => {
  if (typeof value !== 'string') return '';
  let text = value.slice(0, limit * 4)
    .replace(/<[^<>]*>|[<>]/g, ' ')
    .replace(/\[([^\]\n]{1,256})\]\(https?:\/\/[^)\n]*\)/gi, '$1')
    .replace(/https?(?::\/\/|%3a)\S+/gi, '')
    .replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ');
  if (!multiline) text = text.replace(/\s+/g, ' ');
  return text.trim().slice(0, limit).replace(/[\ud800-\udbff]$/, '').trim();
};

const localized = (primary, alternatives = []) => {
  const translations = [primary, ...alternatives].filter(item => item && typeof item === 'object');
  for (const language of ['zh', 'zh-hk', 'en', 'ja-ro']) {
    for (const translation of translations) {
      const value = translation[language];
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  for (const translation of translations) {
    const value = Object.values(translation).find(text => typeof text === 'string' && text.trim());
    if (value) return value;
  }
  return '';
};

const names = (relationships, type, limit) => {
  const values = relationships.filter(row => row?.type === type)
    .map(row => clean(row.attributes?.name, limit)).filter(Boolean);
  return clean([...new Set(values)].join('、'), limit);
};

const book = (row, full) => {
  const attributes = row?.attributes;
  if (!isUuid(row?.id) || !attributes || !Array.isArray(row.relationships)) return null;
  const alternatives = Array.isArray(attributes.altTitles) ? attributes.altTitles : [];
  const title = clean(localized(attributes.title, alternatives), 256);
  if (!title) return null;
  const item = { key: row.id, title };
  const author = names(row.relationships, 'author', 256);
  const artist = full && names(row.relationships, 'artist', 256);
  if (author || artist) item.author = clean([...new Set([author, artist].filter(Boolean))].join('、'), 256);
  const filename = row.relationships.find(relation => relation?.type === 'cover_art')?.attributes?.fileName;
  if (typeof filename === 'string' && IMAGE_NAME.test(filename)) {
    item.cover = 'https://uploads.mangadex.org/covers/' + row.id + '/' + filename + '.512.jpg';
  }
  if (full) {
    const description = clean(localized(attributes.description), 4096, true);
    if (description) item.description = description;
    if (Object.keys(STATUSES).includes(attributes.status)) item.status = STATUSES[attributes.status];
    if (Array.isArray(attributes.tags)) {
      const tags = attributes.tags.map(tag => clean(localized(tag?.attributes?.name), 48)).filter(Boolean);
      if (tags.length) item.tags = [...new Set(tags)].slice(0, 64);
    }
  }
  return item;
};

const validPage = (result, offset, limit) =>
  Array.isArray(result.data) && result.data.length <= limit &&
  result.offset === offset && Number.isSafeInteger(result.total) &&
  result.total >= offset + result.data.length;

const browse = defaultOrder => (input, state) => {
  const allowedRatings = ratings(input.preferences);
  if (state === null) {
    const query = defaultOrder === 'relevance' ? clean(input.query, 200) : '';
    if (defaultOrder === 'relevance' && !query) return done({ items: [], nextCursor: null });
    const offset = input.cursor ? Number(input.cursor) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) return fail();
    const { status, demographic, order } = input.filters || {};
    const sort = ORDERS.includes(order) ? order : defaultOrder;
    let path = '/manga?limit=' + PAGE_SIZE + '&offset=' + offset;
    if (query) path += '&title=' + __urlEncode(query);
    path += arrayQuery('availableTranslatedLanguage', languages(input.preferences)) +
      '&' + INCLUDES + arrayQuery('contentRating', allowedRatings);
    if (Object.keys(STATUSES).includes(status)) path += '&status[]=' + status;
    if (DEMOGRAPHICS.includes(demographic)) path += '&publicationDemographic[]=' + demographic;
    path += '&order[' + sort + ']=' + (sort === 'title' ? 'asc' : 'desc');
    return getApi(path, { offset });
  }
  return readResponse(input.response, result => {
    if (!validPage(result, state.offset, PAGE_SIZE)) return fail();
    const items = new Map();
    for (const row of result.data) {
      if (!row?.attributes?.contentRating) return fail();
      if (!allowedRatings.includes(row.attributes.contentRating)) continue;
      const item = book(row, false);
      if (!item) return fail();
      if (!items.has(item.key)) items.set(item.key, item);
    }
    const next = state.offset + result.data.length;
    const nextCursor = result.data.length && next < result.total ? String(next) : null;
    return done({ items: [...items.values()], nextCursor });
  });
};

const details = (input, state) => {
  if (!isUuid(input.mangaKey)) return fail();
  if (state === null) return getApi('/manga/' + input.mangaKey + '?' + INCLUDES + '&includes[]=artist');
  return readResponse(input.response, result => {
    const row = result.data;
    if (row?.id !== input.mangaKey || !row.attributes?.contentRating) return fail();
    if (!ratings(input.preferences).includes(row.attributes.contentRating)) return fail('restricted');
    const item = book(row, true);
    return item ? done(item) : fail();
  });
};

const feed = (input, state) => getApi('/manga/' + input.mangaKey + '/feed?limit=' + CHAPTER_LIMIT +
  '&offset=' + state.offset + arrayQuery('translatedLanguage', languages(input.preferences)) +
  '&includes[]=scanlation_group&order[chapter]=desc&includeEmptyPages=0&includeExternalUrl=0' +
  arrayQuery('contentRating', ratings(input.preferences)), state);

// 每章 UUID 与 UTC 秒合为 20 字节，每页只跨宿主编码一次。毫秒精度的时间单独保留。
const packPage = hex => typeof __base64EncodeHex === 'function' ? __base64EncodeHex(hex) : hex;
const unpackPage = data => typeof __base64DecodeHex === 'function' ? __base64DecodeHex(data) : data;

const appendPage = (input, state, rows) => {
  const allowedLanguages = languages(input.preferences);
  const groups = new Map(state.groups.map((name, index) => [name, index]));
  let hex = '';
  for (const row of rows) {
    const chapter = row?.attributes;
    if (!isUuid(row?.id) || !chapter || !Array.isArray(row.relationships)) return false;
    const manga = row.relationships.find(relation => relation?.type === 'manga');
    if (manga && manga.id !== input.mangaKey) return false;
    if (chapter.externalUrl || chapter.isUnavailable || chapter.pages === 0) continue;
    if (!Number.isSafeInteger(chapter.pages) || chapter.pages < 0 ||
        !allowedLanguages.includes(chapter.translatedLanguage)) return false;
    const index = state.count++;
    const tag = chapter.translatedLanguage === 'zh' ? '【简】' : '【繁】';
    const group = (allowedLanguages.length === 2 ? tag : '') + names(row.relationships, 'scanlation_group', 117);
    if (!groups.has(group)) {
      groups.set(group, state.groups.length);
      state.groups.push(group);
    }
    const groupId = groups.get(group);
    const serial = clean(chapter.chapter, 32);
    const volume = clean(chapter.volume, 32);
    const title = clean(chapter.title, 256);
    if (title) state.titles[index] = title;
    // 同组同卷的连续倒序章号，只存首个位置和章号；番外、小数和断号各自开段。
    const last = state.runs[state.runs.length - 1];
    if (!last || last[1] !== groupId || last[2] !== volume || !last[3] ||
        !Number.isSafeInteger(Number(last[3])) || String(Number(last[3]) - (index - last[0])) !== serial) {
      state.runs.push([index, groupId, volume, serial]);
    }
    const date = Date.parse(chapter.publishAt);
    const seconds = Number.isFinite(date) && date > 0 ? date / 1000 : 0;
    const compact = Number.isInteger(seconds) && seconds <= 0xffffffff;
    if (!compact) state.dates[index] = date;
    hex += row.id.replace(/-/g, '') + (compact ? seconds : 0).toString(16).padStart(8, '0');
  }
  state.pages.push(packPage(hex));
  return true;
};

const finishChapters = (state, preferSimplified) => {
  if (!state.count) return fail();
  const entries = [];
  const traditional = [];
  const seen = new Set();
  let run = 0;
  let previousVolume;
  let previousSerial;
  for (const page of state.pages) {
    const hex = unpackPage(page);
    for (let offset = 0; offset < hex.length; offset += 40) {
      const index = seen.size;
      const id = hex.slice(offset, offset + 32);
      const key = id.slice(0, 8) + '-' + id.slice(8, 12) + '-' + id.slice(12, 16) + '-' +
        id.slice(16, 20) + '-' + id.slice(20);
      if (seen.has(key)) return fail();
      seen.add(key);
      if (state.runs[run + 1]?.[0] === index) run++;
      const [start, groupId, volume, first] = state.runs[run];
      const serial = index === start ? first : String(Number(first) - (index - start));
      const prefix = [volume && '第' + volume + '卷', serial && '第' + serial + '话'];
      const title = [...prefix, state.titles[index]].filter(Boolean).join(' ') || '单篇';
      const entry = { key, title };
      if (serial && Number.isFinite(Number(serial))) entry.number = Number(serial);
      const date = state.dates[index] || parseInt(hex.slice(offset + 32, offset + 40), 16) * 1000;
      if (date) entry.uploadDate = date;
      if (state.groups[groupId]) entry.scanlator = state.groups[groupId];
      // 仅同卷同号时简体优先。无编号番外无法确认是否同话，保留接口顺序。
      if (!serial || volume !== previousVolume || serial !== previousSerial) {
        entries.push(...traditional);
        traditional.length = 0;
        previousVolume = volume;
        previousSerial = serial;
      }
      if (preferSimplified && entry.scanlator.startsWith('【繁】')) traditional.push(entry);
      else entries.push(entry);
    }
  }
  return done(entries.concat(traditional));
};

const chapters = (input, state) => {
  if (!isUuid(input.mangaKey)) return fail();
  if (state === null) return feed(input, { offset: 0, count: 0, groups: [], pages: [], runs: [], titles: {}, dates: {} });
  return readResponse(input.response, result => {
    if (!validPage(result, state.offset, CHAPTER_LIMIT) || !result.data.length ||
        (state.offset && state.total !== result.total)) return fail();
    state.total = result.total;
    if (!appendPage(input, state, result.data)) return fail();
    state.offset += result.data.length;
    if (state.offset === state.total) return finishChapters(state, languages(input.preferences).length === 2);
    if (state.pages.length >= MAX_CHAPTER_PAGES || state.total > MAX_CHAPTER_PAGES * CHAPTER_LIMIT) return fail('budgetExceeded');
    const json = JSON.stringify(state);
    if (json.length > MAX_CONT_BYTES || (json.length * 3 > MAX_CONT_BYTES &&
        __hexEncode(json).length > MAX_CONT_BYTES * 2)) return fail('budgetExceeded');
    return feed(input, state);
  });
};

const pages = (input, state) => {
  if (!isUuid(input.mangaKey) || !isUuid(input.chapterKey)) return fail();
  if (state === null) return getApi('/at-home/server/' + input.chapterKey + '?forcePort443=true');
  return readResponse(input.response, result => {
    const { baseUrl, chapter } = result;
    if (typeof baseUrl !== 'string' || baseUrl.length > 270 || !IMAGE_BASE.test(baseUrl)) return fail('restricted');
    if (typeof chapter?.hash !== 'string' || !/^[a-f0-9]{32}$/i.test(chapter.hash)) return fail();
    const saver = input.preferences?.dataSaver === 'true';
    const filenames = saver ? chapter.dataSaver : chapter.data;
    if (!Array.isArray(filenames) || !filenames.length || filenames.length >= 10000) return fail();
    const base = baseUrl.replace(/\/$/, '') + (saver ? '/data-saver/' : '/data/') + chapter.hash + '/';
    const urls = new Set();
    for (const filename of filenames) {
      if (typeof filename !== 'string' || !IMAGE_NAME.test(filename)) return fail();
      urls.add(base + filename);
    }
    return done([...urls]);
  });
};

const resolveLink = input => {
  const url = input.url;
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/mangadex\.org(?::443)?\/title\/([^/?#]+)(?:\/[a-z0-9_-]{1,512})?\/?(?:[?#].*)?$/i.exec(url);
  return done(match && isUuid(match[1]) ? { mangaKey: match[1].toLowerCase() } : null);
};

defineMangaSource({
  popular: browse('followedCount'),
  latest: browse('latestUploadedChapter'),
  search: browse('relevance'),
  filters,
  details,
  chapters,
  pages,
  resolveLink,
});
