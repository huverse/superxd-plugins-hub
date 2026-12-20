# SuperXD 第三方中文漫画扩展仓库（独立外部仓库）

本仓库独立于 SuperXD 主仓，使用 SuperXD 第三方 Ed25519 签名目录格式（`SXD1-mangaplugin`）分发跨端 `.sxdmanga` 扩展包（Android / iOS / HarmonyOS 通用）。

## 当前包含扩展（均已通过 QuickJS 沙箱离线回放 + 真机实网验收）
- `community.zh.copymanga`（**拷贝漫画**）：支持热门、最新、搜索、多维度筛选（地区/题材/排序/搜索类型）、多线路切换（5 条 API 线路）、分辨率切换（1500/1200/800）、分组章节（默认/单行本/番外映射至 `scanlator`）、`words` 页序重排与远端高清封面。
- `community.zh.baozimanhua`（**包子漫画**）：支持热门（含题材/地区/状态筛选）、最新、搜索、详情、完整章节列表、高清整话看图与无 403 封面图床自动切换（多线路主站/章节解析/图床可选）。

## 一键构建与签发
私钥默认存放在仓库外的 `~/.local/share/superxd-manga-repo/repo.pem`（**切勿提交私钥到 Git**）：

```bash
chmod +x scripts/build.sh
# 首次签发（或更换域名时传 MANGA_BASE_URL + MANGA_FIRST=1）
MANGA_BASE_URL="https://<你的域名或Pages地址>" MANGA_FIRST=1 bash scripts/build.sh
```

构建产物全部生成在 `dist/`：
- `dist/catalog.json`：Ed25519 签名扩展目录
- `dist/plugins/<sha256>.sxdmanga`：确定性扩展包
- `dist/index.html`：带「一键添加到 SuperXD（`superxd-manga://add-repo?...`）」按钮与 SHA-256 指纹的静态主页

## 部署到静态 HTTPS（任选其一）
- **GitHub Pages**：将 `dist/` 发布到任意独立仓库的 `gh-pages` 分支或 `docs/`，开启 HTTPS 即可；
- **Cloudflare Pages / Netlify / Vercel / 个人 HTTPS 服务器**：直接托管 `dist/` 目录，无需后端。

## 在 SuperXD 内添加
1. 浏览器打开你部署好的 `index.html`，点击 **「一键添加到 SuperXD」**（或在「漫画 › 浏览 › 扩展 › 添加签名仓库」粘贴 `https://<你的地址>/catalog.json`）；
2. 核对弹窗显示的 **Ed25519 公钥指纹（SHA-256）**，点击「信任并添加」；
3. 在「可安装」列表中点击 **拷贝漫画 / 包子漫画 → 安装 → 启用**，即可搜书、看封面、筛选章节并阅读！
