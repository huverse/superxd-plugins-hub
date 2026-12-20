(() => {
  'use strict';
  const list = packages;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const text = value => String(value == null ? '' : value);
  const ratingName = { everyone: '全年龄', teen: '青少年', mature: '成熟', adults: '成人' };
  const languageName = { zh: '中文', 'zh-cn': '简体中文', 'zh-tw': '繁体中文', en: 'English', ja: '日本語', ko: '한국어' };
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"></use></svg>`;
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

  const row = item => {
    const logo = {'community.zh.baozimanhua': 'bun', 'community.zh.copymanga': 'cat'}[item.id] || 'brand';
    const lang = (item.languages || []).map(value => `<span class="badge">${esc(languageName[value] || value)}</span>`).join('');
    const rates = (item.ratings || []).map(value => `<span class="badge rating">${esc(ratingName[value] || value)}</span>`).join('');
    const shortHash = text(item.sha256).slice(0, 12) + (text(item.sha256).length > 12 ? '…' : '');
    return `<article class="row" data-id="${esc(item.id)}">
      <div class="identity"><svg class="logo" aria-hidden="true"><use href="#${logo}"></use></svg><div><strong>${esc(item.name)}</strong><span class="sub">${esc(item.id)}</span></div></div>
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
  const networkMarkup = network => (Array.isArray(network) && network.length ? network : []).map(rule => {
    const headers = Array.isArray(rule.allowedHeaders) && rule.allowedHeaders.length ? '允许请求头 ' + rule.allowedHeaders.join(', ') : '无额外请求头';
    const methods = Array.isArray(rule.methods) ? rule.methods.join(', ') : '';
    return `<div class="network-entry"><code>${esc(rule.origin || '')}${esc(rule.pathPrefix || '/')}</code><small>${esc(rule.purpose || 'metadata')} · ${esc(methods)} · ${esc(headers)}${rule.includeSubdomains ? ' · 含子域名' : ''}</small></div>`;
  }).join('') || '<p>目录未提供网络权限明细。</p>';
  const showDetails = id => {
    const item = list.find(candidate => candidate.id === id);
    if (!item || !detailBody || !detailsDialog) return;
    if (detailTitle) detailTitle.textContent = `${item.name} · v${item.version}`;
    const preview = item.notesVersion && item.notesVersion !== item.version
      ? ` · 源码 v${esc(item.notesVersion)}（尚未发布）` : '';
    detailBody.innerHTML = `<div class="detail-meta">${(item.languages || []).map(value => `<span class="badge">${esc(languageName[value] || value)}</span>`).join('')}${(item.ratings || []).map(value => `<span class="badge rating">${esc(ratingName[value] || value)}</span>`).join('')}<span class="badge">${esc(bytes(item.size))}</span></div>
      <h3>图源简介 · Info</h3><p>${esc(item.summary || '此扩展未提供摘要。')}</p>
      <h3>更新记录 · Update${preview}</h3><p>${esc(item.changelog || '此扩展未提供更新说明。')}</p>
      <h3>声明的网络域名与请求头</h3><div class="network">${networkMarkup(item.network)}</div>
      <h3>完整 SHA-256</h3><button class="copy-field" type="button" data-copy="${esc(item.sha256)}">${esc(item.sha256)}${icon('copy')}</button>
      <div class="detail-download"><a class="btn primary" href="${esc(packageUrl(item))}" download>${icon('download')}下载 .sxdmanga</a></div>`;
    detailsDialog.showModal();
    detailsDialog.scrollTop = 0;
  };
  catalogRows?.addEventListener('click', event => { const button = event.target.closest('[data-detail]'); if (button) showDetails(button.dataset.detail); });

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

  const tabs = $$('#developer [role="tab"]');
  const panels = $$('#developer [role="tabpanel"]');
  const selectTab = index => tabs.forEach((tab, position) => {
    const selected = position === index;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    panels[position].hidden = !selected;
  });
  tabs.forEach((tab, index) => {
    tab.id = 'tab-' + index;
    panels[index].id = 'panel-' + index;
    tab.setAttribute('aria-controls', panels[index].id);
    panels[index].setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', () => selectTab(index));
    tab.addEventListener('keydown', event => {
      const next = {ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = (next + tabs.length) % tabs.length;
      selectTab(target);
      tabs[target].focus();
    });
  });
  selectTab(0);

  const promptGroups = [
    ['新增图源', 'book', ['请在本仓库新增【网站】的 SuperXD .sxdmanga 图源。先确认公开可访问且无需绕过登录或验证码，按现有 SDK 实现 manifest.json、index.js、LICENSE、changelog.md 和 samples/suite.json，完成离线回放后报告证据。', '把【网站】接入为中文图源，支持 popular、latest、search、filters、details、chapters、pages 和 resolveLink。网络权限仅列实际 HTTPS 路径，请给出兼容当前 Engine 与 Engine v2 的实现和样本。']],
    ['修复图源', 'shield', ['检查【图源 ID】从列表、搜索到图片的失败步骤。先用 samples/suite.json 重现，再修复最小范围，补一个回归场景和 node --check 结果，禁止把真实凭据写入脚本。', '【作品链接】从搜索能打开但从书架失败。核对 SAFE_KEY、旧收藏键、章节分页和图片去重，给出修复依据并离线复验。']],
    ['增强功能', 'stars', ['给【图源 ID】添加【筛选或偏好】。为每个 option 提供自然中文 optionLabels 和 hint，保留旧默认值，确认 network、游标和 continuation 预算后补离线场景。', '为【图源 ID】增加 resolveLink 粘贴网址直达作品。只接受清单白名单域名、拒绝凭据和冒充域名，验证 SAFE_KEY，并让旧 Engine 的其他入口完全不变。']],
    ['反爬与过盾', 'shield', ['【网站】出现 Cloudflare 或人工验证。请先确认站点是否允许访问，优先 NeedInteraction 和受限 WebView 桥接，不执行、解码或规避混淆脚本，也不保存 Cookie。无法稳定读取图片时请明确跳过。']],
    ['离线与实网测试', 'code', ['完成【图源 ID】后运行 scripts/check_structure.py 和 samples/suite.json 的离线回放，逐条核对请求、响应、游标、章节、页序与请求头。只有明确授权时才用 --live，报告未验证项。']],
    ['提交 PR', 'arrow', ['准备【图源 ID】的 PR 检查清单，涵盖结构检查、JSON/语法检查、离线套件、权限最小化、changelog 的 > Info 与 > Update、版本与稳定 ID 兼容性。不要提交私钥、.pem、.key、真实 Cookie 或未授权内容。']]
  ];
  const promptHost = $('#prompts');
  if (promptHost) promptHost.innerHTML = `<div class="prompt-grid">${promptGroups.map(([title, symbol, prompts]) => `<section class="prompt-category"><h3>${esc(title)}${icon(symbol)}</h3><div class="prompt-list">${prompts.map(prompt => `<button type="button" class="prompt" data-prompt="${esc(prompt)}">${esc(prompt)}</button>`).join('')}</div></section>`).join('')}</div>`;
  promptHost.addEventListener('click', event => {
    const prompt = event.target.closest('[data-prompt]');
    if (!prompt) return;
    copy('先读 AGENTS.md 和 skills/superxd-manga-source/SKILL.md。目标是 SuperXD 的 .sxdmanga 扩展。' + prompt.dataset.prompt);
  });
})();
