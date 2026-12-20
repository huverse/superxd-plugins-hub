# 图片重组和用户验证

## 先区分现象

- 单张图完整但前后页错位，检查 pages 的页序、分页合并和去重。图内矩形错位才考虑原生 descramble。403 先核对图片域名、请求头、地址有效期与重定向。
- 只处理有权阅读且已知规则的内容。分块交给宿主按实际图像尺寸校验和重组，脚本只返回有界参数。禁止下载执行远端脚本、收集用户凭据或自动绕过站点验证。

## 选择分块方式

- grid 按 rows 和 cols 划分网格。stripHorizontal 横条、stripVertical 竖条都用 slices。fixedTile 用像素尺寸 tileWidth 与 tileHeight。每张图最多 4096 块。
- order 与 seedShuffle 二选一。order 是从 0 起无重复、无遗漏的完整置换。mapping 默认 destToSrc，order[目标块] 给出源块编号。若站点记录的是源块所去的位置，使用 srcToDest。
- 例子为 {"url":"https://cdn.example.com/images/p1.png","descramble":{"mode":"grid","rows":2,"cols":2,"order":[2,0,3,1]}}。用标有 0 至 3 的四格图验收，左上格应取源块 2。
- 已知站点算法与种子时可用 {"mode":"stripHorizontal","slices":4,"seedShuffle":{"algorithm":"xorshift32","seed":17}}。
- 算法支持 lcg32、xorshift32、mulberry32、md5Strip，seed 用 JS 安全整数或 1 至 256 字符的字符串。
- remainder 默认 keepTrailing 保留尾边，includeInLast 把余量并入末块。transform 支持 none、flipH、flipV、rot90、rot180、rot270。可统一指定，也可按目标块提供等长数组。
- 离线测一张能整除的图和一张有余边的图，核查角标、拼缝、方向和实际像素。再测重复索引、缺块、超出块数限制。pages 断言参数，image 断言取图字节数与 SHA-256。

## NeedInteraction 与隔离 WebView

1. 根据状态码和稳定页面特征确认 Cloudflare 等交互挑战。HTTP 429 由宿主处理冷却并返回 rateLimited。账号未授权或内容受限分别用 unauthorized、restricted，避免把所有失败都当作挑战。
2. 首次确需用户操作时返回 {type:"NeedInteraction",handle:"verify_1"}。handle 只用 [a-zA-Z0-9_:.~-]，长度 1 至 128，不放网址、Cookie 或令牌。宿主从已授权的 GET metadata 规则选取验证入口。
3. 符合联网策略的前台操作由宿主在隔离 WebView 中让用户手动验证。脚本读不到验证 Cookie。验证完成后同一操作可重跑一次，input.interaction 带回标记。重新请求正常资源，仍有挑战时明确失败，避免循环弹窗。
4. 为挑战响应写 "failure":"NeedInteraction" 的离线场景，另测正常页面和持续失败。离线只验证交互协议，WebView 的前台验证和返回流程须在获准设备上单独确认。
