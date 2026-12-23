Mona Canvas 0.2.3

- 新增受限 JSON 协议描述（`profile` 适配模式）与内置示例 `protocol-profiles/aihuw-v1.json`，支持在「设置 → 模型与 API」导入或编辑协议 JSON，仅允许相对路径、POST 提交、GET 轮询、白名单模板变量与 JSON Pointer 字段。
- 新增「音频生成」节点（`audio`）及服务商音频默认模型配置，支持在画布中直接输入文本生成并播放音频产物。
- 模型库与任务引擎适配 `audio` 类型，支持按协议配置完成提交、轮询与产物落盘。
