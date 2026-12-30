// 在宿主规范化 URL 前验证脚本入口和清单，兼顾不支持 resolveLink 的旧版 runner。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const manwaSites = [
  'manwari.cc', 'manwaan.cc', 'manwaye.cc', 'manware.cc', 'manwaqi.cc', 'manwana.cc',
  'manwauu.cc', 'www.manwacx.cc',
];

const cases = [
  ['sources/copymanga', '/comic/', 'demo-book', [
    '2025copy.com', 'www.2025copy.com', 'mangacopy.com', 'www.mangacopy.com',
    'copy20.com', 'www.copy20.com',
  ]],
  ['sources/baozimanhua', '/comic/', 'demo-manga', [
    'cn.webmota.com', 'tw.webmota.com', 'www.baozimh.com', 'tw.twmanga.com',
  ]],
  ['sources/hipmh', '/works/', 'demo-book', ['m.hipmh.com', 'hipmh.com']],
  ['sources/manwayuplus', '/comic/', '42', manwaSites],
  ['examples/rest-demo', '/books/', 'b1', ['api.example.com']],
  ['examples/html-demo', '/book/', 'tide', ['books.example.com']],
];

const loadSource = folder => {
  const read = name => readFileSync(new URL('../' + folder + '/' + name, import.meta.url), 'utf8');
  const manifest = JSON.parse(read('manifest.json'));
  const entry = runInNewContext('let registered; const defineMangaSource = x => { registered = x };\n'
    + read('index.js') + '\nregistered', {
    __urlEncode: encodeURIComponent,
    __sha256: text => createHash('sha256').update(text).digest('hex'),
    __hexEncode: value => Buffer.from(value).toString('hex'),
  }, { timeout: 1000 });
  return { manifest, source: manifest.sources[0], entry };
};

for (const [folder, path, key, sites] of cases) {
  test(folder + ' 只接受清单内的作品链接', () => {
    const { manifest, source, entry } = loadSource(folder);
    assert.ok(source.capabilities.includes('resolveLink'));
    const api = source.preferences?.find(p => p.id === 'apiHost')?.options || [];
    for (const name of source.capabilities) assert.equal(typeof entry[name], 'function', name);
    const check = (url, value) => {
      const result = entry.resolveLink({ source: source.stableId, url }, null);
      assert.deepEqual(JSON.parse(JSON.stringify(result)), { type: 'Done', value }, String(url));
    };
    for (const host of new Set([...sites, ...api])) {
      const origin = 'https://' + host;
      assert.ok(manifest.network.some(r => r.origin === origin && r.purpose === 'metadata'));
      check(origin + path + key, { mangaKey: key });
      check(origin + path + key + '/?from=share#read', { mangaKey: key });
      for (const prefix of ['http://' + host, 'https://user@' + host, origin + '@example.org',
        origin + '.example.org', origin + ':8443', '//' + host, origin + '\\@example.org']) {
        check(prefix + path + key, null);
      }
      for (const bad of ['', '.', '..', 'a%2Fb', '%2e%2e', 'a\\b', 'bad key', key + '/chapter', 'a'.repeat(513)]) {
        check(origin + path + bad, null);
      }
      if (folder.startsWith('sources/')) {
        const longest = source.stableId === 'manwayuplus' ? '2147483647' : 'x'.repeat(512);
        check(origin + ':443' + path + longest, { mangaKey: longest });
        check((origin + path + key + '?ref=').padEnd(4097, 'x'), null);
        check(origin + path + key + '?ref=\u0000', null);
      }
      if (source.stableId === 'manwayuplus') {
        for (const bad of ['0', '01', '-1', '+1', '1.5', '2147483648', '42/1', '42/../1', '%34%32',
          '42%2F1', '42\n', '42?ref=\u0000']) {
          check(origin + path + bad, null);
        }
        check('https://@' + host + path + key, null);
        check('https://fake.' + host + path + key, null);
        check(origin + '/api/comic/' + key + '/', null);
      }
      if (source.stableId === 'hipmh') {
        check(origin + ':443/zh/works/bToxMjM-demo-book/?from=share#read', { mangaKey: 'bToxMjM' });
        check(origin + '/works/bToxMjM-other-slug', { mangaKey: 'bToxMjM' });
        for (const suffix of ['/works/go?m=1', '/zh/works/go', '/chapter/demo', '/works/a.b',
          '/works/a:b', '/works/a~b', '/works/a\n', '/works/a?ref=\u0000', '/zh/works/../demo']) {
          check(origin + suffix, null);
        }
        check('https://@' + host + '/works/demo', null);
        check('https://www.' + host + '/works/demo', null);
      }
    }
    for (const other of [null, 1, {}, '普通搜索词']) check(other, null);
  });
}

test('主站、API 与封面线路按偏好顺序探测，包子封面探针只接受成功响应', () => {
  for (const [folder, preferenceId, primary, backup] of [
    ['baozimanhua', 'siteHost', 'cn.webmota.com', 'tw.webmota.com'],
    ['baozimanhua', 'coverHost', 's1.baozicdn.com', 's.baozicdn.com'],
    ['komiic', 'siteHost', 'komiic.cc', 'komiic.com'],
    ['copymanga', 'apiHost', 'api.copy5000.com', 'api.mangacopy.com'],
    ['manwayuplus', 'imageHost', 'tu.mwzu.cc', 'fm.mwtt.cc'],
  ]) {
    const { source } = loadSource('sources/' + folder);
    const preference = source.preferences.find(field => field.id === preferenceId);
    const routes = source.routes.find(route => route.prefId === preferenceId).options;
    assert.equal(preference.defaultValue, primary);
    assert.deepEqual(preference.options.slice(0, 2), [primary, backup]);
    assert.deepEqual(routes.map(route => route.value), preference.options);
    for (const route of routes) {
      const probe = new URL(route.probeUri);
      assert.equal(probe.origin, 'https://' + route.value);
      if (preferenceId === 'coverHost') {
        assert.match(probe.pathname, /^\/baozimhapp\/cover\/[\w-]+\.jpg$/);
        assert.deepEqual(route.expectedStatuses, [200]);
      }
    }
  }
});

test('包子漫画五个书目入口默认走简中站，保留手选台湾站', () => {
  const { entry } = loadSource('sources/baozimanhua');
  for (const [preferences, host] of [
    [undefined, 'cn.webmota.com'],
    [{ siteHost: 'tw.webmota.com' }, 'tw.webmota.com'],
  ]) {
    const origin = 'https://' + host;
    const input = { mangaKey: 'island', query: 'island', preferences };
    for (const [method, path] of [
      ['popular', '/api/bzmhq/amp_comic_list'],
      ['latest', '/list/new'],
      ['search', '/search'],
      ['details', '/comic/island'],
      ['chapters', '/comic/island'],
    ]) {
      const { type, plan } = entry[method](input, null);
      assert.equal(type, 'NeedHttp', method);
      assert.equal(plan.method, 'GET');
      const url = new URL(plan.uri);
      assert.equal(url.origin + url.pathname, origin + path, method);
      if (method === 'popular') assert.equal(url.searchParams.get('__amp_source_origin'), origin);
    }
  }
});

test('漫蛙2Plus 分类直连主站，作品接口跟随线路，图床权限仅用于封面和正文', () => {
  const { manifest, source, entry } = loadSource('sources/manwayuplus');
  const apiHosts = source.preferences.find(field => field.id === 'apiHost').options;
  const imageHosts = source.preferences.find(field => field.id === 'imageHost').options;
  const imageRules = manifest.network.filter(rule => rule.purpose === 'image');
  assert.equal(apiHosts.length, 6);
  assert.deepEqual(new Set(imageRules.map(rule => rule.origin)), new Set(imageHosts.map(host => 'https://' + host)));
  const filters = entry.filters({ source: source.stableId, preferences: {} }, null);
  assert.deepEqual(structuredClone(filters), { type: 'Done', value: source.filters });
  for (const rule of manifest.network) {
    assert.ok(!rule.includeSubdomains);
    assert.deepEqual(rule.allowedHeaders ?? [], []);
    if (rule.purpose === 'image') {
      assert.equal(rule.pathPrefix, '/en_images/');
      assert.deepEqual(rule.methods, ['GET']);
    } else {
      assert.ok(manwaSites.some(host => rule.origin === 'https://' + host));
    }
  }
  const check = (operation, input, method, uri) => {
    const result = entry[operation]({ source: source.stableId, ...input }, null);
    assert.equal(result.type, 'NeedHttp');
    assert.equal(result.plan.method, method);
    assert.equal(result.plan.uri, uri);
    for (const header of Object.keys(result.plan.headers ?? {})) {
      assert.doesNotMatch(header, /cookie|authorization/i);
    }
  };
  for (const apiHost of [undefined, ...apiHosts]) {
    const input = { preferences: { apiHost }, mangaKey: '42' };
    const host = apiHost ?? 'www.manwacx.cc';
    const book = 'https://' + host + '/api/comic/42/';
    check('details', input, 'GET', book);
    check('chapters', input, 'GET', book + 'chapters');
    check('popular', input, 'POST', 'https://www.manwacx.cc/api/cate');
  }
  const input = { mangaKey: '42', chapterKey: '42:701' };
  const api = 'https://www.manwacx.cc/api/comic/image/701?page=1&page_size=9999';
  const path = '/en_images/202601/42/701/demo.webp';
  const body = JSON.stringify({ code: 200, data: { images: [{ url: 'https://tu.mhttu.cc' + path }] } });
  for (const imageHost of [...imageHosts, 'untrusted.example.org']) {
    const preferences = { apiHost: 'untrusted.example.org', imageHost, aesKey: 'demo' };
    const first = entry.pages({ ...input, preferences }, null);
    assert.equal(first.plan.uri, api);
    assert.ok(!JSON.stringify(first).includes(preferences.aesKey));
    const response = { status: 200, uri: api, body };
    const result = entry.pages({ ...input, preferences, response }, first.continuation);
    const host = imageHosts.includes(imageHost) ? imageHost : 'tu.mwzu.cc';
    assert.deepEqual(structuredClone(result.value), [{
      url: 'https://' + host + path, decrypt: { algorithm: 'aes-cbc', key: 'demo', ivPrefixBytes: 16 },
    }]);
  }
});

test('漫蛙2Plus 保留紧邻链接的书名，简介截到 4096 字符', () => {
  const { entry } = loadSource('sources/manwayuplus');
  const input = { mangaKey: '42' };
  const data = { id: 42, title: '星河https://example.org/', intro: '海'.repeat(16384) };
  const response = { status: 200, body: JSON.stringify({ code: 200, data }) };
  const result = entry.details({ ...input, response }, entry.details(input, null).continuation);
  assert.equal(result.value.title, '星河');
  assert.equal(result.value.description, '海'.repeat(4096));
});

test('嬉皮漫畫详情与章节共用首个 GET，筛选定义与清单一致', () => {
  const { source, entry } = loadSource('sources/hipmh');
  const input = { source: source.stableId, preferences: {}, mangaKey: 'demo-book' };
  const details = entry.details(input, null);
  const chapters = entry.chapters(input, null);
  assert.equal(details.type, 'NeedHttp');
  assert.equal(chapters.type, 'NeedHttp');
  assert.equal(details.plan.method, 'GET');
  assert.equal(details.plan.uri, 'https://m.hipmh.com/works/demo-book');
  assert.deepEqual(chapters.plan, details.plan);
  const filters = entry.filters({ source: source.stableId, preferences: {} }, null);
  assert.deepEqual(structuredClone(filters), { type: 'Done', value: source.filters });
});

test('嬉皮漫畫从大页面提取书目，长篇跨页完整还原章键，超出续页预算时拒绝截断', () => {
  const { entry } = loadSource('sources/hipmh');
  const input = { mangaKey: 'bToxMjM' };
  const body = '<main><script><div id="chapters-config" data-mid="bad"></div></script>'
    + '<div class="decoration"><svg><path/></svg></div>'.repeat(2000)
    + '<h1>星海 &amp; 風鈴</h1><div id="chapters-config" data-mid="bToxMjM"></div></main>';
  const response = { status: 200, body };
  const details = entry.details({ ...input, response }, entry.details(input, null).continuation);
  assert.equal(details.value.title, '星海 & 风铃');
  const read = title => {
    let step = entry.chapters({ ...input, response }, entry.chapters(input, null).continuation);
    const keys = [];
    for (let page = 1; page <= 19; page++) {
      assert.equal(step.type, 'NeedHttp');
      assert.ok(Buffer.byteLength(JSON.stringify(step.continuation)) <= 54 * 1024);
      const items = Array.from({ length: 50 }, (_, index) => {
        const hid = 'synthetic-work-chapter-' + (page === 19 ? 'end' : 'set') + page + '-' + index;
        keys.push(hid);
        return { hid, title, updated_at: '2026-01-01T00:00:00Z' };
      });
      const body = JSON.stringify({ code: 200, data: { items, page, total: 950, total_pages: 19 } });
      step = entry.chapters({ ...input, response: { status: 200, body } }, structuredClone(step.continuation));
      if (step.type === 'Fail') return step;
    }
    assert.deepEqual(Array.from(step.value, chapter => chapter.key), keys);
    return step;
  };
  assert.equal(read('第十話').type, 'Done');
  assert.deepEqual(structuredClone(read('章'.repeat(100))), { type: 'Fail', code: 'corrupt' });
});

test('拷贝漫画按 UTF-8 字节数限制续页状态', () => {
  const code = readFileSync(new URL('../sources/copymanga/index.js', import.meta.url), 'utf8');
  const { chapters } = runInNewContext('let entry; const defineMangaSource = x => { entry = x };\n'
    + code + '\nentry', {
    __urlEncode: encodeURIComponent,
    __hexEncode: text => Buffer.from(text).toString('hex'),
  }, { timeout: 1000 });
  const state = { step: 'groups', key: 'long-book' };
  const plan = label => {
    const groups = Array.from({ length: 400 }, (_, i) => ({ path_word: 'g' + i, name: label, count: 1 }));
    const body = JSON.stringify({ code: 200, results: { groups } });
    return chapters({ mangaKey: state.key, response: { status: 200, body } }, state);
  };
  assert.equal(plan('a'.repeat(55)).type, 'NeedHttp');
  assert.equal(plan('章'.repeat(55)).type, 'Fail');
});

const extraLinkCases = [
  ['sources/tuku', ['https://www.tuku.cc/manga-50781/', 'https://www.tuku.cc:443/manga-50781/?ref=1#top'], '50781', [
    'http://www.tuku.cc/manga-50781/', 'https://www.tuku.cc/manga-0/', 'https://www.tuku.cc/manga-50781/chapter1',
    'https://evil.tuku.cc/manga-50781/', 'https://user@www.tuku.cc/manga-50781/',
  ]],
  ['sources/manhuazhijia', ['https://www.manhuazhijia.cc/comic/demo-book', 'https://www.manhuazhijia.cc:443/comic/demo-book/?ref=1#read'], 'demo-book', [
    'http://www.manhuazhijia.cc/comic/demo-book', 'https://www.manhuazhijia.cc/chapter/1',
    'https://www.manhuazhijia.cc/comic/demo/extra', 'https://www.manhuazhijia.cc/comic/..',
  ]],
  ['sources/komiic', ['https://komiic.com/comic/1696', 'https://komiic.cc:443/comic/1696/?ref=1#top'], '1696', [
    'http://komiic.com/comic/1696', 'https://komiic.com/comic/0', 'https://komiic.com/comic/1696/chapter/1',
    'https://evil.komiic.com/comic/1696', 'https://komiic.com:8443/comic/1696',
    'https://public.komiic.cc/comic/1696', 'https://public.komiic.com/comic/1696',
  ]],
  ['sources/mangadex', [
    'https://mangadex.org/title/77bee52c-d2d6-44ad-a33a-1734c1fe696a',
    'https://mangadex.org:443/title/77BEE52C-D2D6-44AD-A33A-1734C1FE696A/demo-slug?ref=1#top',
  ], '77bee52c-d2d6-44ad-a33a-1734c1fe696a', [
    'http://mangadex.org/title/77bee52c-d2d6-44ad-a33a-1734c1fe696a',
    'https://mangadex.org/title/not-a-uuid', 'https://api.mangadex.org/title/77bee52c-d2d6-44ad-a33a-1734c1fe696a',
  ]],
  ['sources/goda', [
    'https://m.g-mh.org/manga/demo-book', 'https://g-mh.org/manga/demo-book/',
    'https://baozimh.org/manga/demo-book', 'https://godamh.com/manga/demo-book',
    'https://bzmh.org:443/manga/demo-book/?ref=1#top',
  ], 'demo-book', [
    'http://m.g-mh.org/manga/demo-book', 'https://m.g-mh.org/manga/demo-book/1',
    'https://evil.g-mh.org/manga/demo-book', 'https://m.g-mh.org/manga/..',
  ]],
  ['sources/dumanwu', ['https://www.dumanwu.com/XuVuQkf/', 'https://m.dumanwu.com:443/XuVuQkf/?ref=1#top'], 'XuVuQkf', [
    'http://www.dumanwu.com/XuVuQkf/', 'https://www.dumanwu.com/rank/1', 'https://www.dumanwu.com/short/',
    'https://www.dumanwu1.com/XuVuQkf/',
  ]],
  ['sources/mangabz', [
    'https://www.mangabz.com/73bz/', 'https://www.xmanhua.com/73xm/', 'https://www.yymanhua.com:443/73yy/?ref=1#top',
  ], '73bz', [
    'http://www.mangabz.com/73bz/', 'https://www.mangabz.com/73xm/', 'https://www.xmanhua.com/73bz/',
    'https://www.mangabz.com/m10344/',
  ]],
  ['sources/dm5', ['https://www.dm5.com/manhua-demo-book/', 'https://www.dm5.cn:443/manhua-demo-book/?ref=1#top'], 'demo-book', [
    'http://www.dm5.com/manhua-demo-book/', 'https://www.dm5.com/manhua-rank/', 'https://www.dm5.com/manhua-list/',
    'https://www.dm5.com/m1871545/',
  ]],
  ['sources/dongman', [
    'https://www.dongmanmanhua.cn/LOVE/demo/list?title_no=2892',
    'https://m.dongmanmanhua.cn:443/episodeList?titleNo=2892#top',
  ], '2892', [
    'http://www.dongmanmanhua.cn/LOVE/demo/list?title_no=2892',
    'https://www.dongmanmanhua.cn/LOVE/demo/list?title_no=0',
    'https://evil.dongmanmanhua.cn/episodeList?titleNo=2892',
  ]],
  ['sources/manben', ['https://www.manben.com/mh-demo/', 'https://www.manben.com:443/mh-demo/?ref=1#top'], 'mh-demo', [
    'http://www.manben.com/mh-demo/', 'https://www.manben.com/mh-list/', 'https://www.manben.com/mh-ranklist/',
    'https://www.manben.com/m1419281/',
  ]],
];

for (const [folder, validUrls, expectedKey, badUrls] of extraLinkCases) {
  test(folder + ' 作品链接白名单与拒绝用例', () => {
    const { source, entry } = loadSource(folder);
    assert.ok(source.capabilities.includes('resolveLink'));
    for (const name of source.capabilities) assert.equal(typeof entry[name], 'function', name);
    for (const url of validUrls) {
      const result = entry.resolveLink({ source: source.stableId, url }, null);
      assert.deepEqual(JSON.parse(JSON.stringify(result)), { type: 'Done', value: { mangaKey: expectedKey } }, url);
    }
    for (const url of [...badUrls, null, 1, {}, '普通搜索词', validUrls[0].padEnd(4097, 'x')]) {
      const result = entry.resolveLink({ source: source.stableId, url }, null);
      assert.deepEqual(JSON.parse(JSON.stringify(result)), { type: 'Done', value: null }, String(url));
    }
  });
}
