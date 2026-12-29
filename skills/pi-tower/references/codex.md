# Codex 对接

- 安装：`npm i -g --prefix ~/.local @openai/codex`
- 可执行：`~/.local/bin/codex`（js 入口）→ 验证 `codex --version`
- 配置：`~/.codex/config.toml`

```toml
model = "<模型名>"
model_provider = "hub"
model_context_window = 524288
forced_login_method = "api"
sandbox_mode = "danger-full-access"
approval_policy = "never"

[model_providers.hub]
name = "模型枢纽"
base_url = "http://127.0.0.1:3115/v1"
env_key = "HUB_SEAT_TOKEN"
wire_api = "responses"
```

- 协议：OpenAI Responses（`wire_api = "responses"`）。
- key 只能走环境变量（`env_key`）；`HUB_SEAT_TOKEN` 由 systemd 的 EnvironmentFile
  （或 shell 环境）注入（派塔台进程和 CLI 子进程都继承）。
  若 codex 由用户 shell 直接跑，在 `~/.bashrc` 导出同名变量。
- 派塔台按 `CODEX_HOME` → 可执行文件旁的 `codex-home` → `~/.codex` 找配置目录。
- 换模型 / 换 provider 时 codex 拒绝在旧会话里 resume —— 派塔台会自动新开会话，这是正常现象。
