# SuperXD 插件中心

本仓库是独立的外部插件中心。门户可切换漫画扩展、动漫扩展、官方教务插件和插件生态。漫画和动漫分别通过独立的第三方 Ed25519 签名目录分发 `.sxdmanga` 和 `.sxdanime`，教务插件使用 SuperXD 官方签名目录。仓库不包含签名私钥。

## 多模块数据

- [动漫扩展](anime/README.md)提供签名仓库安装和 Kazumi JSON Level 10 导入。参阅[规则兼容记录](anime/kazumi.md)了解实网限制。动漫构建使用 `scripts/build_anime.sh`，发布文件位于 `dist/anime/`。
- `portal_modules.json` 是模块注册表。新增模块时注册包后缀、信任模式、目录和本地快照，门户会自动生成模块切换、生态卡片与通用目录。
- `edu_snapshot.json` 是签入的官方教务快照，当前包含 5 套适配器和 12 所高校。在线刷新会验证官方 Ed25519 目录、包 SHA-256 和包内清单。
- `python3 scripts/sync_edu_snapshot.py` 从只读的 `../superxd-edu-plugins` 刷新快照。`--offline` 只读取本地清单并清空发布字段，适合离线预览。在线刷新需要 Python `cryptography`，门户构建只读取已签入快照，不依赖兄弟仓库。

## 图源源码

全部 14 个正式图源均保持 `apiVersion: 1`，配备真实原站图标、完整中文 `optionLabels` 与严格白名单 `resolveLink`。

- `community.zh.copymanga`，拷贝漫画 — 5 条 API 线路、3 档分辨率、分组章节与筛选
- `community.zh.baozimanhua`，包子漫画 — 3 条主站线路、3 条章节解析线路、3 条封面图床与分组章节
- `community.zh.hipmh`，嬉皮漫畫（含成人内容）— 2 条阅读线路、简繁转换、分类排序与分页章节
- `community.zh.manwayuplus`，漫蛙2Plus（含成人内容）— 6 条 API 线路、5 条图床、声明式 AES-CBC 解密与简繁转换
- `community.zh.tuku`，图库漫画（含成人内容）— 7 榜单、多维分类筛选、桌面布局解析与合卷连写修正
- `community.zh.manhuazhijia`，漫画之家 — 人气榜、最近更新、搜索与题材/地区分类翻页
- `community.zh.komiic`，Komiic（含成人内容）— `komiic.com` / `komiic.cc` 双线路测速、GraphQL 71 分类与连载/单行本分组
- `community.zh.mangadex`，MangaDex — 简繁中文模式、原图/省流切换、内容分级、多维筛选与 MangaDex@Home
- `community.zh.goda`，咕哒漫画 — 5 条主站线路、2 条图片线路测速、30 题材与连载状态筛选
- `community.zh.dumanwu`，读漫屋 — 桌面站/移动站双线路测速、6 榜单 16 分类与纯 JS 整话解析
- `community.zh.mangabz`，Mangabz — 统一支持漫画巴士、X 漫画与 YY 漫画 3 条线路测速，共用书键与按页取图
- `community.zh.dm5`，动漫屋 — `www.dm5.com` / `www.dm5.cn` 双线路测速、分组公开目录与按页取图
- `community.zh.dongman`，咚漫漫画 — 排行榜、本周更新、搜索与公开免费条漫阅读
- `community.zh.manben`，漫本 — 热门、最新、题材与状态筛选、分组目录与按页取图

可下载版本以 `dist/catalog.json` 为准。离线样本验证解析行为，实网可用性需单独检查。

## 仓库目录

- `sources/` 维护可签发的中文图源
- `examples/rest-demo/` 提供合成 JSON API 起步模板
- `examples/html-demo/` 提供合成 HTML 抓取起步模板
- `skills/superxd-manga-source/SKILL.md` 是面向 Codex、Claude、Cursor 和 Antigravity 的 AI 编写技能
- `scripts/check_structure.py` 检查文件、清单、安全和 changelog 结构
- `scripts/build_portal.py` 读取漫画目录、模块注册表和教务快照，生成单文件液态玻璃插件中心
- `scripts/build.sh` 执行检查、离线回放、打包、签发、验签和门户生成
- `.github/workflows/pr-check.yml` 在 Pull Request 中运行结构、单元和语法检查
- `.github/workflows/pages.yml` 将 `dist/` 发布到 GitHub Pages

## 编写或修改图源

1. 先阅读 `AGENTS.md` 和 `skills/superxd-manga-source/SKILL.md`。
2. 只在 `sources/<name>/` 修改 `manifest.json`、`index.js`、`LICENSE`、`changelog.md` 和 `samples/suite.json`。
3. 保持 `.sxdmanga` 的根目录只含三个非空文件。`samples/` 仅用于离线回放，不会进入包。
4. 给每个 `options` 填完整的中文 `optionLabels`。网络权限只声明实际需要的 HTTPS origin、路径、方法和请求头。
5. 以稳定书键实现 `details`、`chapters`、`pages`。有可靠作品网址时再实现严格白名单的 `resolveLink`。
6. 在 changelog 中保留独立的 `> Info` 和 `> Update` 段落。摘要不超过 160 字符，更新内容不超过 1200 字符。

## 本地检查与离线回放

在仓库根目录运行结构检查。它只使用 Python 标准库，不访问网络。

```sh
python3 scripts/sync_edu_snapshot.py  # 刷新真实官方快照时
python3 scripts/check_structure.py
python3 -m unittest discover -s tests
node --check sources/copymanga/index.js
node --check sources/baozimanhua/index.js
node --check sources/hipmh/index.js
node --check sources/manwayuplus/index.js
node --check examples/rest-demo/index.js
node --check examples/html-demo/index.js
python3 scripts/build_portal.py
node --test tests/*.test.mjs
```

`resolveLink` 是 Engine v2 新增入口，旧版 `manga_runner.dart --op` 不列出它。`tests/links.test.mjs` 在 Node 内存环境中验证四个图源和两个示例的作品链接与拒绝用例。`tests/portal.test.mjs` 使用公钥复验已有签名、指纹和门户脚本。漫蛙2Plus 的套件需要支持 `resolveLink` 和 `decrypt` 的 runner，使用合成 PNG 验证解密、明文透传和图片摘要。

在仓库根目录，先将 `SUPERXD_DIR` 指向已准备好依赖的 SDK 工具目录，再运行 QuickJS 回放。

```sh
REPO="$PWD"
for src in "$REPO"/examples/* "$REPO"/sources/*; do
  (cd "$SUPERXD_DIR" && dart run tool/manga_runner.dart "$src") || exit 1
done
```

`samples/suite.json` 使用确定性合成数据，默认不访问示例域名。只有明确使用 `--live` 才连接已获授权的真实服务。

## 构建、签发与门户

构建前先确认维护者已经在仓库外准备好 Ed25519 私钥。私钥路径可通过 `MANGA_SIGNING_KEY` 指定。私钥、临时密钥和凭据不能进入仓库。

维护者续签时沿用原公钥和 `MANGA_KEY_ID`，检查 `catalog_config.json` 中的目录版本递增，并把 `publishedAt` 更新为签发时的 UTC 时间。只有首次创建独立仓库时才设置 `MANGA_FIRST=1`。发布域名可通过 `MANGA_BASE_URL` 覆盖。

```sh
bash scripts/build.sh
```

构建脚本会按顺序执行以下动作。

1. 运行 `scripts/check_structure.py`
2. 回放所有图源和合成示例
3. 打包 `.sxdmanga` 并生成同名 `.meta.json`
4. 使用 `tool/manga_catalog.dart --third-party` 签发 `dist/catalog.json`
5. 复验第三方 Ed25519 签名
6. 运行 `scripts/build_portal.py` 生成 `dist/index.html`

使用支持同名 `.meta.json` 的 Engine v2 目录工具，才能将摘要和更新说明签入目录。检查结果、实网结果和签发结果要分别记录，不能用其中一项替代另外两项。

## 门户功能

运行 `python3 scripts/build_portal.py` 即可用现有目录生成 `dist/index.html` 并在浏览器中预览。生成器核对本地包的大小和 SHA-256，权限来自对应包内清单。该步骤不签发目录，也不代替验签。

- 亮色与暗色主题自动记忆，插画和交互全部内联
- 模块 URL Hash 路由、键盘切换和移动端全宽模块胶囊
- 教务高校别名、拼音首字母搜索、系统和能力筛选、权限详情及官方包下载
- 生态模块注册表卡片、安全对比和新模块接入示例
- 一键添加到 SuperXD 的 `superxd-manga://add-repo` 链接
- 八组 SHA-256 Ed25519 公钥指纹和一键复制
- 按名称、ID、语言、分级和 SHA-256 即时搜索
- 版本、大小和名称排序
- 扩展详情、changelog、网络域名、路径、方法、请求头、完整摘要和下载入口
- Android、iOS、HarmonyOS 安装步骤和指纹核对说明
- 目录结构、清单权限、列表搜索、详情章节和离线签发五步开发教程
- 新增图源、修复图源、增强功能、反爬与过盾、离线与实网测试、提交 PR 六类 AI 提示词

在仓库的 Pages 设置中选择 GitHub Actions 后，推送到 main 的 dist 变动会触发部署，工作流也可手动运行。门户是零 CDN 的单文件静态页面。发布前应通过 HTTPS 托管整个 `dist/`，并从独立可信渠道公布完整指纹。Node 交互测试会启动本机 Firefox 无头浏览器验证真实 DOM。缺少 Firefox 时先安装浏览器再运行 `node --test tests/*.test.mjs`。

## 安全边界

- 只在本仓库工作，不把源码或构建产物写入 SuperXD 主仓或其他 worktree
- 不提交 `*.pem`、`*.key`、访问令牌、Cookie、授权头或临时凭据
- 不为登录、验证码、Cloudflare 或图片混淆实现规避逻辑
- 不将无可靠图片链路的图源加入发布目录
- 发布第三方目录前独立核对 URL、包 SHA-256、签名类型、公钥指纹和网络权限
