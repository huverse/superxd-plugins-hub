import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const read = name => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');
const page = read('index.html');
const envelope = JSON.parse(read('catalog.json'));
const payload = Buffer.from(envelope.signed, 'base64url');
const signer = envelope.signers.find(key => envelope.signatures.some(sig => sig.keyId === key.keyId));

test('签名目录、公钥指纹和添加链接一致', () => {
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: signer.publicKey }, format: 'jwk' });
  const signature = envelope.signatures.find(sig => sig.keyId === signer.keyId);
  const message = Buffer.concat([Buffer.from('SXD1-mangaplugin\n'), payload]);
  assert.ok(verify(null, message, key, Buffer.from(signature.sig, 'base64url')));
  const hash = createHash('sha256').update(Buffer.from(signer.publicKey, 'base64url')).digest('hex').toUpperCase();
  assert.ok(page.includes(hash.match(/.{8}/g).join(' ')));
  const link = new URL(page.match(/href="(superxd-manga:\/\/add-repo\?[^"]+)"/)[1].replaceAll('&amp;', '&'));
  assert.equal(link.searchParams.get('fingerprint'), hash);
  assert.match(link.searchParams.get('url'), /^https:\/\/.+\/catalog\.json$/);
});

test('单文件门户使用已发布包，内联脚本可编译', () => {
  assert.doesNotMatch(page, /<script[^>]+src=|<link[^>]+stylesheet|\{\{[\w.-]+\}\}|<[a-z][^>]*\son\w+\s*=/i);
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  new Script(scripts[0][1]);
  const avatar = page.match(/<link rel="icon" href="data:image\/png;base64,([^"]+)"/)[1];
  assert.deepEqual(Buffer.from(avatar, 'base64'), readFileSync(new URL('../scripts/portal/icon.png', import.meta.url)));
  const items = JSON.parse(scripts[0][1].match(/const packages = (.+);/)[1]);
  const plugins = JSON.parse(payload).plugins.filter(p => !p.withdrawn);
  assert.equal(items.length, plugins.length);
  assert.doesNotMatch(page, /<symbol id="(?:bun|cat|hipmh?|frog)"/);
  for (const plugin of plugins) {
    const item = items.find(row => row.id === plugin.id);
    for (const field of ['version', 'sha256', 'size', 'url']) assert.equal(item[field], plugin[field]);
    assert.ok(item.network.length && item.ratings.length && item.languages.length);
    const match = item.iconData.match(/^data:image\/(png|webp);base64,([a-zA-Z0-9+/]+=*)$/);
    assert.ok(match, plugin.id);
    const bytes = Buffer.from(match[2], 'base64');
    assert.ok(bytes.length > 0 && bytes.length <= 128 * 1024);
    if (plugin.iconUrl || plugin.iconSha256) {
      const digest = createHash('sha256').update(bytes).digest('hex');
      const path = 'icons/' + digest + '.' + match[1];
      assert.equal(plugin.iconSha256, digest);
      assert.equal(plugin.iconUrl, new URL('../' + path, plugin.url).href);
      assert.deepEqual(readFileSync(new URL('../dist/' + path, import.meta.url)), bytes);
    }
  }
});

test('注册表和教务快照完整内联，教务使用应用内安装', () => {
  const source = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const modules = source('portal_modules.json');
  const education = source('edu_snapshot.json');
  assert.deepEqual(JSON.parse(page.match(/const registry = (.+);/)[1]), modules);
  assert.deepEqual(JSON.parse(page.match(/const snapshots = (.+);/)[1]).edu, education);
  assert.equal(education.plugins.length, 5);
  assert.equal(new Set(education.plugins.flatMap(plugin => plugin.schools.map(school => school.id))).size, 12);
  assert.equal(education.keyId, 'eduplugin-2026-12');
  assert.doesNotMatch(page, /superxd-edu:\/\//i);
});

test('动漫目录使用独立的签名域与下载路径，未签发时原样展示离线快照', () => {
  const { anime } = JSON.parse(page.match(/const snapshots = (.+);/)[1]);
  const snapshot = JSON.parse(readFileSync(new URL('../anime_snapshot.json', import.meta.url), 'utf8'));
  if (!existsSync(new URL('../dist/anime/catalog.json', import.meta.url))) {
    assert.deepEqual(anime, snapshot);
    assert.deepEqual(anime.plugins, []);
    assert.ok(!anime.addLink && !anime.fingerprint && !anime.publicKey);
    return;
  }
  const catalog = JSON.parse(read('anime/catalog.json'));
  const signed = Buffer.from(catalog.signed, 'base64url');
  const [signature] = catalog.signatures;
  const [publisher] = catalog.signers;
  assert.equal(signature.keyId, anime.keyId);
  assert.equal(publisher.keyId, anime.keyId);
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publisher.publicKey }, format: 'jwk' });
  const message = Buffer.concat([Buffer.from('SXD1-animeplugin\n'), signed]);
  assert.ok(verify(null, message, key, Buffer.from(signature.sig, 'base64url')));
  const fingerprint = createHash('sha256').update(Buffer.from(publisher.publicKey, 'base64url')).digest('hex').toUpperCase();
  assert.equal(anime.fingerprint, fingerprint);
  const link = new URL(anime.addLink);
  assert.equal(link.protocol, 'superxd-plugins:');
  assert.equal(link.hostname, 'add-repo');
  assert.equal(link.searchParams.get('module'), 'anime');
  assert.equal(link.searchParams.get('fingerprint'), fingerprint);
  const registry = JSON.parse(page.match(/const registry = (.+);/)[1]);
  assert.equal(link.searchParams.get('url'), registry.modules.find(module => module.id === 'anime').catalogUrl);
  const published = JSON.parse(signed);
  assert.equal(anime.publicKey, publisher.publicKey);
  assert.equal(anime.repoId, published.repoId);
  assert.equal(anime.name, published.name ?? published.repoId);
  assert.equal(anime.catalogVersion, published.version);
  const plugins = published.plugins.filter(plugin => !plugin.withdrawn);
  assert.equal(anime.plugins.length, plugins.length);
  for (const plugin of plugins) {
    const item = anime.plugins.find(entry => entry.id === plugin.id);
    assert.equal(item.downloadUrl, plugin.url);
    assert.equal(item.sha256, plugin.sha256);
    assert.equal(item.lang, plugin.lang);
    assert.equal(item.changelog, plugin.changelog ?? '');
    assert.equal(item.description, plugin.summary ?? '');
    if (plugin.iconSha256) {
      const icon = Buffer.from(item.iconData.split(',')[1], 'base64');
      assert.equal(createHash('sha256').update(icon).digest('hex'), plugin.iconSha256);
      const filename = plugin.iconSha256 + '.' + item.iconData.match(/^data:image\/(png|webp);/)[1];
      assert.equal(plugin.iconUrl, new URL('../icons/' + filename, plugin.url).href);
      assert.deepEqual(icon, readFileSync(new URL('../dist/anime/icons/' + filename, import.meta.url)));
    }
    const path = 'anime/plugins/' + plugin.sha256 + '.sxdanime';
    assert.ok(item.downloadUrl.endsWith('/' + path));
    const bytes = readFileSync(new URL('../dist/' + path, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), plugin.sha256);
    assert.equal(bytes.length, item.size);
  }
});

// 在浏览器里运行，只替换系统剪贴板。直接对照内联数据，避免重复维护版本、摘要和网络权限。
const checkDom = async () => {
  const find = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const expect = (condition, label) => { if (!condition) throw new Error(label); };
  const click = selector => find(selector).click();
  const change = (selector, value) => {
    const field = find(selector);
    field.value = value;
    expect(field.value === value, '找不到选项 ' + value);
    field.dispatchEvent(new Event(field.matches('input') ? 'input' : 'change', { bubbles: true }));
  };
  const navigate = async hash => {
    const changed = new Promise(resolve => window.addEventListener('hashchange', resolve, { once: true }));
    location.hash = hash;
    await changed;
  };
  const checkView = (id, section = '') => {
    const current = registry.modules.find(module => module.id === id);
    expect(location.hash === '#' + id + section, '路由错误 ' + location.hash);
    expect(document.title === registry.siteName + ' · ' + current.name, '标题错误 ' + document.title);
    expect(find('#modules [aria-current="page"]').dataset.module === id, '当前模块标记 ' + id);
    const views = all('main [data-view]:not([hidden])');
    expect(views.length === 1 && views[0].dataset.view === id, '视图未正确切换 ' + id);
  };
  let copied;
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { copied = value; } } });
  const checkGuide = (prefix, required) => {
    const tabs = all('#' + prefix + 'developer [role="tab"]');
    expect(tabs.length === 5, '开发步骤数');
    for (const tab of tabs) {
      tab.click();
      const panels = all('#' + prefix + 'developer [role="tabpanel"]:not([hidden])');
      expect(tab.getAttribute('aria-selected') === 'true' && panels.length === 1 &&
        panels[0].id === tab.getAttribute('aria-controls'), '面板切换 ' + tab.textContent);
    }
    const categories = all('#' + prefix + 'prompts .prompt-category');
    expect(categories.length === 6, '提示词分类数');
    for (const category of categories) {
      const prompt = category.querySelector('.prompt');
      prompt.click();
      expect(copied.endsWith(prompt.textContent) && required.every(word => copied.includes(word)), '提示词前缀 ' + prefix);
    }
  };

  checkView('manga');
  expect(find('.brand img').src === find('link[rel="icon"]').href, '头标与站点图标一致');
  await navigate('#catalogue');
  checkView('manga', '/catalogue');
  const initialDark = document.body.classList.contains('dark');
  click('#theme');
  expect(document.body.classList.contains('dark') !== initialDark, '主题切换');
  click('#guide');
  change('#device', 'iOS');
  expect(find('#install').open && find('#instruction').textContent.includes('iOS'), '漫画设备安装说明');
  click('#next');
  expect(find('#install section:not([hidden])').textContent.includes(find('#fp').textContent), '安装指纹');
  click('#prev');
  expect(find('#prev').disabled, '第一步禁用上一步');
  for (let step = 0; step < 3; step++) click('#next');
  expect(!find('#install').open, '完成安装向导');
  change('#sort-by', 'version');
  change('#sort-by', 'size');
  const comic = packages.reduce((first, next) => first.size <= next.size ? first : next);
  expect(find('#packages article').dataset.id === comic.id, '漫画大小排序');
  change('#language', comic.languages[0]);
  change('#rating', comic.ratings[0]);
  change('#query', comic.sha256);
  expect(all('#packages article').length === 1, '漫画搜索与筛选');
  click('#packages [data-detail]');
  expect(find('#details').open && find('#details a[download]').href === comic.url &&
    find('#details').textContent.includes(comic.network[0].origin), '漫画包和权限');
  expect(find('#details img.logo')?.src === comic.iconData, '详情图标');
  click('#details [data-copy]');
  expect(copied === comic.sha256, '漫画完整摘要');
  click('#details .square');
  change('#query', '不存在的图源');
  expect(!find('#empty').hidden, '漫画空结果');
  click('#reset');
  expect(all('#packages article').length === packages.length, '清空漫画筛选');
  for (const item of packages) {
    const article = all('#packages article').find(row => row.dataset.id === item.id);
    const logo = article.querySelector('img.logo');
    expect(logo?.src === item.iconData && logo.alt === '', item.name + '图标与内联数据不符');
    await logo.decode();
    const style = getComputedStyle(logo);
    expect(logo.naturalWidth > 0 && logo.naturalWidth <= 1024 && logo.naturalHeight > 0 &&
      logo.naturalHeight <= 1024 && parseFloat(style.borderRadius) > 0 &&
      parseFloat(style.borderWidth) > 0 && style.objectFit === 'contain', item.name + '图标显示');
  }
  checkGuide('', ['AGENTS.md', 'skills/superxd-manga-source/SKILL.md']);

  const historySize = history.length;
  click('#modules [data-module="edu"]');
  checkView('edu');
  expect(historySize === history.length, '切换模块不增加历史记录');
  expect(!find('[data-view="edu"]').innerHTML.includes(find('#fp').textContent), '教务页不得混入漫画指纹');
  click('#edu-guide');
  expect(find('#edu-install').open && all('#edu-install .steps section').length === 3, '教务安装指南');
  click('#edu-install .square');
  click('[data-view="edu"] .actions [data-copy]');
  expect(copied === snapshots.edu.catalogUrl, '教务官方目录');
  await navigate('#developer');
  checkView('edu', '/developer');
  await navigate('#ai');
  checkView('edu', '/ai');
  click('#shortcuts a[href="#edu/catalogue"]');
  checkView('edu', '/catalogue');
  const rows = () => all('#edu-packages article');
  expect(rows().length === 5 && all('#edu-packages .school').length === 12, '教务目录覆盖数');
  for (const [query, system, school] of [
    ['湘大', '新正方教务适配', '湘潭大学'], ['xtdx', '新正方教务适配', '湘潭大学'],
    ['HNCJZDX', '新正方教务适配', '河南财经政法大学'], ['重城职', '超星教务', '重庆城市职业学院'],
  ]) {
    change('#edu-query', query);
    expect(rows().length === 1 && rows()[0].textContent.includes(system) &&
      find('#edu-packages .school.hit')?.textContent === school, '高校检索和高亮 ' + query);
  }
  change('#edu-feature', 'custom');
  expect(!find('#edu-empty').hidden && !rows().length, '搜索与自填地址叠加');
  click('#edu-reset');
  const plugins = snapshots.edu.plugins;
  for (const feature of ['bells', 'captcha', 'custom']) {
    change('#edu-feature', feature);
    const filtered = plugins.filter(plugin => feature === 'custom' ? plugin.customAddress : plugin.capabilities.includes(feature));
    expect(rows().length === filtered.length && filtered.every(plugin => rows().some(row => row.dataset.id === plugin.id)), '特性筛选 ' + feature);
  }
  change('#edu-feature', '');
  change('#edu-sort', 'size');
  expect(rows()[0].dataset.id === [...plugins].sort((left, right) => left.size - right.size)[0].id, '教务大小排序');
  for (const plugin of plugins) {
    change('#edu-system', plugin.system);
    expect(rows().length === 1 && rows()[0].dataset.id === plugin.id, '教务系统筛选 ' + plugin.system);
    click('#edu-packages [data-copy]');
    expect(copied === plugin.sha256, '教务完整摘要');
    click('#edu-packages [data-detail]');
    const details = find('#details');
    expect(details.open && details.textContent.includes(plugin.description) &&
      details.textContent.includes(plugin.sha256) && details.textContent.includes('$school') &&
      plugin.network.every(rule => details.textContent.includes(rule.origin + rule.pathPrefix)), '教务详情和权限 ' + plugin.id);
    expect(plugin.schools.every(school => details.textContent.includes(school.origin)) &&
      !find('#details a[href^="http:"]'), '教务地址仅为文本');
    expect(find('#details a[download]').href === plugin.downloadUrl &&
      all('#details a').some(link => link.href === plugin.sourceUrl), '教务包和源码');
    click('#details .square');
  }
  checkGuide('edu-', ['superxd-edu-plugins', 'template/', 'types/edu_plugin.d.ts', '合成样本']);
  click('#modules [data-module="anime"]');
  checkView('anime');
  const anime = snapshots.anime;
  const animeModule = registry.modules.find(module => module.id === 'anime');
  expect(find('#anime-description').textContent === anime.description, '动漫简介');
  expect(find('#anime-source').href === anime.example.sourceUrl && find('#anime-docs').href === animeModule.docsUrl, '动漫示例与文档');
  expect(find('#anime-compatibility').href === animeModule.repoUrl + '/blob/main/anime/kazumi.md', '规则兼容记录');
  click('#anime-import');
  checkView('anime', '/install');
  for (const term of ['Kazumi JSON Level 10', '从文件导入', 'kazumi://', '粘贴', '默认停用', '.sxdanime', 'superxd-plugins://add-repo?module=anime&', '公钥指纹']) {
    expect(find('#anime-install').textContent.includes(term), '安装指南缺少 ' + term);
  }
  click('[data-view="anime"] a[href="#anime/developer"]');
  checkView('anime', '/developer');
  click('#shortcuts a[href="#anime/install"]');
  checkView('anime', '/install');
  click('#shortcuts a[href="#anime/catalogue"]');
  checkView('anime', '/catalogue');
  expect(all('#anime-packages article').length === anime.plugins.length, '动漫包数量');
  if (!anime.catalogVersion) {
    expect(find('#anime-trust').hidden && find('#anime-repository').hidden && find('#anime-add').hidden && !find('#anime-add[href]') &&
      !find('[data-view="anime"] a[download], #anime-catalog-link[href]'), '离线快照不提供未签发的目录或包');
    expect(find('#anime-empty').textContent.includes('尚未签发'), '动漫快照提示');
  } else {
    expect(!find('#anime-trust').hidden && !find('#anime-repository').hidden, '签名仓库入口');
    expect(!find('#anime-add').hidden && find('#anime-add').href === anime.addLink, '一键添加动漫仓库');
    expect(find('#anime-fingerprint').textContent.replaceAll(' ', '') === anime.fingerprint, '动漫仓库指纹完整显示');
    for (const value of [anime.repoId, anime.keyId, anime.publicKey]) {
      click('#anime-fields [data-copy="' + value + '"]');
      expect(copied === value, '客户端添加页必填字段');
    }
    if (!anime.plugins.length) expect(find('#anime-empty').textContent.includes('没有在架'), '动漫空目录提示');
    click('#anime-copy-fingerprint');
    expect(copied === anime.fingerprint, '动漫公钥指纹');
    click('#anime-copy-catalog');
    expect(copied === animeModule.catalogUrl, '动漫目录地址');
    click('#anime-copy-link');
    expect(copied === anime.addLink, '动漫添加链接');
    for (const plugin of anime.plugins) {
      change('#anime-query', plugin.network[0].origin);
      expect(all('#anime-packages article').some(row => row.dataset.id === plugin.id), '按动漫来源检索');
      change('#anime-query', plugin.sha256);
      expect(all('#anime-packages article').length === 1, '动漫包摘要检索');
      expect(find('#anime-packages .badge').textContent && find('#anime-packages .sub').textContent.includes('HTTPS 来源'), '动漫语言及权限摘要');
      if (plugin.iconData) expect(find('#anime-packages img.logo')?.src === plugin.iconData, '动漫包图标');
      click('#anime-packages [data-detail]');
      const details = find('#details');
      expect(details.open && details.textContent.includes(plugin.sha256) && details.textContent.includes(plugin.changelog) &&
        plugin.network.every(rule => details.textContent.includes(rule.origin + rule.pathPrefix)), '动漫权限');
      expect(find('#details a[download]').href === plugin.downloadUrl, '动漫下载');
      click('#details .square');
    }
  }
  await navigate('#ecosystem');
  checkView('ecosystem');
  expect(find('#module-cards a[href="#anime"]') && find('#module-cards').textContent.includes('.sxdnovel'), '动漫与小说规划');
  click('#shortcuts a[href="#ecosystem/security"]');
  checkView('ecosystem', '/security');
  expect(all('#comparison tbody tr').length === 5, '安全对比');
  expect(find('#comparison').textContent.includes('.sxdanime'), '动漫安全对比');
  click('#module-cards a[href="#manga"]');
  checkView('manga');
  for (const [key, position] of [['ArrowRight', 1], ['ArrowLeft', 0], ['End', -1], ['Home', 0]]) {
    find('#modules [aria-current]').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    checkView(registry.modules.at(position).id);
  }
};

// 只增强回环服务中的响应，不修改 dist，不需要 WebDriver 或外部 npm 依赖。
test('Firefox DOM 回放模块路由、安装、权限、检索、开发指南和提示词', async () => {
  const profile = mkdtempSync(fileURLToPath(new URL('./.firefox-', import.meta.url)));
  const server = createServer();
  const script = '<script>const report = body => fetch("/result", {method:"POST", body}); (' +
    checkDom.toString() + ')().then(() => report("ok"), error => report(error + "\\n" + error.stack));</script>';
  const result = new Promise(resolve => {
    server.on('request', (request, response) => {
      if (request.method === 'GET' && request.url === '/') {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'");
        response.end(page.replace('</body>', () => script + '</body>'));
      } else if (request.method === 'POST' && request.url === '/result') {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', chunk => { if (body.length < 8192) body += chunk; });
        request.on('end', () => { response.end(); resolve(body); });
      } else response.writeHead(404).end();
    });
  });
  let browser, closed, timeout;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = 'http://127.0.0.1:' + server.address().port + '/';
    browser = spawn('firefox', ['--no-remote', '--headless', '--profile', profile, address], {
      env: { ...process.env, HOME: profile, TMPDIR: profile, XDG_CACHE_HOME: profile },
      stdio: 'ignore',
    });
    closed = once(browser, 'close').catch(error => {
      if (error.code === 'ENOENT') throw new Error('门户 DOM 回放需要 Firefox，请确认 firefox 命令可用。', { cause: error });
      throw error;
    });
    timeout = setTimeout(() => browser.kill('SIGKILL'), 30000);
    const status = await Promise.race([result, closed.then(([code, signal]) => 'Firefox 提前退出或超时 ' + (signal ?? code))]);
    assert.equal(status, 'ok', status);
  } finally {
    server.close();
    server.closeAllConnections();
    if (browser?.kill()) await closed;
    clearTimeout(timeout);
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
