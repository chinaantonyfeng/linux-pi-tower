# Kimi Code 对接

- 安装：`curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash`
  （装出来是原生可执行文件；本机路径 `~/.local/bin/kimi` → `~/.local/kimi-global/bin/kimi`）
- 验证：`kimi --version`
- 配置：`~/.kimi-code/config.toml`

```toml
default_model = "hub/<模型名>"
extra_skill_dirs = ["<可选的技能目录>"]

[providers.hub]
type = "openai"
base_url = "http://127.0.0.1:3115/v1"
api_key = "<该席位 zh-… 令牌>"

[models."hub/<模型名>"]
provider = "hub"
model = "<模型名>"
max_context_size = 500000
capabilities = ["tool_use"]
```

- 协议：OpenAI Chat。
- 派塔台每轮传 `-p --stdin --output-format stream-json --model/-m`，提示词走 stdin；会话 `--session <id>` 续。
- 每模型段必须写 `[models."hub/<模型名>"]`，否则下拉里不出现；派塔台从这份 config.toml 读模型清单。
- **面板里选模型 / 思考深度已支持**：kimi 没有逐轮 CLI 旗标，但支持 `KIMI_MODEL_*` 环境变量覆盖单次运行：
  `KIMI_MODEL_NAME`（模型 id）、`KIMI_MODEL_PROVIDER_TYPE=kimi`（走 thinking 对象）、`KIMI_MODEL_BASE_URL`、
  `KIMI_MODEL_API_KEY`（用席位自己的 key）、`KIMI_MODEL_CAPABILITIES=tool_use,always_thinking`、
  `KIMI_MODEL_THINKING_EFFORT=off|low|medium|high|xhigh|max`、`KIMI_MODEL_MAX_CONTEXT_SIZE=500000`、
  `KIMI_MODEL_MAX_OUTPUT_SIZE=32768`（不设时默认 262144，有些模型上限更低会报 max tokens 超限）。
  派塔台在每轮对话 / 终端里按面板所选设置这些 env，**不改写 kimi 的 config.toml**。
  注意：`-m` 只能指向 config.toml 里已声明的别名，枢纽里的新模型（例如 kimi-k3.2-flash）没声明就会报
  「not configured in config.toml」——所以走环境变量覆盖。
