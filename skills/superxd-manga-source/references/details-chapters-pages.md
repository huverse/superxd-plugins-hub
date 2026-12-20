# 从详情到阅读页

## 同一部作品，两个独立入口

- details(input, state) 根据 input.mangaKey 取单个书目。返回的 key 必须与输入一致，title 必填。author、status、tags、description、cover 按需填写。简介最多 4096 字符，可换行。展示文本清除标签、地址和凭据。
- 相对封面用 __urlResolve(input.response.uri, raw) 转为绝对 HTTPS 地址。校验最终主机和路径，过滤占位图。封面可带 headers，单张最多 8 MiB，直接给最终地址，封面不会调用 resolveImage。
- 同一详情页含章节时，让 details 和 chapters 生成完全相同的 GET 计划，复用构建请求的函数，保持参数、头和编码一致。Engine v2 在同一次同步中自动复用该 GET。无需自建缓存，也无需把完整响应塞进 continuation。
- 旧端可能分别请求两次。每个入口都应能独立解析。离线 suite 的两次调用按实际回放请求数准备样本，不能凭同步缓存推断 runner 会少消费一条请求。参见 examples/html-demo。

## 章节和多组分页

1. chapters 读取 input.mangaKey，返回 1 至 10000 项。每项含 key 和 title，可选 number 为有限数，uploadDate 用 Unix 毫秒整数，scanlator 标记分组。
2. scanlator 表示汉化组或分卷，纯文本最多 120 字符。缺省或 null 时可兼容 group，空白表示未分组。章号只在组内唯一时把稳定组 ID 编入章键，避免不同组的同名章节被合并。
3. 先取分组，再按稳定顺序逐组翻页。用队列保存组键、游标和位置，已收集项只留必要字段。去重时按完整章键，末步再展开成对象。遇到重复游标、空页或已达总数，停止该组并核对完整性。
4. chapters 单次最多 24 步和 20 次 HTTP。一次分组请求后最多再发 19 次，重定向逐跳扣减。其余入口最多 10 步和 8 次 HTTP。另受全包 pacing 限制。已知无法取全时优先换用站点支持的批量接口，避免静默漏章。
5. 每次继续前检查整个 continuation 的 UTF-8 JSON 字节数。以 54 KiB 为保护线，低于 64 KiB 硬上限。用 __hexEncode(JSON.stringify(nextState)).length / 2 计字节，避免低估中文长度。
6. 超过保护线先精简中间结构，仍无法完整返回则显式失败。末步 Done 不再携带 continuation，整步输出的 UTF-8 JSON 仍须控制在 2 MiB 内。回放同名跨组、中文长标题、末页和预算耗尽。

## HTML 和 Next.js

- 先看站点是否有稳定 JSON。Engine v2 可先检测 typeof __extractNextJs === 'function'，再调用 __extractNextJs(html)。核对实际返回结构和字段。助手缺失或数据不可用时回到可验证的 HTML 解析路径，禁止执行页面脚本。
- 优先按稳定容器截取有界片段，详情区和章节区分别处理。只对需要的片段做 __domParse，再用 __domSelectOne、__domSelect、__domText、__domAttr。根句柄可能为 0，单选未命中为 null，不能混用真假判断。
- 重复卡片或图片先缩小范围，再单次扫描必要字段。避免每行重解析整页、全页嵌套选择器和无界正则回溯。每步最多调用宿主助手 4096 次，DOM 最多解析 8 次，累计 8 MiB、8192 个句柄，CSS 最长 256 字符。
- 响应体最大 2 MiB。单步计算 90 毫秒，累计计算 1 秒，含等待总时限 45 秒，堆 32 MiB，栈 1 MiB。大作品要用长列表样本和实际 QuickJS 计时验证。

## 页面与图片

1. pages 读取 input.mangaKey 和 input.chapterKey。检查归属和键格式，按站点阅读顺序合并分页。若有显式页序，核对长度与索引后排序，不能按文件名字典序排序。
2. 提取真实懒加载地址，解析相对路径，排除广告、占位图和未授权主机。按稳定页标识或确认重复的 URL 去重并保留首次顺序。核对首、中、尾三张以及跨页接缝。
3. 返回 1 至 9999 个绝对 HTTPS 字符串或 {url,headers?,descramble?}。url 和 uri 只选一个。声明自定义头用 image 规则，Referer 遵守单独的来源规则。页序与图片内分块分别处理。
4. 需要临时地址时实现 resolveImage(input, state)，读取 input.uri，返回单个地址或页面对象。原始地址和最终地址均须获 image 授权。二次解析的同名请求头和 descramble 覆盖原值，宿主按最终地址校验合并结果。
