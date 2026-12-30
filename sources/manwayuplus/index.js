// 公开协议参考 LittleSurvival/copymanga-copy20 的 src/zh/manwayuplus。
const MAIN = 'https://www.manwacx.cc';
const API_HOSTS = ['www.manwacx.cc', 'manwaan.cc', 'manwaye.cc', 'manware.cc', 'manwaqi.cc', 'manwana.cc'];
const LINK_HOSTS = [...API_HOSTS, 'manwari.cc', 'manwauu.cc'];
const IMAGE_HOSTS = ['tu.mwzu.cc', 'fm.mwtt.cc', 'tu.mhttu.cc', 'svip.mwtt.cc', 'mg.mwre.cc'];
const FILTERS = [
  {
    id: 'level', label: '等级', type: 'select', options: ['0', '1', '2'],
    optionLabels: { 0: '全部等级', 1: '普通', 2: 'VIP 无码' },
    hint: '仅筛选分类列表中的作品等级，不改变阅读权限。',
  },
  {
    id: 'typeId', label: '类型', type: 'select', options: ['0', '1', '2', '3', '5', '4'],
    optionLabels: { 0: '全部类型', 1: '一般向', 2: 'BL 向', 3: 'TL 向', 5: 'GL 向', 4: '禁漫' },
    hint: '在热门和最新中选择作品类型。',
  },
  {
    id: 'theme', label: '题材', type: 'select',
    optionLabels: {
      all: '全部题材', hotblooded: '热血', xuanhuan: '玄幻', romance: '恋爱', adventure: '冒险',
      historical: '古风', urban: '都市', transmigration: '穿越', fantasy: '奇幻', comedy: '搞笑',
      shounen: '少男', action: '战斗', rebirth: '重生', counterattack: '逆袭', hilarious: '爆笑',
      youth: '少年', harem: '后宫', system: '系统', bl: '男生恋爱', manhwa: '韩漫',
      fullversion: '完整版', '19plus': '19 岁以上', taiwanver: '台版',
    },
    hint: '在热门和最新中选择一种题材，关键词搜索不受影响。',
  },
  {
    id: 'areaId', label: '地区', type: 'select', options: ['0', '2', '3', '4', '5', '6', '1'],
    optionLabels: { 0: '全部地区', 2: '韩漫', 3: '日漫', 4: '国漫', 5: '台漫', 6: '其他', 1: '未分类' },
    hint: '按站点的地区分类筛选热门和最新。',
  },
  {
    id: 'status', label: '连载状态', type: 'select', options: ['-1', '0', '1'],
    optionLabels: { '-1': '全部状态', 0: '连载中', 1: '已完结' },
    hint: '在热门和最新中筛选连载或完结作品。',
  },
  {
    id: 'sort', label: '排序', type: 'sort', options: ['default', '0', '1', '3'],
    optionLabels: { default: '跟随当前列表', 0: '最近更新', 1: '最新上架', 3: '人气最高' },
    hint: '热门默认按人气，最新默认按更新时间。关键词搜索沿用站点顺序。',
  },
].map(field => ({ ...field, options: field.options ?? Object.keys(field.optionLabels) }));

const done = value => ({ type: 'Done', value });
const fail = (code = 'corrupt') => ({ type: 'Fail', code });
const validId = key => typeof key === 'string' && /^[1-9]\d{0,9}$/.test(key) && Number(key) <= 2147483647;
const apiOrigin = input => API_HOSTS.includes(input.preferences?.apiHost)
  ? 'https://' + input.preferences.apiHost : MAIN;
const get = (uri, continuation) => ({ type: 'NeedHttp', plan: { method: 'GET', uri }, continuation });

const responseError = (input, code, message) => {
  if (code === 429) return fail('rateLimited');
  if (code === 401 || /(?:[请請]先|需要)登[录錄入]|人[机機][验驗][证證]|captcha/i.test(message)) {
    return input.interaction ? fail('unauthorized') : { type: 'NeedInteraction', handle: 'manwa_verify' };
  }
  if ([403, 404, 410].includes(code)) return fail('restricted');
  return fail(code >= 500 ? 'network' : 'corrupt');
};

const readApi = (input, consume) => {
  const { status, body } = input.response;
  if (status !== 200) return responseError(input, status, '');
  let result;
  try {
    result = JSON.parse(body);
  } catch {
    return responseError(input, 0, body.slice(0, 2048));
  }
  if (!Number.isInteger(result?.code)) return fail();
  if (result.code !== 200) return responseError(input, result.code, result.msg);
  const data = result.data;
  return data && typeof data === 'object' && !Array.isArray(data) ? consume(data) : fail();
};

const clean = (raw, variant, limit = 512) => {
  if (typeof raw !== 'string') return '';
  const text = raw.slice(0, limit * 4).replace(/<[^<>]*>/g, ' ')
    .replace(/(?:[a-z][a-z0-9+.-]{0,31})?:\/\/\S*|https?%3a\S*|(?:api[_-]?key|token|password)\s*[=:]\s*\S*|\b(?:Basic|Bearer)\s+\S+/gi, ' ')
    .replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
  return translate(text.slice(0, limit), variant);
};

const resolveLink = ({ url }) => {
  if (typeof url !== 'string' || url.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(url)) return done(null);
  const match = /^https:\/\/([a-zA-Z0-9.-]+)(?::443)?\/comic\/(\d+)\/?(?:[?#].*)?$/.exec(url);
  return done(match && LINK_HOSTS.includes(match[1].toLowerCase()) && validId(match[2])
    ? { mangaKey: match[2] } : null);
};

const imageHost = input => IMAGE_HOSTS.includes(input.preferences?.imageHost)
  ? input.preferences.imageHost : IMAGE_HOSTS[0];
const imageBase = host => 'https://' + host + '/en_images/';

const utf8Bytes = text => {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code <= 0xdbff ? (i++, 4) : 3;
  }
  return bytes;
};

// 只提取并校验 /en_images/ 封面相对路径，固定落回白名单 HTTPS 图床。
const coverPath = raw => {
  if (typeof raw !== 'string' || raw.length > 512 || /[\s\\\x00-\x1f\x7f]/.test(raw)) return null;
  return /^(?:https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?)?\/en_images\/(\d{4,8}\/cover\/[\w-]{1,128}\.(?:jpe?g|webp|png|gif))$/i
    .exec(raw)?.[1] ?? null;
};

const readConfigKey = input => {
  const { status, body, uri } = input.response;
  if (status !== 200) return { error: responseError(input, status, '') };
  if (uri !== MAIN + '/static/assets/js/base.js') return { error: fail('restricted') };
  const key = /\bAES_KEY\s*:\s*(['"])([^'"\\\x00-\x1f\x7f]{1,256})\1/.exec(body)?.[2];
  return key ? { key } : { error: responseError(input, 0, body.slice(0, 2048)) };
};

const attachCover = (input, item, path, key) => {
  if (!path || !key?.trim()) return item;
  const host = imageHost(input);
  const backup = host === IMAGE_HOSTS[1] ? IMAGE_HOSTS[0] : IMAGE_HOSTS[1];
  // 备用图床提供同一份密文，旧端继续读取所选图床和原解密声明。
  const cover = {
    url: imageBase(host) + path,
    alternates: [imageBase(backup) + path],
    decrypt: { algorithm: 'aes-cbc', key, ivPrefixBytes: 16 },
  };
  return { ...item, cover };
};

const book = (row, variant, sourceKind) => {
  if (!row || (row.id != null && !Number.isInteger(row.id))) return null;
  const pathKey = typeof row.url === 'string' && /^\/comic\/(\d+)\/?$/.exec(row.url)?.[1];
  const key = row.id == null ? pathKey : String(row.id);
  if (!validId(key) || (row.url != null && pathKey !== key)) return null;
  const title = clean(row.title, variant);
  if (!title) return null;
  const item = { key, title };
  const author = clean(row.author, variant);
  const description = clean(row.intro ?? row.description, variant, 4096);
  const tags = clean(row.tags, variant, 4096).split(/[,，]/).map(tag => tag.trim()).filter(Boolean);
  if (author) item.author = author;
  if (description) item.description = description;
  if (tags.length) item.tags = [...new Set(tags)].slice(0, 64);
  if (sourceKind === 'details') {
    // 同书列表连载时详情返回 1。其余详情值语义未确认，显式清除旧的完结误标。
    item.status = row.status === 1 ? 'ongoing' : 'unknown';
  } else if (row.status === 0 || row.status === 1) {
    item.status = row.status === 0 ? 'ongoing' : 'completed';
  }
  return { item, cover: coverPath(row.cover) ?? coverPath(row.pic) };
};

const categoryPlan = (page, values) => ({
  // 旧域名连续 301，宿主会把 POST 改成 GET 并丢失分类条件。
  method: 'POST',
  uri: MAIN + '/api/cate' + (values.theme === 'all' ? '' : '/' + values.theme),
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    page: { page, pageSize: 36 }, category: 'comic', sort: Number(values.sort),
    comic: {
      status: Number(values.status), day: 0, tag: '', level: Number(values.level),
      areaId: Number(values.areaId), typeId: Number(values.typeId),
    },
    video: { year: 0, typeId: 0, typeId1: 0, area: '', lang: '', status: -1, day: 0, level: 0 },
    novel: { status: -1, day: 0, sortId: 0, level: 0 },
  }),
});

const list = mode => (input, state) => {
  if (state === null) {
    const searching = mode === 'search';
    const query = searching ? (input.query ?? '').trim() : '';
    if (searching && !query) return done({ items: [], nextCursor: null });
    const values = {};
    if (!searching) {
      for (const field of FILTERS) {
        const value = input.filters?.[field.id];
        values[field.id] = field.options.includes(value) ? value : field.options[0];
      }
      if (values.sort === 'default') values.sort = mode === 'popular' ? '3' : '0';
    }
    const scope = __sha256(JSON.stringify([mode, query, values])).slice(0, 12);
    let page = 1;
    if (input.cursor) {
      const match = /^([1-9]\d{0,8})\.([a-f0-9]{12})$/.exec(input.cursor);
      if (!match || match[2] !== scope || Number(match[1]) < 2) return fail();
      page = Number(match[1]);
    }
    const continuation = { page, scope };
    if (searching) {
      return get(apiOrigin(input) + '/api/search?type=mh&page=' + page +
        '&pageSize=20&keyword=' + __urlEncode(query), continuation);
    }
    return { type: 'NeedHttp', plan: categoryPlan(page, values), continuation };
  }
  if (state.step === 'config') {
    const config = readConfigKey(input);
    if (config.key) {
      return done({
        items: state.items.map((item, i) => attachCover(input, item, state.covers[i], config.key)),
        nextCursor: state.nextCursor,
      });
    }
    if (config.error.type === 'NeedInteraction' || config.error.code === 'restricted') return config.error;
    return done({ items: state.items, nextCursor: state.nextCursor });
  }
  return readApi(input, data => {
    const size = mode === 'search' ? 20 : 36;
    if (!Array.isArray(data.list) || data.list.length > size ||
        !Number.isSafeInteger(data.total) || data.total < data.list.length) return fail();
    const unique = new Map();
    for (const row of data.list) {
      const entry = book(row, input.preferences?.chineseVariant, 'list');
      if (!entry) return fail();
      if (!unique.has(entry.item.key)) unique.set(entry.item.key, entry);
    }
    const entries = [...unique.values()];
    const items = entries.map(entry => entry.item);
    const covers = entries.map(entry => entry.cover);
    const nextCursor = unique.size && state.page * size < data.total ? (state.page + 1) + '.' + state.scope : null;
    if (!covers.some(Boolean)) return done({ items, nextCursor });
    const override = input.preferences?.aesKey;
    if (override?.trim()) {
      return done({ items: items.map((item, i) => attachCover(input, item, covers[i], override)), nextCursor });
    }
    const next = { step: 'config', items, covers, nextCursor };
    if (utf8Bytes(JSON.stringify(next)) > 58 * 1024) return done({ items, nextCursor });
    return get(MAIN + '/static/assets/js/base.js', next);
  });
};

// 详情响应不含章节。两种 GET 各只取一次，路径及编码保持固定，缓存由宿主管理。
const readComic = (input, state, suffix, consume) => {
  if (!validId(input.mangaKey)) return fail();
  return state === null
    ? get(apiOrigin(input) + '/api/comic/' + input.mangaKey + '/' + suffix, { step: 'comic' })
    : readApi(input, consume);
};

const details = (input, state) => {
  if (state?.step === 'config') {
    const config = readConfigKey(input);
    if (config.key) return done(attachCover(input, state.item, state.cover, config.key));
    if (config.error.type === 'NeedInteraction' || config.error.code === 'restricted') return config.error;
    return done(state.item);
  }
  return readComic(input, state, '', data => {
    const entry = book(data, input.preferences?.chineseVariant, 'details');
    if (entry?.item.key !== input.mangaKey) return fail();
    if (!entry.cover) return done(entry.item);
    const override = input.preferences?.aesKey;
    if (override?.trim()) return done(attachCover(input, entry.item, entry.cover, override));
    const next = { step: 'config', item: entry.item, cover: entry.cover };
    if (utf8Bytes(JSON.stringify(next)) > 58 * 1024) return done(entry.item);
    return get(MAIN + '/static/assets/js/base.js', next);
  });
};

const CHAPTER_UNITS = { 十: 10, 百: 100, 千: 1000 };
const chapterNumber = text => {
  if (/^\d/.test(text)) return Number(text);
  let total = 0;
  let digit = 0;
  for (const character of text) {
    const unit = CHAPTER_UNITS[character];
    if (unit) {
      total += (digit || 1) * unit;
      digit = 0;
    } else {
      digit = digit * 10 + '零一二三四五六七八九'.indexOf(character);
    }
  }
  return total + digit;
};

const CHAPTER_PREFIX = /^第?(\d{1,8}(?:\.\d{1,6})?|[零一二三四五六七八九十百千]{1,8})([话話章回卷])/;
const numberedChapter = (title, match) => ({
  title,
  number: chapterNumber(match[1]),
  scanlator: match[2] === '卷' ? '单行本' : '连载',
  padded: /^0\d/.test(match[1]),
});

const chapterInfo = (raw, variant) => {
  // 常规话号整串命中时只需简繁转换，长篇不必逐条清洗 HTML 和链接。
  const plain = typeof raw === 'string' && CHAPTER_PREFIX.exec(raw);
  if (plain && plain[0].length === raw.length) return numberedChapter(translate(raw, variant), plain);
  const title = clean(raw, variant);
  const normalized = title.normalize('NFKC').replace(/\s+/g, '');
  if (/[试試][看读讀阅閱]|[预預][告览覽]/.test(normalized)) {
    return { title, number: -1, scanlator: '试看' };
  }
  if (/番外|特典|[贺賀][图圖]|外[传傳]|附[录錄]/.test(normalized)) {
    return { title, number: -1, scanlator: '番外或特典' };
  }
  const match = CHAPTER_PREFIX.exec(normalized);
  return match ? numberedChapter(title, match) : { title, number: -1, scanlator: '其他' };
};

const chapters = (input, state) => readComic(input, state, 'chapters', data => {
  if (!Array.isArray(data.list) || !data.list.length || data.list.length > 10000) return fail();
  const unique = new Map();
  const groups = new Map();
  for (const row of data.list) {
    if (!Number.isInteger(row?.id) || !validId(String(row.id)) || row.comicId !== Number(input.mangaKey) ||
        !Number.isFinite(row.sortId) || !Number.isInteger(row.editTime)) return fail();
    const { title, number, scanlator, padded } = chapterInfo(row.title, input.preferences?.chineseVariant);
    const uploadDate = row.editTime * 1000;
    if (!title || !Number.isSafeInteger(uploadDate) || uploadDate < 0 || uploadDate > 8640000000000000) return fail();
    const key = input.mangaKey + ':' + row.id;
    if (unique.has(key)) continue;
    const chapter = { key, title, number, scanlator, uploadDate };
    const entry = { chapter, padded, id: row.id, sortId: row.sortId, position: unique.size };
    unique.set(key, entry);
    if (number < 0) continue;
    const group = scanlator + ':' + number;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(entry);
  }
  // 同号异 ID 保留独立阅读记录。补零标题归入同一版本，分组不受返回顺序影响。
  for (const versions of groups.values()) {
    if (versions.length < 2) continue;
    versions.sort((left, right) => left.padded - right.padded || left.id - right.id);
    for (let index = 1; index < versions.length; index++) {
      versions[index].chapter.scanlator += '（版本 ' + (index + 1) + '）';
    }
  }
  const ordered = [...unique.values()].sort((left, right) => right.sortId - left.sortId || left.position - right.position);
  return done(ordered.map(entry => entry.chapter));
});

// 只保留白名单图床上的正文路径。站点较新的章节用 0 目录和散列文件名。
const imagePath = (raw, mangaKey, chapterId) => {
  if (typeof raw !== 'string' || raw.length > 512 || /[\s\\\x00-\x1f\x7f]/.test(raw)) return null;
  const match = /^https:\/\/([a-z0-9.-]+)\/en_images\/(\d{5,6}\/(\d+)\/(\d+)\/[\w-]{1,128}\.(?:jpe?g|webp|png|gif))$/i.exec(raw);
  if (!match || !IMAGE_HOSTS.includes(match[1].toLowerCase()) || match[3] !== mangaKey) return null;
  return match[4] === chapterId || match[4] === '0' ? match[2] : null;
};

const finishPages = (input, paths, key) => {
  if (!key || !key.trim()) return fail();
  const base = imageBase(imageHost(input));
  const decrypt = { algorithm: 'aes-cbc', key, ivPrefixBytes: 16 };
  return done(paths.map(path => ({ url: base + path, decrypt })));
};

const requestImages = (origin, id, state) =>
  get(origin + '/api/comic/image/' + id + '?page=' + state.page + '&page_size=9999', state);

const pages = (input, state) => {
  const { mangaKey, chapterKey } = input;
  const pair = typeof chapterKey === 'string' && /^(\d+):(\d+)$/.exec(chapterKey);
  if (!validId(mangaKey) || !pair || pair[1] !== mangaKey || !validId(pair[2])) return fail();
  const id = pair[2];
  if (state === null) return requestImages(apiOrigin(input), id, { page: 1, paths: [] });

  // 最后一步仅读取公开配置中的字符串，不执行脚本，也不把密钥放进 continuation。
  if (state.step === 'config') {
    const config = readConfigKey(input);
    return config.key ? finishPages(input, state.paths, config.key) : config.error;
  }

  return readApi(input, data => {
    if (!Array.isArray(data.images) || !data.images.length) return fail();
    const pagination = data.pagination;
    if (pagination != null && (typeof pagination !== 'object' || Array.isArray(pagination))) return fail();
    const count = pagination == null ? 1 : pagination.total_pages;
    const total = pagination?.total;
    const size = pagination?.page_size;
    if (!Number.isInteger(count) || count < state.page ||
        (pagination?.current_page != null && pagination.current_page !== state.page) ||
        (total != null && (!Number.isInteger(total) || total < 1 || total > 9999)) ||
        (size != null && (!Number.isInteger(size) || size < data.images.length ||
          (total != null && Math.ceil(total / size) !== count))) ||
        (state.page > 1 && (count !== state.count || total !== state.total))) return fail();

    // 实站即使请求 9999 张也可能每页只给 100 张。首个 GET 跳转后，续页直连主站。
    const override = input.preferences?.aesKey;
    const maxRequests = override?.trim() ? 8 : 7;
    const redirected = apiOrigin(input) !== MAIN && input.response.uri.startsWith(MAIN + '/');
    const limit = state.limit ?? (redirected ? maxRequests - 2 : maxRequests);
    if (count > limit || state.paths.length + data.images.length > 9999) return fail('budgetExceeded');
    const paths = new Set(state.paths);
    for (const image of data.images) {
      const path = imagePath(image?.url, mangaKey, id);
      if (!path) return fail('restricted');
      paths.add(path);
    }
    if (paths.size === state.paths.length) return fail();
    const ordered = [...paths];
    if (state.page === count) {
      if (total != null && paths.size !== total) return fail();
      if (override?.trim()) return finishPages(input, ordered, override);
    }
    // 路径、页码和状态字段均限制为 ASCII，序列化长度即 UTF-8 字节数。
    const next = state.page === count ? { step: 'config', paths: ordered }
      : { page: state.page + 1, count, total, limit, paths: ordered };
    if (JSON.stringify(next).length > 54 * 1024) return fail('budgetExceeded');
    if (next.step === 'config') return get(MAIN + '/static/assets/js/base.js', next);
    return requestImages(redirected ? MAIN : apiOrigin(input), id, next);
  });
};

defineMangaSource({
  popular: list('popular'),
  latest: list('latest'),
  search: list('search'),
  filters: () => done(FILTERS),
  details,
  chapters,
  pages,
  resolveLink,
});

// 同文堂 tongwen-dict 1.0.2（MIT，见 LICENSE）。同一位置的字成对，单向异体字独立存放。
const SIMP_PAIRS =
  '㑇㖞㘎㤘㧏㧐㧟㭎㳠䁖䅟䌷䎬䏝䓖䙌䞍䥺䥽䦂䦃䦅䦆䦶䦷䲟䲡䲢䲣䴓䴔䴕䴖䴗䴘䴙䶮万与专业丛东丝丢两严丧个丰临为丽举么义乌乐乔习乡书买乱争于亏云亘亚产亩亲亵亿仅仆从仑仓仪们价众优会伛伞' +
  '伟传伤伥伦伧伪伫体佣佥侠侣侥侦侧侨侩侪侬俣俦俨俩俪俭债倾偬偻偾偿傥傧储傩儿兑兖党兰关兴兹养兽冁内冈册写军农冯冲决况冻净凄凉减凑凛几凤凫凭凯击凿刍划刘则刚创删别刬刭刹刽刿剀剂剐剑' +
  '剥剧劝办务劢动励劲劳势勋勚匀匦匮区医华协单卖占卢卤卧卫却卺厂厅历厉压厌厍厕厘厢厣厦厨厩厮县参叆叇双发变叙叠叶号叹叽吁后吓吕吗吨听启吴呐呒呓呕呖呗员呙呛呜咏咙咛咝响哑哒哓哔哕哗哙' +
  '哜哝哟唛唠唡唢唤啧啬啭啮啰啸喷喽喾嗫嗳嘘嘤嘱噜嚣团园囱围囵国图圆圣圹场坏块坚坛坜坝坞坟坠垄垆垒垦垩垫垭垲垴埘埙埚堑堕墒墙壮声壳壶处备复够头夸夹夺奁奂奋奖奥妆妇妈妩妪妫姗娄娅娆娇' +
  '娈娱娲娴婳婴婵婶媪嫒嫔嫱嬷孙学孪宁宝实宠审宪宫宽宾寝对寻导寿将尔尘尝尧尴尸尽层屉届属屡屦屿岁岂岖岗岘岚岛岭岽岿峃峄峡峣峤峥峦崂崃崭嵘嵚嵛嵝巅巩巯币帅师帏帐帘帜带帧帮帱帻帼幂并广' +
  '庄庆庐庑库应庙庞废庼廪开异弃弑张弥弪弯弹强归当录彦彻径徕忆忏忧忾怀态怂怃怄怅怆怜总怼怿恋恒恳恶恸恹恺恻恼恽悦悫悬悭悯惊惧惨惩惫惬惭惮惯愠愤愦愿慑懑懒懔戆戋戏戗战戬户扑执扩扪扫扬' +
  '扰抚抛抟抠抡抢护报担拟拢拣拥拦拧拨择挂挚挛挜挝挞挟挠挡挢挣挤挥挦捞损捡换捣据掳掴掷掸掺掼揽揿搀搁搂搅携摄摅摆摇摈摊撄撑撵撷撸撺擀擞攒敌敛数斋斓斩断无旧时旷昙昵昼昽显晋晒晓晔晕晖' +
  '暂暧术机杀杂权杆杠条来杨杩杰极构枞枢枣枥枧枨枪枫枭柜柠柽栀栅标栈栉栊栋栌栎栏树栖样栾桠桡桢档桤桥桦桧桨桩梦检棂椁椟椠椤椭楼榄榇榈榉槚槛槟槠横樯樱橥橱橹橼檐檩欢欤欧歼殁殇残殒殓殚' +
  '殡殴毁毂毕毙毡毵氇气氢氩氲汇汉汤汹沟没沣沤沥沦沧沨沩沪泄泞泪泶泷泸泺泻泼泽泾洁洒洼浃浅浆浇浈浉浊测浍济浏浐浑浒浓浔浕涌涛涝涞涟涠涡涢涣涤润涧涨涩渊渌渍渎渐渑渔渗温湾湿溃溅溆溇滗' +
  '滚滞滟滠满滢滤滥滦滨滩滪潆潇潋潍潜潴澜濑濒灏灭灯灵灾灿炀炉炖炜炝点炼炽烁烂烃烛烟烦烧烨烩烫烬热焕焖焘爱爷牍牦牵牺犊状犷犸犹狈狝狞独狭狮狯狰狱狲猃猎猕猡猪猫猬献獭玑玛玮环现玱玺珏' +
  '珐珑珲琎琏琐琼瑶瑷璎瓒瓮瓯电画畅畲畴疖疗疟疠疡疬疮疯疱疴痈痉痒痖痨痪痫痹瘅瘗瘘瘪瘫瘾瘿癞癣癫皑皱皲盏盐监盖盗盘眍眦眬着睁睐睑瞒瞩矫矶矾矿砀码砖砗砚砜砺砻砾础硕硖硗硙硚确硷碍碛碜' +
  '礼祎祯祷祸禀禄禅离秃秆种积称秽税稣稳穑穷窃窍窎窑窜窝窥窦窭竖竞笃笋笔笕笺笼笾筑筚筛筝筹签简箓箦箧箨箩箪箫篑篓篮篱簖籁籴类籼粜粝粤粪粮糁糇糍紧絷纠纡红纣纤纥约级纨纩纪纫纬纭纮纯纰' +
  '纱纲纳纴纵纶纷纸纹纺纼纽纾线绀绁绂练组绅细织终绉绊绋绌绍绎经绐绑绒结绔绕绖绗绘给绚绛络绝绞统绠绡绢绣绥绦继绨绩绪绫续绮绯绰绱绲绳维绵绶绷绸绺绻综绽绾绿缀缁缂缃缄缅缆缇缈缉缊缋缌' +
  '缍缎缏缑缒缓缔缕编缗缘缙缚缛缜缝缞缟缠缡缢缣缤缥缦缧缨缩缪缫缬缭缮缯缰缱缲缳缴缵罂网罗罚罢罴羁羟羡翘翚耢耧耸耻聂聋职聍联聩聪肃肠肤肮肾肿胀胁胆胜胧胨胪胫胶脉脍脏脐脑脓脔脚脱脶脸' +
  '腊腌腘腭腻腼腽腾膑膻臜舆舣舰舱舻艰艳艺节芈芗芜芦苁苇苈苋苌苍苎苏苹茎茏茑茔茕茧荆荐荚荛荜荞荟荠荡荣荤荥荦荧荨荩荪荫荬荭荮药莅莱莲莳莴莶获莸莹莺莼萚萝萤营萦萧萨葱蒇蒉蒋蒌蓝蓟蓠蓣' +
  '蓥蓦蔷蔹蔺蔼蕲蕴薮藓蘖虏虑虚虫虬虮虱虽虾虿蚀蚁蚂蚕蚬蛊蛎蛏蛮蛰蛱蛲蛳蛴蜕蜗蜡蝇蝈蝉蝎蝼蝾螨蟏蟮衅衔补衬衮袄袅袜袭装裆裢裣裤裥褛褴见观觃规觅视觇览觉觊觋觌觎觏觐觑觞触觯誉誊计订讣' +
  '认讥讦讧讨让讪讫训议讯记讲讳讴讵讶讷许讹论讻讼讽设访诀证诂诃评诅识诇诈诉诊诋诌词诎诏译诒诓诔试诖诗诘诙诚诛诜话诞诟诠诡询诣诤该详诧诨诩诫诬语诮误诰诱诲诳说诵诶请诸诹诺读诼诽课诿' +
  '谀谁谂调谄谅谆谇谈谉谊谋谌谍谎谏谐谑谒谓谔谕谖谗谘谙谚谛谜谝谞谟谠谡谢谣谤谥谦谧谨谩谪谫谬谭谮谯谰谱谲谳谴谵谶豮贝贞负贡财责贤败账货质贩贪贫贬购贮贯贰贱贲贳贴贵贶贷贸费贺贻贼贽' +
  '贾贿赀赁赂赃资赅赆赇赈赉赊赋赌赍赎赏赐赒赓赔赕赖赗赘赙赚赛赜赝赞赠赡赢赣赵赶趋趱趸跃跄跞践跷跸跹跻踊踌踪踬踯蹑蹒蹰蹿躏躜躯车轧轨轩轫转轭轮软轰轱轲轳轴轵轶轷轸轹轺轻轼载轾轿辁辂' +
  '较辄辅辆辇辈辉辊辋辍辎辏辐辑输辔辕辖辗辘辙辚辞辩辫边辽达迁过迈运还这进远违连迟迩迳迹适选逊递逦逻遗遥邓邝邬邮邹邺邻郏郐郑郓郦郧郸酝酱酽酾酿释里鉴銮錾钆钇针钉钊钋钌钍钎钏钐钒钓钔' +
  '钕钖钗钘钙钚钛钜钝钞钟钠钡钢钣钤钥钦钧钨钩钪钫钬钭钮钯钰钱钲钳钴钵钶钷钸钹钺钻钼钽钾钿铀铁铂铃铄铅铆铈铉铊铋铌铍铎铏铐铑铒铓铕铖铗铘铙铛铜铝铞铟铠铡铢铣铤铥铧铨铩铪铫铬铭铮铯铰' +
  '铱铲铳铴铵银铷铸铹铺铼铽链铿销锁锂锃锄锅锆锇锈锉锊锋锌锍锎锏锐锑锒锓锔锕锖锗锘错锚锛锝锞锟锡锢锣锤锥锦锧锨锩锪锫锬锭键锯锰锱锲锴锵锶锷锸锹锻锼锾锿镀镁镂镃镄镅镆镇镉镊镋镌镍镎镏' +
  '镐镑镒镓镔镕镖镗镘镙镚镛镜镝镞镟镡镢镣镤镥镦镧镨镩镪镫镬镭镮镯镰镱镲镳镴镶长门闩闪闫闭问闯闰闱闲闳间闵闶闷闸闹闺闻闼闽闾闿阀阁阂阃阄阅阆阈阉阊阋阌阍阎阏阐阑阒阔阕阖阗阙阚队阳阴' +
  '阵阶际陆陇陈陉陕陧陨险随隐隶隽难雏雠雳雾霁霉霭靓静靥鞑鞯韦韧韨韩韪韫韬韵页顶顷顸项顺须顼顽顾顿颀颁颂颃预颅领颇颈颉颊颋颌颍颏颐频颓颔颖颗题颙颛颜额颞颟颠颡颢颤颥颦颧风飑飒飓飔飕' +
  '飗飘飙飚飞飨餍饥饦饧饨饩饪饫饬饭饮饯饰饱饲饳饴饵饶饷饸饹饺饻饼饽饿馁馃馄馅馆馇馈馉馊馋馍馎馏馐馑馒馓馔馕马驭驮驯驰驱驳驴驵驶驷驸驹驺驻驼驽驾驿骀骁骂骄骅骆骇骈骊骋验骎骏骐骑骒骓' +
  '骖骗骘骚骛骜骝骞骟骠骡骢骣骤骥骧髅髋髌鬓魇魉鱼鱽鱿鲁鲂鲅鲆鲇鲈鲊鲋鲍鲎鲏鲐鲑鲒鲔鲕鲖鲗鲙鲚鲛鲜鲝鲞鲟鲠鲡鲢鲣鲤鲥鲦鲧鲨鲩鲫鲭鲮鲰鲱鲲鲳鲴鲵鲷鲸鲺鲻鲼鲽鲿鳁鳃鳄鳅鳆鳇鳊鳋鳌鳍鳎鳏' +
  '鳐鳑鳒鳓鳔鳕鳖鳗鳘鳙鳛鳜鳝鳞鳟鳢鳣鸟鸠鸡鸢鸣鸥鸦鸧鸨鸩鸪鸫鸬鸭鸮鸯鸰鸱鸲鸳鸵鸶鸷鸸鸹鸺鸻鸼鸽鸾鸿鹁鹂鹃鹄鹅鹆鹇鹈鹉鹊鹋鹌鹎鹏鹐鹑鹒鹕鹖鹗鹘鹙鹚鹛鹜鹞鹡鹣鹤鹥鹦鹧鹨鹩鹪鹫鹬鹭鹯鹰' +
  '鹱鹳鹾麦麸黄黉黡黩黪黾鼋鼍鼹齐齑齿龀龃龄龅龆龇龈龉龊龋龌龙龚龛龟';
const TRAD_PAIRS =
  '㑳喎㘚㥮掆㩳擓棡澾瞜穇紬䎱膞藭䙡䝼釾鏺䥇鐯鐥钁䦛䦟鮣鰌鰧䱷鳾鵁鴷鶄鶪鷉鸊龑萬與專業叢東絲丟兩嚴喪個豐臨為麗舉麼義烏樂喬習鄉書買亂爭於虧雲亙亞產畝親褻億僅僕從侖倉儀們價眾優會傴傘' +
  '偉傳傷倀倫傖偽佇體傭僉俠侶僥偵側僑儈儕儂俁儔儼倆儷儉債傾傯僂僨償儻儐儲儺兒兌兗黨蘭關興茲養獸囅內岡冊寫軍農馮沖決況凍淨淒涼減湊凜幾鳳鳧憑凱擊鑿芻劃劉則剛創刪別剗剄剎劊劌剴劑剮劍' +
  '剝劇勸辦務勱動勵勁勞勢勳勩勻匭匱區醫華協單賣佔盧鹵臥衛卻巹廠廳歷厲壓厭厙廁釐廂厴廈廚廄廝縣參靉靆雙發變敘疊葉號嘆嘰籲後嚇呂嗎噸聽啟吳吶嘸囈嘔嚦唄員咼嗆嗚詠嚨嚀噝響啞噠嘵嗶噦嘩噲' +
  '嚌噥喲嘜嘮啢嗩喚嘖嗇囀齧囉嘯噴嘍嚳囁噯噓嚶囑嚕囂團園囪圍圇國圖圓聖壙場壞塊堅壇壢壩塢墳墜壟壚壘墾堊墊埡塏堖塒壎堝塹墮墑牆壯聲殼壺處備復夠頭誇夾奪奩奐奮獎奧妝婦媽嫵嫗媯姍婁婭嬈嬌' +
  '孌娛媧嫻嫿嬰嬋嬸媼嬡嬪嬙嬤孫學孿寧寶實寵審憲宮寬賓寢對尋導壽將爾塵嘗堯尷屍盡層屜屆屬屢屨嶼歲豈嶇崗峴嵐島嶺崠巋嶨嶧峽嶢嶠崢巒嶗崍嶄嶸嶔崳嶁巔鞏巰幣帥師幃帳簾幟帶幀幫幬幘幗冪並廣' +
  '莊慶廬廡庫應廟龐廢廎廩開異棄弒張彌弳彎彈強歸當錄彥徹徑徠憶懺憂愾懷態慫憮慪悵愴憐總懟懌戀恆懇惡慟懨愷惻惱惲悅愨懸慳憫驚懼慘懲憊愜慚憚慣慍憤憒願懾懣懶懍戇戔戲戧戰戩戶撲執擴捫掃揚' +
  '擾撫拋摶摳掄搶護報擔擬攏揀擁攔擰撥擇掛摯攣掗撾撻挾撓擋撟掙擠揮撏撈損撿換搗據擄摑擲撣摻摜攬撳攙擱摟攪攜攝攄擺搖擯攤攖撐攆擷擼攛搟擻攢敵斂數齋斕斬斷無舊時曠曇暱晝曨顯晉曬曉曄暈暉' +
  '暫曖術機殺雜權桿槓條來楊榪傑極構樅樞棗櫪梘棖槍楓梟櫃檸檉梔柵標棧櫛櫳棟櫨櫟欄樹棲樣欒椏橈楨檔榿橋樺檜槳樁夢檢櫺槨櫝槧欏橢樓欖櫬櫚櫸檟檻檳櫧橫檣櫻櫫櫥櫓櫞簷檁歡歟歐殲歿殤殘殞殮殫' +
  '殯毆毀轂畢斃氈毿氌氣氫氬氳匯漢湯洶溝沒灃漚瀝淪滄渢溈滬洩濘淚澩瀧瀘濼瀉潑澤涇潔灑窪浹淺漿澆湞溮濁測澮濟瀏滻渾滸濃潯濜湧濤澇淶漣潿渦溳渙滌潤澗漲澀淵淥漬瀆漸澠漁滲溫灣濕潰濺漵漊潷' +
  '滾滯灩灄滿瀅濾濫灤濱灘澦瀠瀟瀲濰潛瀦瀾瀨瀕灝滅燈靈災燦煬爐燉煒熗點煉熾爍爛烴燭煙煩燒燁燴燙燼熱煥燜燾愛爺牘犛牽犧犢狀獷獁猶狽獮獰獨狹獅獪猙獄猻獫獵獼玀豬貓蝟獻獺璣瑪瑋環現瑲璽玨' +
  '琺瓏琿璡璉瑣瓊瑤璦瓔瓚甕甌電畫暢畬疇癤療瘧癘瘍癧瘡瘋皰痾癰痙癢瘂癆瘓癇痺癉瘞瘻癟癱癮癭癩癬癲皚皺皸盞鹽監蓋盜盤瞘眥矓著睜睞瞼瞞矚矯磯礬礦碭碼磚硨硯碸礪礱礫礎碩硤磽磑礄確鹼礙磧磣' +
  '禮禕禎禱禍稟祿禪離禿稈種積稱穢稅穌穩穡窮竊竅窵窯竄窩窺竇窶豎競篤筍筆筧箋籠籩築篳篩箏籌簽簡籙簀篋籜籮簞簫簣簍籃籬籪籟糴類秈糶糲粵糞糧糝餱餈緊縶糾紆紅紂纖紇約級紈纊紀紉緯紜紘純紕' +
  '紗綱納紝縱綸紛紙紋紡紖紐紓線紺紲紱練組紳細織終縐絆紼絀紹繹經紿綁絨結絝繞絰絎繪給絢絳絡絕絞統綆綃絹繡綏絛繼綈績緒綾續綺緋綽緔緄繩維綿綬繃綢綹綣綜綻綰綠綴緇緙緗緘緬纜緹緲緝縕繢緦' +
  '綞緞緶緱縋緩締縷編緡緣縉縛縟縝縫縗縞纏縭縊縑繽縹縵縲纓縮繆繅纈繚繕繒韁繾繰繯繳纘罌網羅罰罷羆羈羥羨翹翬耮耬聳恥聶聾職聹聯聵聰肅腸膚骯腎腫脹脅膽勝朧腖臚脛膠脈膾髒臍腦膿臠腳脫腡臉' +
  '臘醃膕顎膩靦膃騰臏羶臢輿艤艦艙艫艱豔藝節羋薌蕪蘆蓯葦藶莧萇蒼苧蘇蘋莖蘢蔦塋煢繭荊薦莢蕘蓽蕎薈薺蕩榮葷滎犖熒蕁藎蓀蔭蕒葒葤藥蒞萊蓮蒔萵薟獲蕕瑩鶯蓴蘀蘿螢營縈蕭薩蔥蕆蕢蔣蔞藍薊蘺蕷' +
  '鎣驀薔蘞藺藹蘄蘊藪蘚蘗虜慮虛蟲虯蟣蝨雖蝦蠆蝕蟻螞蠶蜆蠱蠣蟶蠻蟄蛺蟯螄蠐蛻蝸蠟蠅蟈蟬蠍螻蠑蟎蠨蟺釁銜補襯袞襖裊襪襲裝襠褳襝褲襉褸襤見觀覎規覓視覘覽覺覬覡覿覦覯覲覷觴觸觶譽謄計訂訃' +
  '認譏訐訌討讓訕訖訓議訊記講諱謳詎訝訥許訛論訩訟諷設訪訣證詁訶評詛識詗詐訴診詆謅詞詘詔譯詒誆誄試詿詩詰詼誠誅詵話誕詬詮詭詢詣諍該詳詫諢詡誡誣語誚誤誥誘誨誑說誦誒請諸諏諾讀諑誹課諉' +
  '諛誰諗調諂諒諄誶談讅誼謀諶諜謊諫諧謔謁謂諤諭諼讒諮諳諺諦謎諞諝謨讜謖謝謠謗謚謙謐謹謾謫譾謬譚譖譙讕譜譎讞譴譫讖豶貝貞負貢財責賢敗賬貨質販貪貧貶購貯貫貳賤賁貰貼貴貺貸貿費賀貽賊贄' +
  '賈賄貲賃賂贓資賅贐賕賑賚賒賦賭齎贖賞賜賙賡賠賧賴賵贅賻賺賽賾贋贊贈贍贏贛趙趕趨趲躉躍蹌躒踐蹺蹕躚躋踴躊蹤躓躑躡蹣躕躥躪躦軀車軋軌軒軔轉軛輪軟轟軲軻轤軸軹軼軤軫轢軺輕軾載輊轎輇輅' +
  '較輒輔輛輦輩輝輥輞輟輜輳輻輯輸轡轅轄輾轆轍轔辭辯辮邊遼達遷過邁運還這進遠違連遲邇逕跡適選遜遞邐邏遺遙鄧鄺鄔郵鄒鄴鄰郟鄶鄭鄆酈鄖鄲醞醬釅釃釀釋裡鑑鑾鏨釓釔針釘釗釙釕釷釺釧釤釩釣鍆' +
  '釹鍚釵鈃鈣鈈鈦鉅鈍鈔鐘鈉鋇鋼鈑鈐鑰欽鈞鎢鉤鈧鈁鈥鈄鈕鈀鈺錢鉦鉗鈷缽鈳鉕鈽鈸鉞鑽鉬鉭鉀鈿鈾鐵鉑鈴鑠鉛鉚鈰鉉鉈鉍鈮鈹鐸鉶銬銠鉺鋩銪鋮鋏鋣鐃鐺銅鋁銱銦鎧鍘銖銑鋌銩鏵銓鎩鉿銚鉻銘錚銫鉸' +
  '銥鏟銃鐋銨銀銣鑄鐒鋪錸鋱鏈鏗銷鎖鋰鋥鋤鍋鋯鋨鏽銼鋝鋒鋅鋶鐦鐧銳銻鋃鋟鋦錒錆鍺鍩錯錨錛鍀錁錕錫錮鑼錘錐錦鑕鍁錈鍃錇錟錠鍵鋸錳錙鍥鍇鏘鍶鍔鍤鍬鍛鎪鍰鎄鍍鎂鏤鎡鐨鎇鏌鎮鎘鑷钂鐫鎳鎿鎦' +
  '鎬鎊鎰鎵鑌鎔鏢鏜鏝鏍鏰鏞鏡鏑鏃鏇鐔鐝鐐鏷鑥鐓鑭鐠鑹鏹鐙鑊鐳鐶鐲鐮鐿鑔鑣鑞鑲長門閂閃閆閉問闖閏闈閒閎間閔閌悶閘鬧閨聞闥閩閭闓閥閣閡閫鬮閱閬閾閹閶鬩閿閽閻閼闡闌闃闊闋闔闐闕闞隊陽陰' +
  '陣階際陸隴陳陘陝隉隕險隨隱隸雋難雛讎靂霧霽黴靄靚靜靨韃韉韋韌韍韓韙韞韜韻頁頂頃頇項順須頊頑顧頓頎頒頌頏預顱領頗頸頡頰頲頜潁頦頤頻頹頷穎顆題顒顓顏額顳顢顛顙顥顫顬顰顴風颮颯颶颸颼' +
  '飀飄飆飈飛饗饜飢飥餳飩餼飪飫飭飯飲餞飾飽飼飿飴餌饒餉餄餎餃餏餅餑餓餒餜餛餡館餷饋餶餿饞饃餺餾饈饉饅饊饌饟馬馭馱馴馳驅駁驢駔駛駟駙駒騶駐駝駑駕驛駘驍罵驕驊駱駭駢驪騁驗駸駿騏騎騍騅' +
  '驂騙騭騷騖驁騮騫騸驃騾驄驏驟驥驤髏髖髕鬢魘魎魚魛魷魯魴鮁鮃鯰鱸鮓鮒鮑鱟鮍鮐鮭鮚鮪鮞鮦鰂鱠鱭鮫鮮鮺鯗鱘鯁鱺鰱鰹鯉鰣鰷鯀鯊鯇鯽鯖鯪鯫鯡鯤鯧鯝鯢鯛鯨鯴鯔鱝鰈鱨鰛鰓鱷鰍鰒鰉鯿鰠鰲鰭鰨鰥' +
  '鰩鰟鰜鰳鰾鱈鱉鰻鰵鱅鰼鱖鱔鱗鱒鱧鱣鳥鳩雞鳶鳴鷗鴉鶬鴇鴆鴣鶇鸕鴨鴞鴦鴒鴟鴝鴛鴕鷥鷙鴯鴰鵂鴴鵃鴿鸞鴻鵓鸝鵑鵠鵝鵒鷴鵜鵡鵲鶓鵪鵯鵬鵮鶉鶊鶘鶡鶚鶻鶖鶿鶥鶩鷂鶺鶼鶴鷖鸚鷓鷚鷯鷦鷲鷸鷺鸇鷹' +
  '鸌鸛鹺麥麩黃黌黶黷黲黽黿鼉鼴齊齏齒齔齟齡齙齠齜齦齬齪齲齷龍龔龕龜';

const TO_TRAD_SRC =
  '䜣䜩伲倮凇処凼剳勛勦叁哌唝嗬嚮囯坂垅奬寀尜峯崐巌幷彔彚捜旸暸朮桔榘槼歎氽沲浜渖溼炤煅爲牀獃珉琯産癡皰眎碱礡禰稭紥綫罎肀脣脩葯蔴蝰衆裏証贜赟躰郃郄醖鈈鈡鉆銼鋻錘録鑒锜锺閑閧靣鞒颚' +
  '馀騃鲶鶏鷄麽齶';
const TO_TRAD_DST =
  '訢讌你裸淞處幽劄勳剿參呱嗊呵向國阪壟獎采嘎峰崑巖並录彙搜暘瞭術橘矩規嘆汆沱濱瀋濕照鍛為床呆玟管產痴疱視鹼礴祢秸紮線罈聿唇修藥麻虺眾裡證贓贇體合隙醞鈽鐘鑽剉鑑鎚錄鑑錡鍾閒鬨面橇顎' +
  '餘呆鯰雞雞麼顎';

const TO_SIMP_SRC =
  '丼乾伕佈佪併侚侷係倖倣偪偺傚傢僊僞僣僱儅儘儸兇冑凅凈剉剋剷劄劻勗勛勣勦匋卄卬卹叡吋呎咷唝唸啓啗啣喫噁噹嚐嚙嚥嚮囌囓圏坵埜埼塗塚塤墫墻姦姪婬媮媿嫋嬝嬭孃寘屝崑崙嵒嶽巖幷幹庂廱弔彆' +
  '彙彚彫彿徬徵悽惇惷慄慇慼慾懃懞戉扐扞扱扺抃抔抴拑挌挶捨捲採揹搆搥搨搯搾摀摃撚撢撦擡擣攷旂旛昇晞晢晳晻暘暸曆曏朢朮杇枴柺栒桮梱楄楙楜榦槃樑樸橦檯櫂櫐欞欸歎殀殭殽毌毘毬氾汍汎汙沍泝' +
  '洟浬湣準溼滷潟澂澔澱濛濬瀁瀋瀰灕炤炰煖燄燐燬燻燿爲牠牴狚獃玅玆珪珮琱瑯璿瓖産甦甪疿痠痲痳瘉瘺癒癡癥皁盃盪睏睪瞇矇砲硃碕碪祂祅祇祐祼禦秏稜稨穀穨穫笻筴箄箇箠範篛篠篲簑籐籤籥粧糰紮' +
  '絃綑綫綵緻縚縯縳縴繈繙繫纍纔缾罈罦耑耡耤肏肐胇胊脣脩膆臕臙臟臺舋舖艣艷艸苺茍荅荳菫菴葯蒐蓆蔆蔔薑薙藷虖蜺蠔蠷衆衊衒衚衝衹袪裏製複褎襬襾覈覜觔觝託訢註証詶詻誌説諠謼譁譆譔譟譭讌讚' +
  '谿豖貍賸跼踡踫踰蹟蹠蹧輓迆迴迺週遊酖醆醜醱醼釆釦鉆鉋鉢銲銹鋻錶鍊鍼鍾鎌鎗鎚鐉鑒鑤鑪鑵閑閤闆闇闢阨阬阯陏陞隄隤隻霤鞦韆頫顔颱颳颺餔餘餚餬餵餽饑駮騃騣髣髮鬆鬍鬚鬥鬨鬱魨鴈鵰鶏鶱鷰鷳' +
  '鹹麵鼇鼕齣齶兀';
const TO_SIMP_DST =
  '井干夫布徊并徇局系幸仿逼咱效家仙伪僭雇当尽罗凶胄涸净锉克铲札匡勖勋绩剿陶廿昂恤睿寸尺啕嗊念启啖衔吃恶当尝啮咽向苏啮圈丘野崎涂冢埙樽墙奸侄淫偷愧袅袅奶娘置扉昆仑岩岳岩并干仄痈吊别' +
  '汇汇雕佛旁征凄敦蠢栗殷戚欲勤蒙钺仂捍插抵拚抱曳钳格局舍卷采背构捶打掏榨捂扛拈掸扯抬捣考旗幡升曦晰晰暗阳了历向望术圬拐拐旬杯捆匾茂胡干盘梁朴幢台棹累棂唉叹夭僵肴毋毗球泛丸泛污冱溯' +
  '涕里闵准湿卤舄澄浩淀蒙浚漾沈弥漓照炮暖焰磷毁熏耀为它抵旦呆妙兹圭佩雕琅璇镶产苏角痱酸麻麻愈瘘愈痴症皂杯荡困睾眯蒙炮朱崎砧他祆只佑裸御耗棱扁谷颓获筇策箅个棰范箬筱彗蓑藤签龠妆团扎' +
  '弦捆线彩致绦演缚纤襁翻系累才瓶坛罘端助藉操胳肺朐唇修嗉膘胭脏台衅铺橹艳艹莓苟答豆堇庵药搜席菱卜姜剃薯呼霓蚝蠼众蔑炫胡冲只祛里制复袖摆西核眺筋抵托欣注证酬咯志说喧呼哗嘻撰噪毁宴赞' +
  '溪亍狸剩局蜷碰逾迹跖糟挽迤回乃周游鸩盏丑发宴采扣钻刨钵焊锈鉴表炼针钟镰枪锤铣鉴刨炉罐闲合板暗辟厄坑址隋升堤颓只溜秋千俯颜台刮扬哺余肴糊喂馈饥驳呆鬃仿发松胡须斗哄郁豚雁雕鸡骞燕鹇' +
  '咸面鳌冬出腭兀';

// 只保留书名、简介中常见的双字例外，不处理图片、键和搜索词。
const TRADITIONAL_WORDS = {
  皇后: '皇后', 王后: '王后', 太后: '太后', 影后: '影后', 白发: '白髮', 长发: '長髮',
  发丝: '髮絲', 秀发: '秀髮', 黑发: '黑髮', 短发: '短髮', 发型: '髮型', 头发: '頭髮',
  发色: '髮色', 理发: '理髮', 台风: '颱風', 回复: '回覆', 重复: '重複', 复制: '複製',
  战斗: '戰鬥', 格斗: '格鬥', 决斗: '決鬥', 打斗: '打鬥', 争斗: '爭鬥', 斗士: '鬥士',
  奋斗: '奮鬥', 斗争: '鬥爭', 搏斗: '搏鬥', 斗气: '鬥氣', 激斗: '激鬥', 斗神: '鬥神',
  游戏: '遊戲', 游侠: '遊俠', 游记: '遊記', 游玩: '遊玩', 西游: '西遊', 旅游: '旅遊',
  英里: '英里', 千里: '千里', 万里: '萬里', 公里: '公里', 里程: '里程', 干掉: '幹掉',
  干杯: '乾杯', 干嘛: '幹嘛', 干净: '乾淨', 干活: '幹活', 干事: '幹事', 干部: '幹部',
  干面: '乾麵', 钟爱: '鍾愛', 钟情: '鍾情', 钟馗: '鍾馗', 只身: '隻身', 一只: '一隻',
  两只: '兩隻', 恶心: '噁心', 计划: '計畫', 了解: '瞭解', 干脆: '乾脆', 斗法: '鬥法',
  干爹: '乾爹', 干妈: '乾媽', 干儿: '乾兒', 舍弃: '捨棄', 舍得: '捨得', 舍命: '捨命',
  不舍: '不捨', 干涸: '乾涸', 干粮: '乾糧', 舍身: '捨身', 升华: '昇華', 念书: '唸書',
  有余: '有餘', 制造: '製造', 制作: '製作', 周刊: '週刊', 本周: '本週', 每周: '每週',
  周末: '週末', 上周: '上週', 胡子: '鬍子', 胡须: '鬍鬚', 几只: '幾隻', 银发: '銀髮',
  红发: '紅髮', 金发: '金髮', 美发: '美髮', 斗罗: '鬥羅', 斗破: '鬥破', 宫斗: '宮鬥',
  下周: '下週', 台词: '臺詞', 台湾: '臺灣', 舞台: '舞臺', 三只: '三隻', 面包: '麵包',
  面条: '麵條', 游龙: '遊龍',
};

const SIMPLIFIED_WORDS = {
  原著: '原著', 著作: '著作', 著者: '著者', 著名: '著名', 乾坤: '乾坤', 乾隆: '乾隆',
  著書: '著书', 著述: '著述', 名著: '名著', 巨著: '巨著', 編著: '编著',
};

// QuickJS 每步重新载入脚本，直接查字符串，避免为短标题重建整张字表。
const translate = (text, variant) => {
  if (!text) return text;
  const traditional = variant === 'traditional';
  const words = traditional ? TRADITIONAL_WORDS : SIMPLIFIED_WORDS;
  const source = traditional ? SIMP_PAIRS : TRAD_PAIRS;
  const target = traditional ? TRAD_PAIRS : SIMP_PAIRS;
  const extraSource = traditional ? TO_TRAD_SRC : TO_SIMP_SRC;
  const extraTarget = traditional ? TO_TRAD_DST : TO_SIMP_DST;
  let output = '';
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) < 0x3400) {
      output += text[index];
      continue;
    }
    const word = words[text.slice(index, index + 2)];
    if (word) {
      output += word;
      index++;
      continue;
    }
    const character = text[index];
    const position = source.indexOf(character);
    if (position >= 0) {
      output += target[position];
    } else {
      const extra = extraSource.indexOf(character);
      output += extra >= 0 ? extraTarget[extra] : character;
    }
  }
  return output;
};
