---
name: pi-tower
description: "Use when 用户要安装、配置、自检或对接 Linux PI TOWER（派塔台）里的 CLI 席位 —— Claude Code / Codex / Pi / OpenCode / Kimi Code / MiniMax Code 六个 agent（Linux / 飞牛 fnOS 版）。含：从零装机（起服务、装 CLI、配模型枢纽、访问口令与设备授权、手机 PWA）、自动发现原理、让 AI 帮装并对接、常见报错怎么修。"
version: "1.2.0"
---

# Linux PI TOWER（派塔台 · Linux 版）· 装机与 CLI 对接手册

派塔台是一个独立的 Web 面板（不是 DSH 插件）：左侧栏给六个 CLI 席位各一个入口
（**Claude Code / Codex / Pi / OpenCode / Kimi Code / MiniMax Code**），统一对话、终端、
审批、体检、自动任务与「模型枢纽」管理。**本版不接入 Hermes / OpenClaw。**

它**不自研 agent 能力** —— 各家 CLI 怎么干活、怎么记记忆，都归它们自己。派塔台只负责
起进程、传消息、当轮参数（`--model` / 思考档 / 权限档），**不写任何一家的内部配置**。

> 你（AI agent）读完这份手册，就能替用户把缺的 CLI 装上、把模型枢纽接好、逐家验证。

## 用户要提供什么（★ 只有这些）

| # | 用户给你什么 | 说明 |
|---|---|---|
| 1 | 一个「模型枢纽」地址 + 席位令牌 | 本机默认：`http://127.0.0.1:3115`（网关），令牌在 apihub 的 `etc/seat_tokens.json`，或用户已有的 key |
| 2 | （可选）自建/第三方服务：base URL + 模型名 | 不确定就问，**不要瞎猜 base URL** |
| 3 | 一句同意 | 允许你代跑安装命令、允许你写配置文件 |

要代理才能连的服务：让用户自己配好代理（面板不代配）。

## 第 0 步：起派塔台 + 第一次怎么进（v1.7.x）

面板是独立服务：`npm i` 装依赖（`node-pty` 是原生模块）→ `node standalone/server.mjs`（默认 `http://127.0.0.1:3111`）。模型枢纽可选：`bin/apihub -addr 127.0.0.1:3115 -db ./data/hub.db -key ./data/hub.key`（默认反代到 `127.0.0.1:3115`）。

**访问口令（v1.7.0）**：首次启动打印 `[auth] 已生成访问口令…`，同一份存 `<数据目录>/ai-panel-auth.json` 的 `password`（0600）。非本机访问先到 `/login` 输它；`127.0.0.1` / `localhost` 本机免登录。环境变量：`PI_TOWER_PASSWORD` 固定口令、`PI_TOWER_AUTH=off` 关闭鉴权（排障用）、`PI_TOWER_PORT` / `PI_TOWER_DATA` / `PI_TOWER_CWD` / `PI_TOWER_EXTRA_ARTIFACT_ROOTS` / `APIHUB_UPSTREAM`。

**设备授权（v1.7.3+）**：登录 = 口令 + 设备密钥（localStorage 里的随机密钥）双因子。新设备在 `/login` 点「申请授权」拿 8 位授权码 → **只能在内网批准**（本机 `127.0.0.1` 或局域网 IP；侧栏「设备授权」面板、内网打开 `/devices`，或 `node standalone/device-admin.mjs approve <授权码>`）。外网（公网 IP 经反代，带 `X-Forwarded-For`）永远不能自动授权、不能批准/吊销，打开授权页只显示一句「设备授权只能在内网（或本机）操作，外网访问此页不能授权」。

**第一次装好怎么进（重要）**：NAS 上通常没有浏览器，第一次只能从**局域网**（或本机）打开。在局域网 `/login` 输对访问口令 → **自动把当前设备加入白名单**（v1.7.9，不用先申请码再批准）。不方便开局域网时：先接好一个席位的飞书 IM，让那个席位跑 `device-admin.mjs approve <申请码>`；或 SSH 到 NAS 用命令行批准。

`device-admin.mjs`（走本机 127.0.0.1:3111，改运行中状态不用重启；端口用 `PI_TOWER_PORT` 或 `--port`）：`pending` 看待批准 · `list` 看已授权 · `approve <码>` · `reject <码>` · `revoke <设备id>`（立刻失效）。

**授权后长期有效（v1.7.6）**：会话 cookie 永不过期、每次使用自动续期；只有「吊销设备」或「改访问口令」才失效。升级后旧 cookie 会失效，局域网/外网设备要重新授权一次（本机不受影响）。

**手机 / 平板 PWA（v1.7.6）**：带 `manifest.webmanifest` + `sw.js` + 图标，≤850px 走窄屏布局（含 iPad 竖屏）。安卓 Chrome「安装应用」、华为鸿蒙浏览器「添加到桌面」、iPad Safari「添加到主屏幕」—— 标准 PWA 安装要 **HTTPS**（反代上证书）；`http://内网IP:3111` 只能加桌面快捷方式（还带地址栏）。授权按浏览器存储分开：iOS 主屏图标与 Safari 各要授权一次。

## 六家里每家「怎么算接好」

| 席位 | CLI 名 | 可执行文件 | 默认配置目录 | 常用入口协议 |
|---|---|---|---|---|
| Claude Code | claude | `~/.local/bin/claude` | `~/.claude/settings.json` | Anthropic Messages |
| Codex | codex | `~/.local/bin/codex` | `~/.codex/config.toml` | OpenAI Responses |
| Pi | pi | `~/.local/bin/pi` | `~/.pi/agent/models.json` + `settings.json` | OpenAI Chat |
| OpenCode | opencode | `~/.local/bin/opencode` | `~/.config/opencode/opencode.jsonc` | OpenAI Chat |
| Kimi Code | kimi | `~/.local/bin/kimi` | `~/.kimi-code/config.toml` | OpenAI Chat |
| MiniMax Code | mcode | `~/.local/bin/mcode` | `~/.minimax/config.yaml` | MiniMax 官方直连 |

在飞牛 fnOS（Debian 12 底，x86_64）实测可用。Node 需要 **≥ 22.19**（建议 24）。`mcode` 要求 `>=22.19 <23 || >=24 <27`。

## 第 1 步：自检（只读，什么都不改）

面板会自动发现 CLI，查找顺序：

1. 面板配置里显式写的路径（`~/.dsh/ai-panel-config.json` 的 `claudePath` 等，或启动参数）
2. `~/.local/bin` → `~/bin` → `$PATH`（冒号分隔）→ `/usr/local/bin`
3. npm 全局前缀：`~/.local`、`~/.npm-global`、`/usr/local` 下的 `bin/` 与 `node_modules/`
4. 各席位的**配置键**：`claudePath/codexPath/piPath/opencodePath/kimiPath/mcodePath`，
   工作目录键：`claudeCwd/codexCwd/piCwd/opencodeCwd/kimiCwd/mcodeCwd`

注意：systemd 起的面板进程 `PATH` 往往只有系统目录，所以面板**额外补了 `~/.local/bin`**；
**用户级安装优先于 `/usr/local/bin`**（`/usr/local/bin/claude` 可能是旧版）。

自检方式（任选其一）：

- 面板页面：右上角「体检」按钮；或
- `GET http://127.0.0.1:3111/dsh-ai-panel/health?probe=1`（返回每家 exists / version / cwd / hint）
- 命令行：`env -i PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" HOME=$HOME \
  node --input-type=module -e "import {probe} from './discover.js'; console.log(probe({}))"`

告诉用户哪家 ✔、哪家 ✘，不要贴原始 JSON。

## 第 2 步：装缺的 CLI（Linux / 飞牛）

**先问用户同意，再代跑。** 装完每家跑一次 `<命令> --version` 确认。

| CLI | Linux 安装命令（用户级，不需要 sudo） | 备注 |
|---|---|---|
| Claude Code | `npm i -g --prefix ~/.local @anthropic-ai/claude-code` | 装完是原生可执行文件，落在 `~/.local/bin/claude` |
| Codex | `npm i -g --prefix ~/.local @openai/codex` | |
| Pi | `npm i -g --prefix ~/.local --ignore-scripts @earendil-works/pi-coding-agent` | `--ignore-scripts` 是故意的，别去掉；也可用独立 launcher（见下） |
| OpenCode | `npm i -g --prefix ~/.local --allow-scripts=opencode-ai opencode-ai@latest` | 真正入口在 `node_modules/opencode-ai/bin/opencode` |
| Kimi Code | `curl -fsSL https://code.kimi.com/kimi-code/install.sh \| bash` | 官方脚本装的是原生单文件 `kimi` |
| MiniMax Code | `npm i -g --prefix ~/.local @minimax-ai/code@latest --registry=https://registry.npmjs.org/ --ignore-scripts=false --include=optional --allow-scripts=@minimax-ai/code,better-sqlite3` | 有原生模块 `better-sqlite3`，**必须用真 node 跑**；Node 版本有硬要求 |

Linux / 飞牛 注意事项：

- **不要 sudo 装**（没有 root 权限）。一律 `--prefix ~/.local`，可执行文件落到 `~/.local/bin`，
  这个目录已经在面板的搜索路径最前面。
- 飞牛应用中心升级会重建它的 node 目录：用系统 node 的全局包可能被清空；
  用户级 `--prefix ~/.local`（或独立 launcher）不受影响。
- `npm` 如果被配置成 root 前缀，先看 `npm config get prefix`；不要把 `--prefix` 指向
  已有安装根目录（会误删其它全局包 —— 历史踩坑）。
- 装完 `~/.local/bin` 若不在用户 shell PATH 里，建议让用户把它加进 `~/.bashrc`；
  但**面板不需要**（搜索路径里已含 `~/.local/bin`），不重启也能发现。
- Pi 的独立 launcher 形态：`~/.local/bin/pi` 是 bash 脚本，exec
  `~/.local/pi-runtime/node` 跑 `~/.local/pi-global/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`。
  如果在 `~/.local/bin/pi` 旁边找不到同目录 `node_modules/.../cli.js`，派塔台会直接把 launcher 本身当入口。
- mcode 装完是 `~/.local/bin/mcode`（npm 生成的 shim 或裸脚本）：面板会解析出真正的 `cli.js`，
  **用真 node 起**（`node` 或 `process.execPath`）。
- 装完 PATH 变了照理不需要重启面板（搜索路径含 `~/.local/bin`）；若装到了非常规位置，
  写进面板配置：见第 4 步。

## 第 3 步：配模型枢纽（每个席位怎么接）

本机所有走模型的席位都收敛到 **模型枢纽（apihub）** 一个入口：`http://127.0.0.1:3115`（网关），
管理面在 `http://127.0.0.1:3115` 的 `/admin/api/*`。派塔台的「模型枢纽」页可以管理渠道 / 模型 /
席位令牌 / ACL，**不需要手改 apihub**。各席位用自己独立的令牌（`zh-…`，见
模型枢纽数据目录下的 `seat_tokens.json` 或环境变量 `HUB_SEAT_TOKEN`）。

三个协议：`openai-chat`（pi / opencode / kimi）、`openai-responses`（codex）、`anthropic`（claude）。
**同一模型三种协议都要在枢纽里登记**，网关会按请求协议优先匹配原协议渠道。

逐家配置格式见 `references/<cli>.md`。总原则：

- **能用 CLI 自带的命令就用**（`mcode provider ...`、`claude` 登录等）；手写配置前**先备份**、
  **把要写的内容给用户看**、得到同意。
- key **绝不**回显、不写进代码 / git / 对话 / 台账 / 记忆。
- 面板**不写**任何一家的配置；只有在派塔台 UI 里「设为默认」时才写 claude/codex 的模型行（先备份）。
- 写完后用 `<cli> --version` + 一次真实问答验证（第 5 步）。

## 第 4 步：路径 / 工作目录对不上时（面板配置）

写 `~/.dsh/ai-panel-config.json`（派塔台自己的本机配置；不进 git，可随时改）：

```json
{
  "claudePath": "/home/<you>/.local/bin/claude",
  "claudeCwd": "/path/to/your/project",
  "extraSearchDirs": ["/opt/my-cli/bin"]
}
```

也可以走 HTTP 接口（**运行中立即生效，不重启**）：

```bash
curl -X POST http://127.0.0.1:3111/dsh-ai-panel/cli-setup \
  -H 'content-type: application/json' \
  -d '{"action":"apply","paths":{"claude":"/home/<you>/.local/bin/claude"},"cwds":{"claude":"/path/to/cwd"}}'
```

- `paths` / `cwds` 里的值必须**真实存在**，否则接口报错不写入。
- 空字符串 = 清掉该项，交回自动发现。
- 只写派塔台自己的配置，**不写任何 CLI 的配置文件**。
- 工作目录不存在时 `discover.effectiveCwd` 会回退到共享 `cwd` → 主目录。

## 第 5 步：验证

1. 体检/自检：每家 `exists:true`，`<cli> --version` 有版本号。
2. 真对话：在面板里发「你好，回复 ok」，看**有正文 + 正常结束 + 无 error**。
3. curl 直接打枢纽（用席位自己的 token + 协议端点，**流式**）：
   - claude：`POST :3115/v1/messages`（`x-api-key` / `Authorization: Bearer`，`anthropic-version: 2023-06-01`）
   - codex：`POST :3115/v1/responses`
   - pi/opencode/kimi：`POST :3115/v1/chat/completions`
   - 带 `stream: true`；200 + 有正文 + usage 里 `channel_id` 是期望的协议渠道。
4. 通过标准：有正文、无 4xx/5xx、无「上游返回空响应」。

## 常见问题

| 现象 | 怎么办 |
|---|---|
| 体检里「没装或路径不对」 | 按上面命令装；或 `cli-setup` 的 `paths` 写绝对路径 |
| 自动发现找到的是 `/usr/local/bin/claude` 旧版 | 面板搜索顺序 `~/.local/bin` 在前；若仍有问题在配置里显式写 `claudePath` |
| systemd 服务下找不到 CLI | `PATH` 不含 `~/.local/bin` —— 面板已补；仍不行就把路径写进 `~/.dsh/ai-panel-config.json` |
| 401 / 403 | key/令牌不对或没生效；检查 `~/.dsh/.credentials.yaml` 或环境变量 |
| 502 / 上游返回空响应 | 模型在枢纽里只登记了一个协议 → 三种协议都登记；换协议端点重试 |
| mcode 报 `NODE_MODULE_VERSION` | 用真 node 跑（面板已做）；手动跑别用 Electron-as-node |
| mcode 报 Node 版本不满足 | 它要求 `>=22.19 <23 \|\| >=24 <27` |
| mcode 报 `--permission ask requires an interactive host` | 无人值守只能用 `smart` / `full` / `off` |
| pi 起不来 / 找不到入口 | 检查 `~/.local/bin/pi` launcher 或装 `@earendil-works/pi-coding-agent` |
| 终端页签空白 | 面板对非 win32 用 `process.execPath` 跑 node；确认二进制可执行 |
| 工作目录不对 | `cli-setup` 的 `cwds` 写入 |
| 打开面板被跳到 `/login` | 正常：非本机要访问口令（首次启动打印，或看 `<数据目录>/ai-panel-auth.json` 的 `password`）；本机 `127.0.0.1` 免登录 |
| `/login` 说「这台设备还没有授权」 | 新设备先点「申请授权」拿授权码 → 在内网批准（侧栏「设备授权」/ 内网 `/devices` / `device-admin.mjs approve <码>`）；内网直接输对访问口令会自动授权（v1.7.9） |
| 设备授权页只显示一句话、没有名单 | 正常：外网（公网 IP）不能看名单也不能批准/吊销；回内网操作 |
| 忘了访问口令 | 看 `<数据目录>/ai-panel-auth.json` 的 `password`；或用 `PI_TOWER_PASSWORD` 重启固定 |
| 手机装不了 PWA / 没有「安装应用」 | 站点不是 HTTPS（Chrome 只在安全上下文允许安装）；反代上证书。`http://内网IP` 只能加快捷方式 |
| 飞书/自动任务不工作 | 自动任务走 `/dsh-ai-panel/bots`；飞书只开放六个席位 |

## 边界（别越线）

1. **不写任何一家的记忆库**；不改各 CLI 的身份/人格配置（`CLAUDE.md`、`AGENTS.md`、`system.md`）。
2. 不替用户申请账号；key 不回显；不写进代码 / git / 对话 / 台账。
3. 不代跑未经用户同意的安装命令。
4. 面板不判断对错、不替 agent 做决定 —— 只负责把任务交给 CLI 并呈现过程。
5. 发布包里没有任何一台机器的路径、用户名、内网地址或密钥。
6. 给 claude 的拒绝清单是运行时生成的 `~/.dsh/ai-panel-guardrails.claude.json`，只用于拒绝读凭据文件，不改 claude 配置。
