// 旧版 runner 没有 resolveLink 操作，单独验证无需联网的入口和清单。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const cases = [
  ['sources/copymanga', '/comic/', 'demo-book', [
    '2025copy.com', 'www.2025copy.com', 'mangacopy.com', 'www.mangacopy.com',
    'copy20.com', 'www.copy20.com',
  ]],
  ['sources/baozimanhua', '/comic/', 'demo-manga', [
    'tw.webmota.com', 'www.baozimh.com', 'tw.twmanga.com',
  ]],
  ['examples/rest-demo', '/books/', 'b1', ['api.example.com']],
  ['examples/html-demo', '/book/', 'tide', ['books.example.com']],
];

for (const [folder, path, key, sites] of cases) {
  test(folder + ' 只接受清单内的作品链接', () => {
    const read = name => readFileSync(new URL('../' + folder + '/' + name, import.meta.url), 'utf8');
    const manifest = JSON.parse(read('manifest.json'));
    const source = manifest.sources[0];
    assert.ok(source.capabilities.includes('resolveLink'));
    const api = source.preferences?.find(p => p.id === 'apiHost')?.options || [];
    const code = read('index.js');
    const entry = runInNewContext('let registered; const defineMangaSource = x => { registered = x };\n'
      + code + '\nregistered', {}, { timeout: 1000 });
    for (const name of source.capabilities) assert.equal(typeof entry[name], 'function', name);
    const check = (url, value) => {
      const result = entry.resolveLink({ source: source.stableId, url }, null);
      assert.deepEqual(JSON.parse(JSON.stringify(result)), { type: 'Done', value }, String(url));
    };
    for (const host of [...sites, ...api]) {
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
        const longest = 'x'.repeat(512);
        check(origin + ':443' + path + longest, { mangaKey: longest });
        check((origin + path + key + '?ref=').padEnd(4097, 'x'), null);
      }
    }
    for (const other of [null, 1, {}, '普通搜索词']) check(other, null);
  });
}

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
