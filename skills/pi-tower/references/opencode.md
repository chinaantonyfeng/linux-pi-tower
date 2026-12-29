# OpenCode 对接

- 安装：`npm i -g --prefix ~/.local --allow-scripts=opencode-ai opencode-ai@latest`
- 可执行：`~/.local/bin/opencode`（或 `~/.local/lib/node_modules/opencode-ai/bin/opencode`）→ `opencode --version`
- 配置：`~/.config/opencode/opencode.jsonc`（JSONC，允许注释）：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "hub": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "模型枢纽",
      "options": {
        "baseURL": "http://127.0.0.1:3115/v1",
        "apiKey": "<该席位 zh-… 令牌>"
      },
      "models": {
        "<模型名>": { "name": "<显示名>", "limit": { "context": 500000, "output": 32768 } }
      }
    }
  },
  "model": "hub/<模型名>"
}
```

- 协议：OpenAI Chat（`@ai-sdk/openai-compatible`）。
- 派塔台每轮传 `run --format json --thinking --model/-m --variant <档位>`（提示词走 stdin）。
- 派塔台不改它的任何文件；终端 TUI 用 `opencode -s <session>`。
