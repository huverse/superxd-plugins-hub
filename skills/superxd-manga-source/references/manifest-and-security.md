# 清单、打包和最小授权

## 源码和安装包

- sources/每个扩展 与 examples/每个示例 均需五个非空文件。manifest.json 声明身份与权限，index.js 实现入口，LICENSE 放完整许可，changelog.md 记变动，samples/suite.json 做离线回放。
- .sxdmanga 是 ZIP。根目录依次只含 manifest.json、index.js、LICENSE 三个非空 UTF-8 文件。输出放在源码目录外，样本、更新日志和目录元数据都留在包外。
- 包最大 1 MiB，解压总计最大 2 MiB。清单最大 64 KiB，脚本最大 1 MiB。用 SDK 打包工具生成，避免压入父目录、系统文件或链接。

## 身份与版本

- 顶层填写 id、name、version、apiVersion、minAppBuild、license、network、sources，可设 pacing。
- id 最长 80 字符，至少两段点分，每段以小写字母起始，其余只用小写字母、数字、下划线和短横线。避开保留前缀 superxd.builtin.。
- 例如 community.zh.example。version 用 SemVer，apiVersion 固定为数字 1。minAppBuild 填实际依赖的最低应用构建号。license 使用 SDK 的 mangaPluginLicenses 白名单中的 SPDX 标识。
- sources 有 1 至 20 项。每项填写 stableId、name、language、rating、capabilities。stableId 包内唯一，最多 48 字符，格式为 [a-z][a-z0-9_-]*。发布后固定 (id, stableId)，改动会影响书架绑定。
- rating 选 everyone、teen、mature 或 adults。updateStrategy 默认为 alwaysUpdate，确实只需获取一次才用 onlyFetchOnce。
- capabilities 至少声明一个已实现的入口。粘贴链接用 resolveLink，图片二次解析用 resolveImage。image 是测试命令。
- 每个源可另设 filters、preferences 及选项的 optionLabels、hint，详见 filters-and-preferences.md。

## 按请求拆分 network

1. 最多 32 条。origin 只写公网 HTTPS 源，如 https://api.example.com。路径放在 pathPrefix。/books 匹配 /books/1，不能匹配 /bookstore。域名不写通配符。
2. NeedHttp 走 purpose 为 metadata 的 GET 或 POST。封面和页面走 purpose 为 image 的 GET。即使域名相同也按用途分开。每次重定向重新检查地址、实际方法与请求头。
3. 默认 includeSubdomains 为 false。确需动态子域时才启用，原主机和子域同时授权且端口相同。IP 和单标签主机禁用。SDK 列出的公共或共享后缀前至少再限定两级域名。
4. 图床示例为 {"origin":"https://cdn.example.com","pathPrefix":"/images/","methods":["GET"],"purpose":"image","allowedHeaders":["webp"]}。
5. 按源、路径段、方法和用途检查是否还有更宽的重叠规则，所有匹配规则的请求头授权会合并。

## 请求头和限频

- allowedHeaders 每条最多 16 个不同的小写名称，格式为 ^[a-z0-9][a-z0-9-]{0,47}$。platform、version、webp 等逐项声明。脚本每次最多传 20 个请求头，忽略大小写去重，值为最多 1024 字符且无控制字符的字符串。
- accept、accept-language、content-type、user-agent、x-requested-with 已内置。Referer 和 Origin 仅可按来源规则设置，值为获准主机与端口的 HTTPS 地址，无用户信息和片段。两者均不能写入 allowedHeaders。
- 禁止声明或设置 host、cookie、set-cookie、connection、keep-alive、te、trailer、transfer-encoding、upgrade、content-length、expect、forwarded、via、accept-encoding。
- 以 proxy- 或 x-forwarded- 开头的请求头同样禁止。
- 重定向默认只保留 accept、accept-language、user-agent 和宿主的 accept-encoding。其余头须获目标规则明确授权才可能保留。新增域名或请求头会扩大权限，交付时说明必要性，升级需用户确认。
- pacing 是全包共享的滑动窗口。requests 为 1 至 100，windowMs 为 100 至 600000，默认每 1000 毫秒 4 次。图片、封面和重定向也占额度。普通调用触限返回 rateLimited，不要用循环重试挤占配额。

## 第三方信任

- Ed25519 签名保护目录，目录中的 SHA-256 绑定安装包。用户首次添加时通过独立渠道核对公钥指纹，应用按地址固定公钥和 keyId。第三方签名不代表官方审核。验签步骤见 testing-and-signing.md。
