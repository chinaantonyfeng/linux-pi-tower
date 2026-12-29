# 模型枢纽（apihub）对接速查

统一入口：`http://127.0.0.1:3115`（本机网关；派塔台 3111 → 反代 → 3115）。
- 管理面：`/admin/api/*`（渠道、模型、席位、ACL、令牌、用量），派塔台「模型枢纽」页即管理界面。
- 令牌文件：模型枢纽数据目录下的 `seat_tokens.json`（agent_id → seat → token `zh-…`）。
- 三个协议端点（同一模型须三协议都登记，网关同协议优先）：
  - `POST /v1/chat/completions`（openai-chat）：pi / opencode / kimi
  - `POST /v1/responses`（openai-responses）：codex
  - `POST /v1/messages`（anthropic；需 `anthropic-version: 2023-06-01`）：claude
- 模型清单：`GET /v1/models`（带席位 token；按 display_name 去重）。
- 每席 ACL：apihub 里为 agent 分配允许的 model_id 列表（同名的三协议行全部放行）+ 默认模型。
  在派塔台「模型枢纽 → 席位令牌与模型分配」勾选后「保存分配」→「应用并同步席位」。
- 排错：502 / 「上游返回空响应」多半是模型只登记了一个协议 → 三协议都要有渠道登记；
  验证必须用**席位自己的 token + 自己的协议端点 + stream:true**。
