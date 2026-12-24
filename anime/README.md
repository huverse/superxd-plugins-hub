# SuperXD 动漫扩展

- 插件中心的动漫页签使用独立的第三方签名目录。没有签发目录时只显示 anime_snapshot.json 的双轨指南与合成示例。查看门户或贡献源码无需签名。
- 在动漫模式打开「更多 › 扩展管理 › Kazumi 规则」，选择「从文件导入」或粘贴 JSON、kazumi:// 分享链接。规则默认停用，逐条授权。14 条规则的结构校验、实网限制与脚本接入差异见同目录 kazumi.md。
- .sxdanime 脚本扩展通过签名目录分发。支持统一链接的客户端可识别 superxd-plugins://add-repo?module=anime&url=编码后的目录地址&fingerprint=完整指纹。请先确认当前版本支持动漫仓库，再通过独立可信渠道核对 keyId 和完整公钥指纹。确认网络范围后再启用。
- 动漫目录的发布位置为 https://huverse.github.io/superxd-plugins-hub/anime/catalog.json 。只有在门户显示已签发目录时才有可用的仓库。漫画目录仍在原位置，教务插件由官方仓库分发。

# 离线开发

1. 从插件中心根目录阅读 skills/superxd-anime-source/SKILL.md。引擎侧的完整命令和契约见 docs/anime_source_sdk.md。
2. 将 SUPERXD_DIR 设为已经准备好依赖的 SuperXD 引擎根目录。执行 python3 scripts/check_structure.py 和 node --check anime/examples/synth-anime-demo/index.js 。
3. 设置 DEMO="$PWD/anime/examples/synth-anime-demo"。运行 (cd "$SUPERXD_DIR" && PUB_HOSTED_URL=https://pub.dev dart run tool/anime_runner.dart "$DEMO") 。样本只使用 anime.example.invalid，涵盖搜索、分集、媒体解析、异常响应、越权和限频。
4. anime/examples/ 只用于回放和试打包。正式源放入 anime/sources/ 各自的子目录，保留独立标识、最小 HTTPS 权限、完整许可、更新说明及合成样本。只声明实际需要的来源，不得提交个人信息、临时播放地址、凭据或私钥。
5. 预览执行 python3 scripts/build_portal.py 。运行 python3 -m unittest discover -s tests 和 node --test tests/*.test.mjs 验证门户。浏览器回归使用 Firefox，签发态构建及签名测试使用 OpenSSL 3 或以上版本。

# 维护者构建

1. 设置 SUPERXD_DIR、ANIME_SIGNING_KEY 和 ANIME_KEY_ID。签名文件为仓库外 Ed25519 PKCS#8 文件。仓库 ID 为 superxd-anime，社区密钥 ID 为 superxd-community。动漫与漫画分别验签，动漫使用独立的 SXD1-animeplugin 签名域。续签必须沿用已固定的标识和公钥。
2. 核对 anime/catalog_config.json 的 repoId、baseUrl 和 publishedAt。发布时间使用 UTC 并以 Z 结尾。每次签发递增目录 version。包内容变化须提升清单整数 version 和语义版本。pluginMetadata 可按扩展 ID 配置 semver、summary 和 changelog，语义版本默认取整数版本加 .0.0。
3. 运行 bash scripts/build_anime.sh 。首次自动使用 --first。已有目录后自动使用 --previous 核对旧目录和签名身份。正式源尚为空时，只会签发空目录。撤回使用配置中的 withdrawn 数组，逐项给出上一版的 id 与整数 version。简单省略包不会吊销安装。
4. 脚本只从本轮临时打包目录的 sources 取包，目录、图标和包写入 dist/anime/。引擎常驻锁 .catalog.lock 只用于本地并发控制，已排除在提交与发布之外。复验通过后刷新 dist/index.html。脚本不会上传文件。维护者复核变更、完整指纹和权限后，另行决定发布。
