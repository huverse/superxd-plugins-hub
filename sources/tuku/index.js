// 站点按设备返回不同的页面，目录、封面与阅读图片都沿用桌面版请求头。
const SITE = 'https://www.tuku.cc';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
  Referer: SITE + '/',
};
const FILTERS = [
  {
    id: 'browse', label: '榜单与分类', type: 'select',
    optionLabels: {
      rank: '人气榜', rank1: '完结榜', rank2: '少年榜', rank3: '少女榜',
      rank4: '热血榜', rank5: '恋爱榜', rank6: '日韩榜', comics: '全部漫画',
    },
    hint: '在热门中浏览榜单或全部漫画。设置分类条件后自动切换到分类列表，关键词搜索独立生效。',
  },
  {
    id: 'region', label: '地区', type: 'select',
    optionLabels: { all: '全部地区', region1: '港台', region2: '日本', region3: '韩国', region4: '大陆', region5: '欧美' },
    hint: '按地区浏览分类，可与题材、进度和排序组合。',
  },
  {
    id: 'genre', label: '题材', type: 'select',
    optionLabels: {
      all: '全部题材', tag1: '热血', tag2: '恋爱', tag4: '百合', tag5: '彩虹', tag6: '冒险',
      tag9: '后宫', tag10: '治愈', tag16: '悬疑', tag18: '搞笑', tag19: '奇幻', tag24: '历史',
      tag31: '古风', tag33: '都市',
    },
    hint: '选择题材后按站点分类浏览。',
  },
  {
    id: 'status', label: '连载进度', type: 'select',
    optionLabels: { all: '全部进度', status1: '连载中', status2: '已完结' },
    hint: '仅筛选分类列表中的连载进度。',
  },
  {
    id: 'sort', label: '分类排序', type: 'sort',
    optionLabels: { popular: '人气热门', order2: '最近更新', order18: '新品上架' },
    hint: '选择更新或上架时间时自动进入分类列表。',
  },
].map(field => ({ ...field, options: Object.keys(field.optionLabels) }));

const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });
const get = (path, continuation = {}) => ({
  type: 'NeedHttp',
  plan: { method: 'GET', uri: SITE + path, headers: HEADERS },
  continuation,
});

const fromHtml = (start, parse) => (input, state) => {
  if (state === null) return start(input);
  const { status, body } = input.response;
  if (status === 429) return fail('rateLimited');
  if (status === 401 || status === 403) return fail('unauthorized');
  if (status === 404 || status === 410) return fail('restricted');
  if (status !== 200) return fail('network');
  return typeof body === 'string' ? parse(body, state) : fail();
};

const validId = key => typeof key === 'string' && /^[1-9]\d{0,17}$/.test(key);
const resolveLink = ({ url }) => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/www\.tuku\.cc(?::443)?\/manga-([1-9]\d{0,17})\/?(?:[?#].*)?$/.exec(url);
  return done(match ? { mangaKey: match[1] } : null);
};

const entities = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', nbsp: ' ' };
const decode = text => text.replace(/&(amp|apos|quot|lt|gt|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});/g, (_, name) => {
  if (name[0] !== '#') return entities[name];
  const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
});
const clean = (text, limit = 512) => text.slice(0, limit * 4)
  .replace(/<[^<>]*>|[<>]/g, ' ')
  .replace(/(?:https?:\/\/|:\/\/|https?%3a)\S*|(?:api[_-]?key|token|password)\s*[=:]\s*\S+|\b(?:Basic|Bearer)\s+\S+/gi, ' ')
  .replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, limit);

// 图床会在多个子域间切换。保留原始查询参数，仅将站内地址统一为 HTTPS。
const image = raw => {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || /[\\#\x00-\x1f\x7f]/.test(raw)) return null;
  const url = raw.startsWith('//') ? 'https:' + raw
    : raw.startsWith('/') ? SITE + raw : raw.replace(/^http:/, 'https:');
  const match = /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+tuku\.cc)(\/[^?]+)(?:\?.*)?$/i.exec(url);
  if (!match || match[1].length > 253 || /%(?:[01][\da-f]|25|2e|2f|3b|5c|7f)|\/\.\.?(?:[;/]|$)/i.test(match[2])) return null;
  return { url: url.replace(/ /g, '%20'), headers: HEADERS };
};

const browsePath = filters => {
  const values = FILTERS.map(field => filters?.[field.id] ?? field.options[0]);
  if (values.some((value, index) => !FILTERS[index].options.includes(value))) return null;
  const [browse, ...conditions] = values;
  const parts = conditions.filter(value => value !== 'all' && value !== 'popular');
  if (parts.length || browse === 'comics') return ['/comics', ...parts].join('-');
  return browse === 'rank' ? '/rank/' : '/rank/?t=' + browse.slice(4);
};

const empty = () => done({ items: [], nextCursor: null });
const openList = method => input => {
  if (method === 'latest') {
    const anchor = /^update-([1-9]\d{0,17})$/.exec(input.cursor || '');
    return get('/update/', { latest: true, anchor: anchor?.[1] });
  }
  const query = method === 'search' ? input.query?.trim() : '';
  if (method === 'search' && !query) return empty();
  const path = query ? '/search?title=' + __urlEncode(query) : browsePath(input.filters);
  if (!path) return fail();
  if (path.startsWith('/rank/')) return get(path);
  const scope = __sha256(path).slice(0, 12);
  const cursor = /^([1-9]\d{0,5})-([a-f0-9]{12})$/.exec(input.cursor || '');
  const page = cursor && cursor[2] === scope ? Number(cursor[1]) : 1;
  const suffix = query ? '&page=' + page : (page > 1 ? '-p' + page : '') + '/';
  return get(path + suffix, { page, scope });
};

// 更新页有上千张卡片。按作品键续读，避免新作品插到页首后重复上一批。
const readList = (html, state) => {
  const cards = /<a\b[^<>]*\sclass=["'][^"'<>]*\b(?:top-card-img|swiper-card-item-img)\b[^<>]*>/g;
  const items = [];
  const seen = new Set();
  let waiting = !!state.anchor;
  let nextCursor = null;
  for (const match of html.matchAll(cards)) {
    const tag = match[0];
    const key = /\shref=["']\/manga-([1-9]\d{0,17})\/["']/.exec(tag)?.[1];
    if (!key || seen.has(key)) continue;
    const heading = /\stitle=(?:"([^"]*)"|'([^']*)')/.exec(tag);
    if (!heading) continue;
    const title = clean(decode(heading[1] ?? heading[2]));
    if (!title) continue;
    seen.add(key);
    if (waiting && key !== state.anchor) continue;
    waiting = false;
    if (state.latest && items.length === 300) {
      nextCursor = 'update-' + key;
      break;
    }
    if (items.length === 500) return fail();
    const start = match.index + tag.length;
    const fragment = html.slice(start, start + 1024).split('</a>', 1)[0];
    const picture = /<img\s[^<>]*>/.exec(fragment)?.[0] || '';
    const source = /\sdata-original=["']([^"']+)["']/.exec(picture) || /\ssrc=["']([^"']+)["']/.exec(picture);
    const cover = source && image(decode(source[1]));
    items.push(cover ? { key, title, cover } : { key, title });
  }
  if (!items.length) return (waiting && seen.size) || (state.page && html.includes('当前没有数据')) ? empty() : fail();
  if (state.page) {
    for (const match of html.matchAll(/<(?:li|div)\s[^<>]*\bpage-item\b[^<>]*>\s*<a\b[^<>]*\sdata-index=["'](\d+)["']/g)) {
      if (Number(match[1]) === state.page + 1) nextCursor = (state.page + 1) + '-' + state.scope;
    }
  }
  return done({ items, nextCursor });
};

const openBook = ({ mangaKey }) => validId(mangaKey) ? get('/manga-' + mangaKey + '/', { key: mangaKey }) : fail();

const readDetails = (html, { key }) => {
  const start = html.search(/<(?:a|div)\b[^<>]*\sclass=["'][^"'<>]*\bmanga-(?:cover|info-wrap)\b/);
  if (start < 0) return fail();
  const root = __domParse(html.slice(start, start + 32768).split('manga-chapter-wrap', 1)[0]);
  const info = __domSelectOne(root, '.manga-info-wrap');
  const link = __domSelectOne(root, 'a.manga-cover[href]');
  if (info === null || (link !== null && __domAttr(link, 'href') !== '/manga-' + key + '/')) return fail();
  const text = (selector, limit) => {
    const node = __domSelectOne(info, selector);
    return node === null ? '' : clean(__domText(node), limit);
  };
  const links = selector => [...new Set(__domSelect(info, selector).map(node => clean(__domText(node))).filter(Boolean))];
  const title = text('h1');
  if (!title) return fail();
  const book = { key, title };
  const picture = __domSelectOne(root, '.manga-cover img');
  const cover = picture !== null && image(__domAttr(picture, 'src'));
  const author = links('p a[href^="/search"]').join(', ').slice(0, 512);
  const tags = links('h2 a').slice(0, 64);
  const description = text('p.multi-ellipsis', 4096);
  if (cover) book.cover = cover;
  if (author) book.author = author;
  if (tags.length) book.tags = tags;
  if (description) book.description = description;
  for (const node of __domSelect(info, 'p')) {
    const status = __domText(node).replace(/\s/g, '');
    if (/^状态[：:]已?完结$/.test(status)) book.status = 'completed';
    if (/^状态[：:]连载中?$/.test(status)) book.status = 'ongoing';
  }
  return done(book);
};

// 只在前后独立卷号同时佐证时补合卷分隔符，保留卷名后缀。
const volumeTitle = (previous, title, next) => {
  const single = /^第(\d{1,7})卷/;
  const before = Number(single.exec(previous)?.[1]);
  if (Number(single.exec(next)?.[1]) !== before + 3) return title;
  const first = String(before + 1);
  const last = before + 2;
  const joined = '第' + first + last + '卷';
  return title.startsWith(joined) ? '第' + first + '-' + last + '卷' + title.slice(joined.length) : title;
};

const readChapters = html => {
  const chapters = [];
  const seen = new Set();
  // 长篇目录超过千章，单次扫描所有章节分区，跳过分区外的推荐。
  let depth = 0;
  const rows = /<\/?div\b[^<>]*>|<a\s[^<>]*\bmanga-chapter-item\b[^<>]*>/g;
  for (const match of html.matchAll(rows)) {
    const tag = match[0];
    if (!depth) {
      if (tag.startsWith('<div') && tag.includes('manga-chapter-wrap')) depth = 1;
      continue;
    }
    if (!tag.startsWith('<a')) {
      depth += tag.startsWith('</') ? -1 : 1;
      continue;
    }
    const key = /\shref=["']\/chapter([1-9]\d{0,17})\/["']/.exec(tag)?.[1];
    if (!key || seen.has(key)) continue;
    const start = match.index + tag.length;
    const row = html.slice(start, start + 4096).split('</a>', 1)[0];
    const heading = /<p\s[^<>]*\btitle-text\b[^<>]*>\s*<span\b[^<>]*>([\s\S]*?)<\/span>/.exec(row);
    if (!heading) return fail();
    const title = clean(decode(heading[1]));
    if (!title || chapters.length >= 10000) return fail();
    seen.add(key);
    chapters.push({ key, title });
  }
  if (depth || !chapters.length) return fail();
  for (let index = 1; index < chapters.length - 1; index++) {
    const chapter = chapters[index];
    if (/^第\d{2,14}卷/.test(chapter.title)) {
      chapter.title = volumeTitle(chapters[index - 1].title, chapter.title, chapters[index + 1].title);
    }
  }
  return done(chapters.reverse());
};

const openChapter = ({ mangaKey, chapterKey }) => validId(mangaKey) && validId(chapterKey)
  ? get('/chapter' + chapterKey + '/', { key: mangaKey }) : fail();

const readPages = (html, { key }) => {
  const view = html.indexOf('read-view');
  const start = html.indexOf('swiper-item', view);
  const end = html.indexOf('read-footer', start);
  if (view < 0 || start < 0) return fail();
  const owner = /\shref=["']\/manga-(\d+)\/["']/.exec(html.slice(view, view + 4096));
  if (owner && owner[1] !== key) return fail();
  const root = __domParse(html.slice(html.lastIndexOf('<', start), end < 0 ? html.length : end));
  const pages = new Map();
  for (const node of __domSelect(root, '.swiper-item img.no-drag')) {
    const page = image(__domAttr(node, 'data-original'));
    if (!page) return fail();
    pages.set(page.url, page);
  }
  return pages.size ? done([...pages.values()]) : fail();
};

defineMangaSource({
  popular: fromHtml(openList('popular'), readList),
  latest: fromHtml(openList('latest'), readList),
  search: fromHtml(openList('search'), readList),
  filters: () => done(FILTERS),
  details: fromHtml(openBook, readDetails),
  chapters: fromHtml(openBook, readChapters),
  pages: fromHtml(openChapter, readPages),
  resolveLink,
  // 独立取图时只有地址，仍须附带与阅读页相同的请求头。
  resolveImage: ({ uri }) => {
    const page = image(uri);
    return page ? done(page) : fail();
  },
});
