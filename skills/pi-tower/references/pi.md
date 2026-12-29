# Pi 对接

- 安装：`npm i -g --prefix ~/.local --ignore-scripts @earendil-works/pi-coding-agent`
  （也可用自带 node 运行时的独立 launcher：`~/.local/bin/pi` 是 bash 脚本，
  exec `~/.local/pi-runtime/node ~/.local/pi-global/.../cli.js`）
- 可执行：`~/.local/bin/pi` → 验证 `pi --version`
- 配置：`~/.pi/agent/models.json`（provider 段）+ `~/.pi/agent/settings.json`（默认模型）

`models.json` 里加一个 hub provider：

```json
{
  "providers": {
    "hub": {
      "name": "模型枢纽",
      "baseUrl": "http://127.0.0.1:3115/v1",
      "apiKey": "<该席位 zh-… 令牌 或 $HUB_SEAT_TOKEN>",
      "api": "openai-completions",
      "models": [
        { "id": "<模型名>", "name": "<显示名>", "contextWindow": 500000, "maxTokens": 32768 }
      ]
    }
  }
}
```

`settings.json`：

```json
{ "defaultProvider": "hub", "defaultModel": "<模型名>", "defaultThinkingLevel": "off" }
```

- 协议：OpenAI Chat（`openai-completions`）。
- 派塔台每轮传 `--model <provider/id>`、`--thinking <level>`；`--mode rpc` 走 stdin，会话 id 由 `--session-id` 续。
- 若 `~/.local/bin/pi` 旁边没有 `node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`，
  派塔台把 launcher 本身当入口。终端页签用 `process.execPath` 起。
- 派塔台会给 pi 注入 `HUB_SEAT_TOKEN` / `VECTIDE_API_KEY` 等凭据（从 `~/.dsh/.credentials.yaml` 读）。
