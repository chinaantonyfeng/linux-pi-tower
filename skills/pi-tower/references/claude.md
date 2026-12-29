# Claude Code 对接

- 安装：`npm i -g --prefix ~/.local @anthropic-ai/claude-code`
- 可执行：`~/.local/bin/claude`（原生二进制）→ 验证 `claude --version`
- 配置：`~/.claude/settings.json` 的 `env` 块（项目级 `.claude/settings.json` 会盖过用户级）：

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:3115",
    "ANTHROPIC_AUTH_TOKEN": "<该席位的 zh-… 令牌>",
    "ANTHROPIC_MODEL": "<模型名>",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "<模型名>",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "<模型名>",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "<模型名>"
  }
}
```

- 协议：Anthropic Messages（`/v1/messages`）。
- 已有 settings.json 时只补 `env` 里缺的键，别整份覆盖；改动前备份 `.bak-时间戳`。
- 派塔台不给 claude 注入 key（它只读自己的 settings.json）；每轮会传 `--settings ~/.dsh/ai-panel-guardrails.claude.json`（拒绝读凭据文件的 deny 清单）。
- 面板里「设为默认」会写 `env.ANTHROPIC_MODEL`（先备份）；也可只当轮 `--model` 覆盖。
