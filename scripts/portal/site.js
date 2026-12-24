(() => {
  'use strict';
  const list = packages;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const text = value => String(value == null ? '' : value);
  const ratingName = { everyone: '全年龄', teen: '青少年', mature: '成熟', adults: '成人' };
  const languageName = { zh: '中文', 'zh-cn': '简体中文', 'zh-tw': '繁体中文', en: 'English', ja: '日本語', ko: '한국어' };
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${esc(name)}"></use></svg>`;
  const toast = message => {
    const element = $('#toast');
    (document.querySelector('dialog[open]') || document.body).appendChild(element);
    clearTimeout(toast.hide);
    element.textContent = message;
    element.hidden = false;
    requestAnimationFrame(() => element.classList.add('show'));
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => {
      element.classList.remove('show');
      toast.hide = setTimeout(() => { element.hidden = true; }, 230);
    }, 2300);
  };
  const copy = async value => {
    const result = text(value);
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(result);
      else {
        const input = document.createElement('textarea');
        input.value = result; input.setAttribute('readonly', ''); input.style.position = 'fixed'; input.style.opacity = '0';
        (document.querySelector('dialog[open]') || document.body).appendChild(input);
        try {
          input.select();
          if (!document.execCommand('copy')) throw new Error('复制失败');
        } finally {
          input.remove();
        }
      }
      toast('已复制到剪贴板');
    } catch (_) { toast('复制失败，请手动选择文本'); }
  };
  document.addEventListener('click', event => {
    const target = event.target.closest('[data-copy]');
    if (target) { event.preventDefault(); copy(target.dataset.copy); }
  });

  $('.brand img').src = $('link[rel="icon"]').href;
  const themeKey = 'superxd-manga-portal-theme';
  const setTheme = mode => {
    document.body.classList.toggle('dark', mode === 'dark');
    try { localStorage.setItem(themeKey, mode); } catch (_) { /* 隐私模式不持久化 */ }
  };
  let theme = 'light';
  try { theme = localStorage.getItem(themeKey) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); } catch (_) { /* ignore */ }
  setTheme(theme);
  $('#theme')?.addEventListener('click', () => setTheme(document.body.classList.contains('dark') ? 'light' : 'dark'));

  const bytes = size => {
    const n = Number(size) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n >= 100 * 1024 ? 0 : 1)} KiB`;
    return `${(n / 1024 / 1024).toFixed(2)} MiB`;
  };
  // SemVer 的构建标签不参与排序，同版本正式版排在预发布版之前。
  const compareVersion = (left, right) => {
    const [a, b] = [left, right].map(v => v.split('+')[0].replace('-', '.').split('.'));
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] === b[i]) continue;
      if (a[i] === undefined) return i === 3 ? 1 : -1;
      if (b[i] === undefined) return i === 3 ? -1 : 1;
      const an = /^[0-9]+$/.test(a[i]), bn = /^[0-9]+$/.test(b[i]);
      if (an !== bn) return an ? -1 : 1;
      if (an && a[i].length !== b[i].length) return a[i].length - b[i].length;
      return a[i] < b[i] ? -1 : 1;
    }
    return 0;
  };
  const keyFor = item => [
    item.name, item.id, item.sha256, ...item.languages, ...item.ratings,
    ...item.languages.map(code => languageName[code]), ...item.ratings.map(code => ratingName[code])
  ].join(' ').toLowerCase();
  const packageUrl = item => item.url || `plugins/${encodeURIComponent(item.sha256)}.sxdmanga`;
  const catalogRows = $('#packages');
  const empty = $('#empty');
  const count = $('#count');
  const language = $('#language');
  const rating = $('#rating');
  const query = $('#query');
  const sortBy = $('#sort-by');

  const uniqueValues = key => [...new Set(list.flatMap(item => Array.isArray(item[key]) ? item[key] : []))].filter(Boolean).sort((a, b) => text(a).localeCompare(text(b), 'zh-CN'));
  uniqueValues('languages').forEach(value => language?.insertAdjacentHTML('beforeend', `<option value="${esc(value)}">${esc(languageName[value] || value)}</option>`));
  uniqueValues('ratings').forEach(value => rating?.insertAdjacentHTML('beforeend', `<option value="${esc(value)}">${esc(ratingName[value] || value)}</option>`));

  const packageLogo = (item, fallback = 'book') => item.iconData
    ? `<img class="logo" width="43" height="43" src="${esc(item.iconData)}" alt="">`
    : `<svg class="logo icon" aria-hidden="true"><use href="#${esc(fallback)}"></use></svg>`;
  const row = item => {
    const lang = (item.languages || []).map(value => `<span class="badge">${esc(languageName[value] || value)}</span>`).join('');
    const rates = (item.ratings || []).map(value => `<span class="badge rating">${esc(ratingName[value] || value)}</span>`).join('');
    const shortHash = text(item.sha256).slice(0, 12) + (text(item.sha256).length > 12 ? '…' : '');
    return `<article class="row" data-id="${esc(item.id)}">
      <div class="identity">${packageLogo(item)}<div><strong>${esc(item.name)}</strong><span class="sub">${esc(item.id)}</span></div></div>
      <div class="badges">${lang}${rates}</div>
      <div class="version">v${esc(item.version)}</div>
      <div class="size">${esc(bytes(item.size))}</div>
      <button type="button" class="checksum" data-copy="${esc(item.sha256)}" title="复制完整 SHA-256"><code>${esc(shortHash)}</code>${icon('copy')}</button>
      <div class="operation"><button class="btn" type="button" data-detail="${esc(item.id)}">${icon('book')}详情与权限</button><a class="btn" href="${esc(packageUrl(item))}" download>${icon('download')}下载包</a></div>
    </article>`;
  };
  const draw = () => {
    const needle = text(query?.value).trim().toLocaleLowerCase();
    const lang = language?.value || '', rate = rating?.value || '';
    let rows = list.filter(item => (!lang || (item.languages || []).includes(lang)) && (!rate || (item.ratings || []).includes(rate)) && (!needle || keyFor(item).includes(needle)));
    const sort = sortBy?.value || 'name';
    rows = rows.sort((a, b) => sort === 'version' ? compareVersion(b.version, a.version) : sort === 'size' ? Number(a.size || 0) - Number(b.size || 0) : text(a.name).localeCompare(text(b.name), 'zh-CN', { numeric: true }));
    if (catalogRows) catalogRows.innerHTML = rows.map(row).join('');
    if (count) count.textContent = `${rows.length} 个`;
    if (empty) empty.hidden = rows.length > 0;
  };
  $('#controls').addEventListener('submit', event => event.preventDefault());
  query.addEventListener('input', draw);
  [language, rating, sortBy].forEach(element => element.addEventListener('change', draw));
  $('#reset')?.addEventListener('click', () => { if (query) query.value = ''; if (language) language.value = ''; if (rating) rating.value = ''; draw(); });
  draw();

  const detailsDialog = $('#details');
  const detailTitle = $('#detail-title');
  const detailBody = $('#detail-body');
  const networkMarkup = (network, defaultPurpose = 'metadata') => (Array.isArray(network) && network.length ? network : []).map(rule => {
    const headers = Array.isArray(rule.allowedHeaders) && rule.allowedHeaders.length ? '允许请求头 ' + rule.allowedHeaders.join(', ') : '无额外请求头';
    const methods = Array.isArray(rule.methods) ? rule.methods.join(', ') : '';
    return `<div class="network-entry"><code>${esc(rule.origin || '')}${esc(rule.pathPrefix || '/')}</code><small>${esc(rule.purpose || defaultPurpose)} · ${esc(methods)} · ${esc(headers)}${rule.includeSubdomains ? ' · 含子域名' : ''}</small></div>`;
  }).join('') || '<p>目录未提供网络权限明细。</p>';
  const hashField = item => `<button class="copy-field" type="button" data-copy="${esc(item.sha256)}">${esc(item.sha256)}${icon('copy')}</button>`;
  const openDetails = (item, content) => {
    detailTitle.textContent = `${item.name} · v${item.version}`;
    detailBody.innerHTML = content;
    detailsDialog.showModal();
    detailsDialog.scrollTop = 0;
  };
  const showDetails = id => {
    const item = list.find(candidate => candidate.id === id);
    if (!item) return;
    const preview = item.notesVersion && item.notesVersion !== item.version
      ? ` · 源码 v${esc(item.notesVersion)}（尚未发布）` : '';
    openDetails(item, `<div class="detail-meta">${packageLogo(item)}${(item.languages || []).map(value => `<span class="badge">${esc(languageName[value] || value)}</span>`).join('')}${(item.ratings || []).map(value => `<span class="badge rating">${esc(ratingName[value] || value)}</span>`).join('')}<span class="badge">${esc(bytes(item.size))}</span></div>
      <h3>图源简介 · Info</h3><p>${esc(item.summary || '此扩展未提供摘要。')}</p>
      <h3>更新记录 · Update${preview}</h3><p>${esc(item.changelog || '此扩展未提供更新说明。')}</p>
      <h3>声明的网络域名与请求头</h3><div class="network">${networkMarkup(item.network)}</div>
      <h3>完整 SHA-256</h3>${hashField(item)}
      <div class="detail-download"><a class="btn primary" href="${esc(packageUrl(item))}" download>${icon('download')}下载 .sxdmanga</a></div>`);
  };
  catalogRows?.addEventListener('click', event => { const button = event.target.closest('[data-detail]'); if (button) showDetails(button.dataset.detail); });

  const education = snapshots.edu;
  const adapters = education.plugins;
  const schoolsCount = items => new Set(items.flatMap(item => item.schools.map(school => school.id))).size;
  const customCount = adapters.filter(item => item.customAddress).length;
  const abilityNames = {password:'密码登录', captcha:'验证码', profile:'身份', terms:'学期', schedule:'课表', bells:'作息', grades:'成绩'};
  const abilities = item => item.capabilities.map(key => `<span>${esc(abilityNames[key])}</span>`).join('');
  const systemBadges = item => `<div class="badges"><span class="badge">${esc(item.systemName)}</span>${item.customAddress ? '<span class="badge custom">支持自填地址</span>' : ''}</div>`;
  const sourceLink = item => `<a class="source" href="${esc(item.sourceUrl)}" target="_blank" rel="noopener">源码 ↗</a>`;
  const downloadLink = (item, label) => item.downloadUrl
    ? `<a class="btn" href="${esc(item.downloadUrl)}" download>${icon('download')}${esc(label)}</a>` : '';
  const packageInfo = item => `<div class="package-info">
    <span class="version">v${esc(item.version)}</span> <span class="size">${item.size == null ? '' : bytes(item.size)}</span>
    ${item.sha256 ? `<button class="checksum" data-copy="${esc(item.sha256)}" title="复制完整 SHA-256"><code>${esc(item.sha256.slice(0, 12))}…</code>${icon('copy')}</button>` : '<span class="sub">暂无发布信息</span>'}
  </div>`;
  const schoolMatches = (school, needle) => [school.name, school.id, school.initials, ...school.aliases]
    .some(value => text(value).toLowerCase().includes(needle));
  const schoolRow = (item, needle) => {
    const schools = item.schools.map(school =>
      `<span class="school${needle && schoolMatches(school, needle) ? ' hit' : ''}">${esc(school.name)}</span>`
    ).join('');
    return `<article class="edu-row" data-id="${esc(item.id)}">
      <div class="adapter"><strong>${esc(item.name)}</strong><span class="sub">${esc(item.id)}</span>${systemBadges(item)}</div>
      <div><div class="schools">${schools}</div><div class="abilities">${abilities(item)}</div></div>
      ${packageInfo(item)}
      <div class="operation"><button class="btn" data-detail="${esc(item.id)}">${icon('book')}详情与权限</button>${downloadLink(item, '下载包')}${sourceLink(item)}</div>
    </article>`;
  };
  $('#edu-key').textContent = education.keyId ? `Key ID: ${education.keyId}` : '离线清单 · 未同步签名目录';
  $('#edu-coverage').textContent = `${adapters.length} 套适配器 · 覆盖 ${schoolsCount(adapters)} 所高校（含 ${customCount} 套支持自填教务地址）· ${education.builtinSystems.join('、')}`;
  $('#edu-version').textContent = education.catalogVersion
    ? `SuperXD 官方教务目录 · v${education.catalogVersion} · ${education.publishedAt.slice(0, 10)} UTC`
    : '教务插件 · 离线清单';
  const eduForm = $('#edu-controls');
  const eduSystem = $('#edu-system');
  const eduFeature = $('#edu-feature');
  const eduSort = $('#edu-sort');
  const eduQuery = $('#edu-query');
  const systems = new Map(adapters.map(item => [item.system, item.systemName]));
  for (const [system, label] of systems) eduSystem.add(new Option(label, system));
  const drawEducation = () => {
    const needle = eduQuery.value.trim().toLowerCase();
    const feature = eduFeature.value;
    const rows = adapters.filter(item => {
      if (eduSystem.value && item.system !== eduSystem.value) return false;
      if (feature === 'custom' ? !item.customAddress : feature && !item.capabilities.includes(feature)) return false;
      return !needle || [item.name, item.system, item.systemName, item.id, item.sha256].join(' ').toLowerCase().includes(needle)
        || item.schools.some(school => schoolMatches(school, needle));
    });
    rows.sort((left, right) => {
      if (eduSort.value === 'name') return left.name.localeCompare(right.name, 'zh-CN');
      if (eduSort.value === 'size') return (left.size ?? Infinity) - (right.size ?? Infinity);
      return right.schools.length - left.schools.length;
    });
    $('#edu-packages').innerHTML = rows.map(item => schoolRow(item, needle)).join('');
    $('#edu-count').textContent = `${rows.length} 套 · ${schoolsCount(rows)} 校`;
    $('#edu-empty').hidden = rows.length !== 0;
  };
  eduForm.addEventListener('submit', event => event.preventDefault());
  eduQuery.addEventListener('input', drawEducation);
  [eduSystem, eduFeature, eduSort].forEach(select => select.addEventListener('change', drawEducation));
  $('#edu-reset').addEventListener('click', () => { eduForm.reset(); drawEducation(); eduQuery.focus(); });
  drawEducation();

  const eduDetails = item => {
    const schools = item.schools.map(school => `<div class="network-entry"><strong>${esc(school.name)}</strong>
      <small>${esc([...school.aliases, school.initials].filter(Boolean).join(' · '))}</small>
      <code>${esc(school.origin)}</code></div>`).join('');
    const rules = item.network.map(rule => `<div class="network-entry"><code>${esc(rule.origin)}${esc(rule.pathPrefix)}</code>
      <small>${esc(rule.methods.join(' / '))} · ${esc(rule.purposes.map(purpose => purpose === 'auth' ? '认证' : '查询').join(' / '))}</small></div>`).join('');
    return `${systemBadges(item)}<p>${esc(item.description)}</p>
      <h3>支持高校与教务地址</h3><div class="network">${schools}</div>
      ${item.customAddress ? `<p>自填地址示例 <code>${esc(item.addressExample)}</code></p>` : ''}
      <h3>插件能力</h3><div class="abilities">${abilities(item)}</div>
      <h3>网络白名单</h3><p><code>$school</code> 指向所选高校的教务地址。</p><div class="network">${rules}</div>
      <h3>发布信息</h3><p>最低 App 构建号 ${esc(item.minAppBuild)} · 许可证 ${esc(item.license)} · 维护者 ${esc(item.maintainers.map(person => person.name).join('、'))}</p>
      <h3>完整 SHA-256</h3>${item.sha256 ? hashField(item) : '<p>离线清单未包含包摘要和下载地址。</p>'}
      <div class="detail-download">${downloadLink(item, '下载 .sxdedu')}${sourceLink(item)}</div>`;
  };
  $('#edu-packages').addEventListener('click', event => {
    const button = event.target.closest('[data-detail]');
    if (!button) return;
    const item = adapters.find(adapter => adapter.id === button.dataset.detail);
    openDetails(item, eduDetails(item));
  });
  $('#edu-guide').addEventListener('click', () => $('#edu-install').showModal());

  $$('dialog').forEach(dialog => dialog.addEventListener('close', () => {
    const toast = $('#toast', dialog);
    if (toast) {
      toast.hidden = true;
      document.body.appendChild(toast);
    }
  }));
  $$('dialog .dialog-head .square').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
  $$('dialog').forEach(dialog => dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); }));
  $('#guide')?.addEventListener('click', () => { installStep(0); $('#install')?.showModal(); });

  const installSections = $('#install') ? $$('.steps > section', $('#install')) : [];
  const installStepLabel = $('#step');
  let installIndex = 0;
  const installWords = {
    Android: 'Android 用户可点击「一键添加」，或在 SuperXD 的扩展仓库中粘贴地址。系统会把链接交给 SuperXD 应用。',
    iOS: 'iOS 用户请在 Safari 中打开本页并点击「一键添加」。如果未跳转，请复制仓库地址到 SuperXD 的扩展仓库页面。',
    HarmonyOS: 'HarmonyOS 用户可在系统浏览器点击「一键添加」，或从 SuperXD 的扩展仓库手动添加地址。'
  };
  const installStep = value => {
    installIndex = Math.max(0, Math.min(installSections.length - 1, value));
    installSections.forEach((section, index) => { section.hidden = index !== installIndex; });
    if (installStepLabel) installStepLabel.textContent = `${installIndex + 1} / ${installSections.length}`;
    const instruction = $('#instruction');
    if (instruction) instruction.textContent = installWords[$('#device')?.value || 'Android'];
    const prev = $('#prev'), next = $('#next');
    if (prev) prev.disabled = installIndex === 0;
    if (next) next.textContent = installIndex === installSections.length - 1 ? '完成' : '下一步';
  };
  $('#device')?.addEventListener('change', () => installStep(installIndex));
  $('#prev')?.addEventListener('click', () => installStep(installIndex - 1));
  $('#next')?.addEventListener('click', () => installIndex === installSections.length - 1 ? $('#install')?.close() : installStep(installIndex + 1));

  const keyIndex = (event, index, length) => {
    const next = {ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: length - 1}[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    return (next + length) % length;
  };
  $$('.guide').forEach((guide, group) => {
    const tabs = $$('[role="tab"]', guide);
    const panels = $$('[role="tabpanel"]', guide);
    const selectTab = index => tabs.forEach((tab, position) => {
      const selected = position === index;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panels[position].hidden = !selected;
    });
    tabs.forEach((tab, index) => {
      tab.id = `tab-${group}-${index}`;
      panels[index].id = `panel-${group}-${index}`;
      tab.setAttribute('aria-controls', panels[index].id);
      panels[index].setAttribute('aria-labelledby', tab.id);
      tab.addEventListener('click', () => selectTab(index));
      tab.addEventListener('keydown', event => {
        const target = keyIndex(event, index, tabs.length);
        if (target === undefined) return;
        selectTab(target);
        tabs[target].focus();
      });
    });
    selectTab(0);
  });
  const promptGroups = [
    ['新增图源', 'book', ['请在本仓库新增【网站】的 SuperXD .sxdmanga 图源。先确认公开可访问且无需绕过登录或验证码，按现有 SDK 实现 manifest.json、index.js、LICENSE、官方图标 icon.png 或 icon.webp、changelog.md 和 samples/suite.json，完成离线回放后报告证据。', '把【网站】接入为中文图源，支持 popular、latest、search、filters、details、chapters、pages 和 resolveLink。网络权限仅列实际 HTTPS 路径，请给出兼容当前 Engine 与 Engine v2 的实现和样本。']],
    ['修复图源', 'shield', ['检查【图源 ID】从列表、搜索到图片的失败步骤。先用 samples/suite.json 重现，再修复最小范围，补一个回归场景和 node --check 结果，禁止把真实凭据写入脚本。', '【作品链接】从搜索能打开但从书架失败。核对 SAFE_KEY、旧收藏键、章节分页和图片去重，给出修复依据并离线复验。']],
    ['增强功能', 'stars', ['给【图源 ID】添加【筛选或偏好】。为每个 option 提供自然中文 optionLabels 和 hint，保留旧默认值，确认 network、游标和 continuation 预算后补离线场景。', '为【图源 ID】增加 resolveLink 粘贴网址直达作品。只接受清单白名单域名、拒绝凭据和冒充域名，验证 SAFE_KEY，并让旧 Engine 的其他入口完全不变。']],
    ['反爬与过盾', 'shield', ['【网站】出现 Cloudflare 或人工验证。请先确认站点是否允许访问，优先 NeedInteraction 和受限 WebView 桥接，不执行、解码或规避混淆脚本，也不保存会话凭据。无法稳定读取图片时请明确跳过。']],
    ['离线与实网测试', 'code', ['完成【图源 ID】后运行 scripts/check_structure.py 和 samples/suite.json 的离线回放，逐条核对请求、响应、游标、章节、页序与请求头。只有明确授权时才用 --live，报告未验证项。']],
    ['提交 PR', 'arrow', ['准备【图源 ID】的 PR 检查清单，涵盖结构检查、JSON/语法检查、离线套件、权限最小化、changelog 的 > Info 与 > Update、版本与稳定 ID 兼容性。不要提交私钥、.pem、.key、真实凭据或未授权内容。']]
  ];
  const renderPrompts = (promptHost, groups, prefix) => {
    promptHost.innerHTML = `<div class="prompt-grid">${groups.map(([title, symbol, prompts]) => `<section class="prompt-category"><h3>${esc(title)}${icon(symbol)}</h3><div class="prompt-list">${prompts.map(prompt => `<button type="button" class="prompt" data-prompt="${esc(prompt)}">${esc(prompt)}</button>`).join('')}</div></section>`).join('')}</div>`;
    promptHost.addEventListener('click', event => {
      const button = event.target.closest('[data-prompt]');
      if (button) copy(prefix + button.dataset.prompt);
    });
  };
  renderPrompts($('#prompts'), promptGroups, '先读 AGENTS.md 和 skills/superxd-manga-source/SKILL.md。目标是 SuperXD 的 .sxdmanga 扩展。');
  renderPrompts($('#edu-prompts'), eduPrompts.groups, eduPrompts.prefix);

  const modules = registry.modules;
  const defaultModule = modules.find(module => module.default);
  const activeModules = modules.filter(module => module.status === 'active');
  const overview = modules.find(module => module.status === 'overview');
  const animeModule = modules.find(module => module.id === 'anime');
  const anime = snapshots.anime;
  $('#anime-description').textContent = anime.description;
  $('#anime-example').textContent = anime.example.name;
  $('#anime-example-description').textContent = anime.example.description;
  $('#anime-source').href = anime.example.sourceUrl;
  $('#anime-docs').href = animeModule.docsUrl;
  $('#anime-compatibility').href = animeModule.repoUrl + '/blob/main/anime/kazumi.md';
  // 仅签发态提供仓库操作。示例始终展示源码，不计入可安装包数量。
  if (anime.catalogVersion) {
    $('#anime-add').href = anime.addLink;
    $('#anime-add').hidden = false;
    $('#anime-import').classList.remove('primary');
    $('#anime-trust').hidden = false;
    $('#anime-fingerprint').textContent = anime.fingerprint.match(/.{8}/g).join(' ');
    $('#anime-copy-fingerprint').dataset.copy = anime.fingerprint;
    // 添加链接只携带目录和指纹，客户端还需手动填写第三方仓库身份。
    $('#anime-fields').innerHTML = [
      ['仓库 ID', anime.repoId], ['密钥 ID', anime.keyId], ['Ed25519 公钥', anime.publicKey],
    ].map(([label, value]) => `<button type="button" class="copy-field" title="复制${label}" data-copy="${esc(value)}">
      <strong>${label}</strong><code>${esc(value)}</code>${icon('copy')}</button>`).join('');
    $('#anime-repository').hidden = false;
    $('#anime-copy-catalog').dataset.copy = animeModule.catalogUrl;
    $('#anime-copy-link').dataset.copy = anime.addLink;
    $('#anime-catalog-link').hidden = false;
    $('#anime-catalog-link').href = animeModule.catalogUrl;
    $('#anime-version').textContent = `${anime.name} v${anime.catalogVersion} · ${anime.publishedAt.slice(0, 10)} UTC · Key ID ${anime.keyId}`;
  } else {
    $('#anime-version').textContent = '动漫扩展 · 离线快照';
  }
  const animeQuery = $('#anime-query');
  const animePackages = $('#anime-packages');
  const animeLanguage = item => languageName[item.lang.toLowerCase()] ?? item.lang;
  const animeBadges = item => `<span class="badge">${esc(animeLanguage(item))}</span>
      <span class="badge rating">${esc(ratingName[item.maxContentRating])}</span>`;
  const animePermissions = network => {
    const origins = new Set(network.map(rule => rule.origin));
    const methods = new Set(network.flatMap(rule => rule.methods));
    return `${origins.size} 个 HTTPS 来源${network.some(rule => rule.includeSubdomains) ? '（含子域名）' : ''} · ${[...methods].join(' / ')}`;
  };
  const animeDetails = item => `<div class="detail-meta">${packageLogo(item, 'play')}${animeBadges(item)}
      <span class="badge">最低构建号 ${esc(item.minAppBuild)}</span></div>
    <p>${esc(item.description)}</p>
    <h3>更新记录${item.semver ? ' · ' + esc(item.semver) : ''}</h3><p>${esc(item.changelog || '此扩展未提供更新说明。')}</p>
    <h3>扩展能力</h3><p>${esc(item.capabilities.join(' · '))}</p>
    <h3>网络权限</h3><div class="network">${networkMarkup(item.network, 'HTTPS')}</div>
    <h3>完整 SHA-256</h3>${hashField(item)}
    <div class="detail-download">${downloadLink(item, '下载 .sxdanime')}</div>`;
  const drawAnime = () => {
    const needle = animeQuery.value.trim().toLowerCase();
    const items = anime.plugins.filter(item => !needle || [
      item.name, item.id, item.sha256, item.lang, animeLanguage(item), ...item.network.map(rule => rule.origin),
    ].join(' ').toLowerCase().includes(needle));
    animePackages.innerHTML = items.map(item => `<article class="generic-row" data-id="${esc(item.id)}">
      <div class="identity">${packageLogo(item, 'play')}<div>
        <div class="badges"><strong>${esc(item.name)}</strong>${animeBadges(item)}</div>
        <span class="sub">${esc(item.id)} · ${esc(animePermissions(item.network))}</span>
        ${item.description ? `<p>${esc(item.description)}</p>` : ''}
      </div></div>
      ${packageInfo(item)}
      <div class="operation"><button class="btn" data-detail="${esc(item.id)}">${icon('book')}详情与权限</button>${downloadLink(item, '下载包')}</div>
    </article>`).join('');
    $('#anime-count').textContent = anime.catalogVersion ? `${items.length} 个` : '';
    $('#anime-empty').hidden = items.length > 0;
    $('#anime-empty').textContent = !anime.catalogVersion ? '动漫目录尚未签发，可先查看安装指南和离线示例。'
      : anime.plugins.length ? '没有匹配的动漫扩展。' : '目前没有在架的动漫扩展。';
  };
  $('#anime-catalogue .controls').hidden = anime.plugins.length === 0;
  animeQuery.addEventListener('input', drawAnime);
  animePackages.addEventListener('click', event => {
    const button = event.target.closest('[data-detail]');
    if (!button) return;
    const item = anime.plugins.find(plugin => plugin.id === button.dataset.detail);
    openDetails(item, animeDetails(item));
  });
  drawAnime();

  const trust = module => module.trustModel === 'official' ? '官方签名 · 内置公钥' : '第三方签名 · 独立核对指纹';
  const pluginsFor = module => module.id === 'manga' ? packages : snapshots[module.id].plugins;
  const total = module => {
    if (module.status === 'overview') return '';
    const items = pluginsFor(module);
    return module.id === 'edu' ? `${items.length} · ${schoolsCount(items)}校` : String(items.length);
  };

  // 注册表中的其他模块直接使用统一的快照字段和目录视图。
  const addDirectory = module => {
    const view = document.createElement('div');
    view.dataset.view = module.id;
    view.hidden = true;
    view.innerHTML = `<section class="hero compact"><div class="intro">
      <div class="eyebrow"><span></span>${esc(trust(module))}</div><h1>${esc(module.name)}</h1>
      <p>${esc(module.packageExt)} · ${esc(module.installation ?? '请按模块文档核对安装来源和权限。')}</p>
      <div class="actions"><a class="btn primary" href="${esc(module.catalogUrl)}">查看目录 ↗</a>
      <a class="btn" href="${esc(module.repoUrl)}">源码仓库 ↗</a></div></div></section>
      <section class="generic"><div class="bar"><h2>${icon('shelf')}插件目录</h2>
      <label class="controls"><input type="search" aria-label="搜索插件" placeholder="搜索名称、ID 或摘要"></label></div>
      <div class="glass directory"></div></section>
      <footer><span>${esc(module.name)}</span><a href="${esc(module.docsUrl)}">开发指南 ↗</a></footer>`;
    $('main').appendChild(view);
    const input = $('input', view);
    const drawDirectory = () => {
      const needle = input.value.trim().toLowerCase();
      const items = pluginsFor(module).filter(item => [item.name, item.id, item.sha256].join(' ').toLowerCase().includes(needle));
      $('.directory', view).innerHTML = items.map(item => `<article class="generic-row">
        <div><strong>${esc(item.name)}</strong><span class="sub">${esc(item.id)}</span><p>${esc(item.description)}</p></div>
        ${packageInfo(item)}<div class="operation">${downloadLink(item, '下载包')}${sourceLink(item)}</div>
      </article>`).join('') || '<p class="empty">没有匹配的插件。</p>';
    };
    input.addEventListener('input', drawDirectory);
    drawDirectory();
  };
  const moduleIcon = module => ({manga: 'book', anime: 'play', edu: 'campus'})[module.id] ?? 'grid';
  const moduleCard = module => `<a href="#${esc(module.id)}" class="glass module-card" data-accent="${esc(module.accent)}">
    <h3><span>${icon(moduleIcon(module))}</span>${esc(module.name)}${icon('arrow')}</h3>
    <div><code>${esc(module.packageExt)}</code><strong>${pluginsFor(module).length} 个插件${module.id === 'edu' ? ` · ${schoolsCount(adapters)} 所高校` : ''}</strong></div>
    <p>${esc(trust(module))}</p></a>`;
  $('#module-cards').innerHTML = activeModules.map(moduleCard).join('') +
    (overview.futureModules ?? []).map(card => `<a class="glass module-card future" href="#ecosystem/join">
      <h3><span>${icon('plus')}</span>${esc(card.name)}${icon('arrow')}</h3>
      <strong>可插拔模块注册表</strong><p>${esc(card.description)}</p></a>`).join('');
  const comparisonRows = [
    ['分发信任', module => 'Ed25519 ' + trust(module)],
    ['安装入口', module => module.installation],
    ['网络白名单', module => module.network],
    ['离线回放', module => module.replay],
    ['隐私隔离', module => module.privacy]
  ];
  $('#comparison').innerHTML = `<thead><tr><th scope="col">对比项</th>${activeModules.map(module =>
    `<th scope="col">${esc(module.name)} <code>${esc(module.packageExt)}</code></th>`).join('')}</tr></thead>
    <tbody>${comparisonRows.map(([label, read]) => `<tr><th scope="row">${label}</th>${activeModules.map(module =>
      `<td>${esc(read(module) ?? '参见模块开发指南')}</td>`).join('')}</tr>`).join('')}</tbody>`;
  const viewFor = module => $(`[data-view="${module.id}"]`);
  activeModules.filter(module => !viewFor(module)).forEach(addDirectory);
  const switcher = $('#modules');
  switcher.innerHTML = '<span class="selection" aria-hidden="true"></span>' + modules.map(module =>
    `<a href="#${esc(module.id)}" data-module="${esc(module.id)}">${esc(module.name)}${total(module) ? `<small>${total(module)}</small>` : ''}</a>`
  ).join('');
  const links = $$('a', switcher);
  const indicator = $('.selection', switcher);
  const alignSelection = () => {
    const selected = $('[aria-current]', switcher);
    indicator.style.width = selected.offsetWidth + 'px';
    indicator.style.transform = `translateX(${selected.offsetLeft}px)`;
  };
  const chapters = {catalogue:'目录', developer:'开发指南', ai:'AI 协作'};
  const sectionsFor = module => {
    if (module.status === 'overview') return {overview:'模块总览', security:'安全对比', join:'接入新模块'};
    if (module.id === 'anime') return {catalogue:'目录', install:'安装指南', developer:'离线示例'};
    return module.id === 'manga' || module.id === 'edu' ? chapters : {catalogue:'目录'};
  };
  let current = defaultModule;
  const navigate = (hash, initial = false) => {
    let [id, section] = hash.slice(1).split('/');
    if (Object.hasOwn(chapters, id)) {
      section = id;
      id = Object.hasOwn(sectionsFor(current), section) ? current.id : defaultModule.id;
    }
    current = modules.find(module => module.id === id) ?? defaultModule;
    const sections = sectionsFor(current);
    if (!Object.hasOwn(sections, section)) section = '';
    const canonical = '#' + current.id + (section ? '/' + section : '');
    if (location.hash !== canonical) {
      try { history.replaceState(history.state, '', canonical); }
      catch { location.replace(canonical); }
    }
    $$('dialog[open]').forEach(dialog => dialog.close());
    document.title = `${registry.siteName} · ${current.name}`;
    document.body.dataset.accent = current.accent;
    modules.forEach((module, index) => {
      const selected = module === current;
      viewFor(module).hidden = !selected;
      if (selected) links[index].setAttribute('aria-current', 'page');
      else links[index].removeAttribute('aria-current');
    });
    alignSelection();
    $('#shortcuts').innerHTML = Object.entries(sections).map(([key, title]) =>
      `<a href="#${esc(current.id)}/${key}">${title}</a>`).join('');
    const view = viewFor(current);
    const prefix = current.id === 'edu' || current.id === 'anime' ? current.id + '-' : '';
    const target = section && ($('#' + prefix + section, view) ?? $('.generic', view));
    if (target) target.scrollIntoView({behavior: initial ? 'instant' : 'auto'});
    else window.scrollTo({top:0, behavior:'instant'});
  };
  document.addEventListener('click', event => {
    const anchor = event.target.closest('a[href^="#"]');
    if (!anchor || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(anchor.hash);
  });
  links.forEach((link, index) => link.addEventListener('keydown', event => {
    const next = keyIndex(event, index, links.length);
    if (next === undefined) return;
    navigate(links[next].hash);
    links[next].focus({preventScroll:true});
  }));
  window.addEventListener('hashchange', () => navigate(location.hash));
  navigate(location.hash, true);
  new ResizeObserver(alignSelection).observe(switcher);
  requestAnimationFrame(() => switcher.classList.add('ready'));
})();
