# SuperXD 第三方漫画扩展仓库协作说明

## 仓库范围

- 本仓库是独立的外部 .sxdmanga 扩展仓库，只在当前仓库内修改文件。
- sources/ 是可签发的正式图源，examples/ 是只用合成数据的离线起步模板。
- skills/superxd-manga-source/SKILL.md 是新增或维护图源前的主指南，六份参考文件在同目录的 references/ 下。
- scripts/check_structure.py 检查结构、清单、安全和更新说明，scripts/build_portal.py 生成单文件静态门户。
- build/ 只放临时打包结果，dist/ 只放目录、扩展包和门户发布文件。

## 修改规则

- 每个图源和示例都保留 manifest.json、index.js、LICENSE、changelog.md 和 samples/suite.json。
- .sxdmanga 根目录只含非空 manifest.json、index.js 和 LICENSE。样本与更新说明不会进入包。
- id、stableId 和版本发布后保持兼容。新增筛选或偏好选项必须为每个值提供自然中文 optionLabels。
- 网络权限只声明实际访问的 HTTPS origin、路径、方法和请求头。不要把凭据、Cookie、令牌或秘密写进源码、样本、日志或门户。
- 站点需要登录、验证码、Cloudflare 人工验证或高度混淆的图片解码时，先记录限制，不实现规避逻辑，也不要收录无法确认完整阅读的图源。
- 代码必须同时兼容当前 SuperXD Engine 和 Engine v2。resolveLink 作为可选入口严格校验白名单 HTTPS 链接和稳定键。
- changelog.md 只使用 > Info 和 > Update 两个独立章节，摘要最多 160 个字符，更新内容最多 1200 个字符。

## 离线测试

- 先运行 python3 scripts/check_structure.py，再运行 python3 -m unittest discover -s tests。
- 对正式图源和模板运行 node --check <目录>/index.js。
- 在 SuperXD 引擎目录用 dart run tool/manga_runner.dart <目录> 回放 samples/suite.json。样本使用合成响应，默认不访问示例域名。
- resolveLink 是 Engine v2 入口。旧版 runner 的 --op 不支持它，先运行 node --test tests/links.test.mjs，再用可用的 Engine v2 验证。
- 只有明确获授权时才使用 manga_runner.dart --live，并从结果中移除临时链接、授权头和其他敏感信息。

## 构建与签名

- 只预览门户时运行 python3 scripts/build_portal.py 和 node --test tests/portal.test.mjs，模板位于 scripts/portal/。
- scripts/build.sh 依次检查结构、回放样本、打包、生成元数据、签发并复验第三方目录，最后生成 dist/index.html。
- 签名私钥必须在仓库外。维护者可用 MANGA_SIGNING_KEY 指定。
- 不读取、复制、提交或暴露私钥。不要把临时签名材料写入仓库或发布目录。
- 首次签发使用 MANGA_FIRST=1。续签沿用上一份目录并递增目录版本，发布前核对包 SHA-256、签名类型、完整公钥指纹和网络权限。
- 需要将摘要和更新说明签入目录时，使用支持读取同名 .meta.json 的目录工具。

## AI 协作入口

- 处理图源任务时先阅读 skills/superxd-manga-source/SKILL.md，再按其中的参考文件选择性阅读。
- AI 需要报告修改文件、离线场景、请求权限、链接解析边界、未验证项和实网限制。
- 修改前后都运行结构检查和与改动对应的离线测试。不要顺手修改无关图源、主仓或其他 worktree。
