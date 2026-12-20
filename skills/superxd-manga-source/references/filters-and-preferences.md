# 筛选与偏好

## 选择配置位置

- 只影响本次列表或搜索的排序、题材、状态放在 manifest.json 的 sources[].filters。持续影响多次请求的 API 线路、图床与画质放在同一源的 preferences。
- 两组分别最多 16 项。每项填组内唯一 id、中文 label 和 type。筛选支持 select、sort、toggle、text。偏好支持 choice、toggle、text。选项型的 options 为 1 至 40 个不同字符串。
- 所有值都按字符串处理。开关用 "true" 或 "false"，不要按字符串是否为空判断。偏好可填 defaultValue，选择项默认值必须在 options 内。sensitive 为 true 的偏好不会传给脚本。

## 中文显示与稳定值

- 排序示例为 {"id":"order","label":"排序","type":"sort","options":["hot","new"],"optionLabels":{"hot":"热门降序","new":"最新更新"},"hint":"仅影响作品列表"}。
- 画质选项可使用 {"id":"size","label":"分辨率","type":"choice","defaultValue":"1200"}。
- 同一项再给 options ["1200","800"] 与 optionLabels {"1200":"标准 1200px","800":"省流 800px"}。
- Engine v2 的 optionLabels 和 hint 都可选。本仓有选项时为每个值提供简明中文标签，键集合与 options 完全一致。hint 只写适用范围或生效条件。旧端继续使用原值，修改译名无需迁移偏好。
- 接口参数用 input.filters 与 input.preferences 中的原始值。按站点契约决定 "all" 是省略还是显式发送，最新和搜索分别使用各自支持的筛选项。

## 静态清单与动态 filters()

1. 先填清单。应用据此生成控件并校验输入。声明 filters 能力后，在脚本注册同名入口，返回 {type:"Done",value:[{id:"status",type:"select",options:["ongoing","completed"]}]} 等描述数组。
2. 固定选项直接返回，避免多一次 HTTP。动态选项才用 NeedHttp 请求分类，校验返回值、去重、限制数量，保持 id、type、选项值与静态契约一致。不要依赖临时增加的选项通过旧端校验。
3. 按宿主 6 小时缓存窗口设计，允许菜单暂时陈旧。已删除选项仍可能被选中，给出明确的默认值或错误。当远端菜单不可用且有可靠静态值时可回退。不要在每次搜索时重抓菜单或依赖 JS 全局缓存。

## 多线路检查

- 参考 sources/baozimanhua。siteHost 负责主站，readerHost 负责章节解析，coverHost 负责封面。逐项列出可选主机和相应 network 权限。metadata 与 image 各走所属规则。
- 从固定集合选择主机，如 hosts.includes(prefs.siteHost) ? prefs.siteHost : hosts[0]。禁止把自由文本拼入域名。切换线路时保持作品与章节键不变，核对 Origin、Referer 和自定义请求头授权。
- 回放默认值、非默认线路、过期值回退和组合筛选。断言完整 URL、请求头及结果。变更排序后从首页重跑，确认不复用旧游标。
