# MiniMax Code 对接

- 安装（Node 需 `>=22.19 <23 || >=24 <27`）：
  ```bash
  npm i -g --prefix ~/.local @minimax-ai/code@latest \
    --registry=https://registry.npmjs.org/ \
    --ignore-scripts=false --include=optional \
    --allow-scripts=@minimax-ai/code,better-sqlite3
  ```
- 可执行：`~/.local/bin/mcode`（npm 脚本或软链到包内 `cli.js`）→ `mcode --version`
- **直连 MiniMax 官方，不走模型枢纽**（不发令牌、不记枢纽账）。
- 数据目录：`~/.minimax`（`config.yaml` 的 `defaultModel:` 是默认模型）。
  文件里有 `apiKey:` —— **绝不打印全文、不把 key 贴进对话/日志**。
- key 两种方式（都非交互）：
  1. 托管登录：`mcode login --region cn`（`--no-browser` 不自动开浏览器）
  2. API key：`mcode provider use api-key` → `mcode provider set-minimax-key --api-key-env MINIMAX_API_KEY`
     （只接受环境变量名；在 `~/.bashrc` 导出 `MINIMAX_API_KEY`）
- 自定义 provider：`mcode provider add --name <名> --base-url <url> --api-format anthropic-messages|openai-completions|openai-responses|google-generative-ai --model <id> --api-key-env <ENV> [--use]`
- 选模型：只对一次运行 `mcode exec --model minimax/<id> ...`；默认模型改 `config.yaml` 的 `defaultModel:`（先备份、只读改那一行）。
- 面板会：解析出包内 `cli.js` 用真 node 起（避免 `NODE_MODULE_VERSION` 不匹配）；
  每轮 `exec --output-format stream-json --cwd <cwd> --input - --timeout 30m --max-steps 100 --effort <档>`；
  不读不写 `~/.minimax`（模型下拉是面板内置便利清单）。
- 常见报错：`--permission ask requires an interactive host`（无人值守只能用 smart/full/off）；
  `does not support reasoning effort selection`（这个模型不支持 `--effort`）。
