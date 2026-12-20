# 从离线回放到签名目录

## 先跑能离线复现的最小场景

1. 在扩展仓库根目录执行 python3 scripts/check_structure.py。再运行 export REPO="$PWD"。此检查只审查仓库结构和静态契约，运行时结果以 SDK 的 QuickJS 回放为准。
2. 若已有获准使用且依赖就绪的 SuperXD SDK 环境，在同一终端进入其根目录。以下 dart run 命令均在该目录执行。离线回放不加 --live。
3. 执行 dart run tool/manga_runner.dart "$REPO/examples/rest-demo"。查看热门去重、第二屏游标停止和自定义图片头。
4. 执行 dart run tool/manga_runner.dart "$REPO/examples/html-demo"。核对相对封面、正篇与番外、跨域图片拒绝。
5. 以拷贝漫画为例，执行 export SRC="$REPO/sources/copymanga"，再执行 dart run tool/manga_runner.dart "$SRC"。换源时同步更改路径和 --source 所用的 stableId。

## samples/suite.json

- 顶层为 {"format":1,"scenarios":[...]}。每个场景独立运行，source 填 stableId，缺省选第一个源。回放固定 Date.now() 和 Math.random()，同一场景的请求共享限频窗口。
- 零请求空搜索场景为 {"source":"main","requests":[],"calls":[{"method":"search","input":{"query":"  "},"expect":{"items":[],"nextCursor":null}}]}。
- requests 按实际发送顺序给出 method、完整 url、body 和需要核对的 headers。body 默认空串。response 至少含 status，可加 headers，正文选择文本 body 或二进制 bodyBase64。多余或缺少请求都会失败。
- calls 按调用顺序填写 method 和 input。成功用 expect 精确比较 Done.value，失败用 failure 对照错误码。交互分支用 "failure":"NeedInteraction"。
- image 输入页面对象，按需触发 resolveImage，断言 bytes 和小写十六进制 sha256。
- 旧版 runner 列出的 --op 不含 resolveLink。保持基础套件可在旧端执行，另在支持该入口的引擎验证 input.url 命中与拒绝。勿把尚未验证的命令行选项写进 CI。

## 单步定位与获准实测

- 单步离线时用 --fixture 指向只含 requests 的场景对象。未给 --fixture 或 --live 时只能运行无需联网的步骤。二者不能同时使用。
- 只在获准站点实测，示例域名只供离线回放。搜索词换成有权访问的作品。可重复传 --filter key=value 或 --pref key=value，翻页用 --cursor。
- 搜索可用 dart run tool/manga_runner.dart --dir "$SRC" --source copymanga --op search --query "示例" --filter q_type=name --live。
- 后续保留 --dir、--source 和 --live，替换入口及参数。用返回的作品键依次检查 --op details --manga-key "$BOOK" 和 --op chapters --manga-key "$BOOK"。
- 用章键检查 --op pages --manga-key "$BOOK" --chapter-key "$CHAPTER"。最后用 --op image --image-url "$IMAGE" 核对取图。变量取上一步的实际结果。
- 报告请求数量、返回数量、页序和失败步骤，区分请求耗时与本地等待。样本仅保留合成或已脱敏数据，去掉账户、Cookie、授权头、签名参数和临时链接。

## 验证安装包

1. 执行 mkdir -p "$REPO/build/check"。输出须在图源目录外，与正式签发的 packages 分开。
2. 执行 dart run tool/manga_plugin_pack.dart "$SRC" "$REPO/build/check/demo.sxdmanga"。
3. 执行 dart run tool/manga_runner.dart --pkg "$REPO/build/check/demo.sxdmanga" --suite "$SRC/samples/suite.json"。检查源码与安装包回放结果一致。
4. 预览已有目录时回到扩展仓库根目录运行 python3 scripts/build_portal.py。门户基于 dist/catalog.json 中的已发布版本，单独生成网页不会更新签名目录。

## 仅由获授权的维护者签发

1. 核对 catalog_config.json 的公网 HTTPS baseUrl、递增的目录 version 和本次 UTC publishedAt。每个在架扩展只留一个版本。变更包内容要提升 SemVer，单改 +build 不算升级。
2. changelog.md 单独一行写 > Info，后接最多 160 字符的简介。再单独一行写 > Update，后接最多 1200 字符的更新记录。构建生成 build/packages/同名.meta.json，字段为 summary 和 changelog。
3. 保管独立 Ed25519 私钥并离线备份。密钥只存仓库和发布目录之外。MANGA_SIGNING_KEY 仅指向受保护的文件。禁止把密钥内容写入命令、日志、对话、样本、提交或网页。
4. 固定 MANGA_KEY_ID。首次新建时才用 MANGA_FIRST=1 对应 --first，续签用 --previous 指向上一份已签目录。应用会拒绝回退、同版本内容变化和过期目录。
5. 维护者在扩展仓库根目录执行 bash scripts/build.sh。脚本调用 dart run tool/manga_catalog.dart --third-party，传入 --key-id、--input、--packages、--output 和 --signing-key。
6. 在 SDK 根目录复验 dart run tool/content_signing.dart check-manga "$REPO/dist/catalog.json" --third-party。确认 mode、keyId 和 fingerprint 与预期一致。
7. 指纹为 32 字节原始 Ed25519 公钥的 SHA-256，显示成 8 组各 8 位大写十六进制。通过独立可信渠道核对全值。扩展包 SHA-256 另用于校验包内容，不能代替公钥指纹。
8. 获发布授权后只发布 dist 内容。手动上传时先放 plugins/ 下的包，再发布 catalog.json。检查 HTTPS 可直连，无登录、重定向或临时参数。换公钥或 keyId 时先独立核验，再由用户移除旧绑定并重新添加。
