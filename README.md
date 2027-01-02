# Linux PI TOWER（派塔台 · Linux 版）

**一个界面，接入六个 AI 编程命令行助手**：Claude Code / Codex / Pi / OpenCode / Kimi Code / MiniMax Code。
独立运行（不依赖 DSH 客户端），自带 **模型枢纽（hub）** 与**内置装机技能**——把技能交给你的 agent，它就能替你装好 CLI、配好模型。

- 版本：`1.7.12`（语义化版本，唯一来源 `package.json`）
- 许可：MIT（见 [LICENSE](LICENSE)）
- 运行环境：Linux / 飞牛 fnOS（Debian 12 底，x86_64），Node ≥ 22.19（建议 24），无需桌面环境

> 本项目源于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的第三方插件
> `dsh-pi-tower`，本仓库是独立成型的 **Linux PI TOWER**（standalone 宿主，不依赖 DSH 客户端）。
> 与 DeepSeek 官方无关联，也未获其背书。

## 界面预览

**主界面 —— 席位调度台**：左侧选席位（六个 CLI agent），中间一句话派活。

![主界面：席位调度台](docs/screenshots/main.png)

**模型枢纽**：一个本地网关收拢六家的模型与通道，渠道 / 模型池 / 席位令牌 / 用量看板都在这一页。

![模型枢纽](docs/screenshots/hub.png)

---

## 一、它做什么

| 模块 | 说明 |
|---|---|
| **统一对话** | 像聊天一样给任意一家派任务：流式输出、会话续接、历史、导出 Markdown、审批卡片、思考折叠、待办与 diff；同一席位可按会话并发（claude / pi / opencode / kimi 各跑各的） |
| **访问保护** | 局域网/远程访问先到 `/login` 输访问口令（首次启动自动生成并存 `data/ai-panel-auth.json`；本机 127.0.0.1 免登录）；左下角「访问保护」可改口令 / 退出 |
| **设备授权（v1.7.9）** | 外网 / 其它设备即使知道口令也进不来：首次访问在 `/login` 点「申请授权」拿授权码 → 只能在内网批准（侧栏「设备授权」面板点批准、内网打开 `/devices`，或 `node standalone/device-admin.mjs approve <授权码>`）→ 批准后凭「口令 + 设备密钥」登录；侧栏「设备授权」面板可看谁在申请、谁已授权、随时吊销（吊销后那台设备立刻进不来）；`/login` 一屏三步（服务器地址 → 申请授权：授权码 + 灰着的 Token 输入框同屏 → 输 Token）；`/devices` 与设备管理接口只认内网（`isLanCall`：回环或私有网段）；外网打开不报错、也不显示名单，只给一句话「设备授权只能在内网（或本机）操作，外网访问此页不能授权」（侧栏「设备授权」面板同理）；待批准申请 15 分钟过期；**内网首次登录自动授权**（v1.7.9：第一次安装后 NAS 上没有浏览器，只能局域网打开；在 /login 输对访问 Token 就把这台设备自动加入白名单；外网仍必须先由内网批准）；**授权后长期有效**（会话 cookie 永不过期、每次使用自动续期，只有吊销设备或改口令才失效） |
| **手机 / 平板适配 + PWA（v1.7.6）** | ≤850px 窄屏布局（含 iPad 竖屏 768/820/834，横屏保留左侧栏）；`manifest.webmanifest`（含 `id` / `display_override`）+ `sw.js` + 180/192/512 图标，安卓 Chrome「安装应用」/ 华为鸿蒙浏览器「添加到桌面」/ iPad Safari「添加到主屏幕」可装成独立 App；输入框 16px 防放大、placeholder 13px 不折行（v1.7.7）；打开会话默认停在最新消息（v1.7.8）；切后台回来不再卡在「运行中」（v1.7.11）；模型选择器手机可上下滚（v1.7.11）；「设为默认」后思考深度滑块保持所选档位（v1.7.12） |
| **手机端体验（v1.7.1）** | 手机自动识别并降频轮询（12s/15s，回前台立即补刷）、静态资源与对话原文 gzip+ETag、消息区不出现横向滚动条、手机不画左下角「谁在飞」浮标；地址栏/软键盘变化时面板高度跟随（visualViewport）；输入框工具栏一行放下 |
| **状态栏实时刷新（v1.7.1）** | Claude 回合进行中实时更新轮数 / 步数 / tok/s / token / 缓存%，不用等本轮结束 |
| **手机黑屏修复（v1.7.2）** | iPhone 点输入框后整屏黑屏、打的字看不见 —— 软键盘弹出时 `visualViewport` 不只变矮还会往下滚（`offsetTop`），外壳同时跟随 `offsetTop` 固定到可视视口；手机打开面板不再自动弹键盘 |
| **产物卡片不误报（v1.7.2）** | 本轮产物卡片遇到 403（不在面板可读的工作区）不再红字说「文件已不在了」；读不到的文件不发卡片；席位工作区里的「配置」目录（含 API key / 令牌）继续拒绝读取 |
| **台账不当产物（v1.7.3）** | 席位每轮更新的当前态台账（`LEDGER.md`）不再被当成「本轮产物」发卡片：服务端收集 touched 文件时过噪音/敏感闸，前端正文抽路径也过滤 ledger / 台账 |
| **完成提醒 + 提示音** | 页面在后台时答完 / 出错 / 弹出审批卡发系统桌面通知，可选两声提示音（WebAudio 合成） |
| **全局搜索 / 命令面板** | `Ctrl/⌘+K` 跨六席搜会话与消息、快速切席位、新建对话，点结果自动跳转并定位到那条消息 |
| **统一终端** | 真终端（xterm + node-pty），每家一个页签；可回看 / 复制 / 同步到对话 |
| **模型枢纽（hub）** | 内置的本地 LLM 网关：一个入口（`/v1/chat/completions`、`/v1/responses`、`/v1/messages`）收拢六家模型；渠道 / 模型池 / 席位令牌 / 模型 ACL / 用量看板，在「模型枢纽」页里管理 |
| **交付产物** | agent 写出的文件、这一轮新改的文件变成可点开的卡片：文本 / 代码 / 图片 / 视频 / 音频 / PDF / 网页内嵌预览 |
| **体检与自动任务** | 体检（`/health`）看每家 CLI 装没装、工作目录对不对、上次失败原因；自动任务（`/bots`）定时或监听目录触发 |
| **内置飞书 IM（可选）** | 五个席位可扫码接入机器人：飞书消息由该席位回答并回发，与电脑端共用同一会话 |
| **自动发现** | 装好即用：`~/.local/bin` → `~/bin` → `$PATH` → `/usr/local/bin` → npm 全局前缀，找不到会告诉你怎么装 |
| **内置技能 + AI 帮装** | `skills/pi-tower/`（六席各一份对接分册 + 枢纽速查，技能 1.2.0：含起服务 / 访问口令 / 设备授权 / 第一次怎么进 / 手机 PWA）；体检面板里「AI 帮装」把手册交给当前 agent，由它代你装 CLI / 写配置 / 验证 |

面板只做接入与呈现，**不替任何一家做决定**：各家自己的模型与权限仍由它们自己的配置决定。

---

## 二、快速开始

### 1. 准备

- Node ≥ 22.19（建议 24）
- 一个模型 API（上游或你自己的统一网关）
- 可选：六家 CLI 任意安装（不装也能打开面板，体检会告诉你缺什么）

### 2. 安装

```bash
# 1) 取得本仓库（git clone 或下载解压）
git clone <本仓库地址> linux-pi-tower
cd linux-pi-tower

# 2) 装 npm 依赖（node-pty 是原生模块，必须本机编译）
npm i

# 3) 起模型枢纽（可选，但推荐：六家共用一个模型入口）
cd hub
go build -trimpath -o ../bin/apihub ./cmd/hub      # 需要 Go 1.27+
../bin/apihub -addr 127.0.0.1:3115 -db ./data/hub.db -key ./data/hub.key
cd ..

# 4) 起派塔台
node standalone/server.mjs        # 默认 http://127.0.0.1:3111
```

打开 `http://127.0.0.1:3111`。右上角「体检」看每家 CLI 的状态；「模型枢纽」页管理渠道、模型池与席位分配。

### 第一次装好怎么进（重要：第一次必须从内网 / 局域网进）

设备授权默认要求「先授权、再输口令」。但 NAS 上通常**没有浏览器**，第一次装好只能从局域网（或本机）打开 —— 一上来就要「申请码 → 内网批准」会把自己卡在门外。第一次请按下面任一条路走：

1. **局域网（或本机）输访问口令 → 自动授权这台设备**（推荐）
   - 同一 Wi-Fi 下用手机/电脑浏览器打开 `http://<NAS 的局域网 IP>:3111`（或反代域名，只要客户端 IP 是内网）；
   - 登录页显示「你现在在内网 —— 输入访问 Token 即可自动授权这台设备」；
   - 输入首次启动时打印的访问口令（`data/ai-panel-auth.json` 里的 `password`，或用 `PI_TOWER_PASSWORD` 固定）—— 输对就自动把当前设备加入白名单，以后这台设备凭口令登录即可（cookie 长期有效，服务端吊销才失效）；
   - 本机 `127.0.0.1` 本来就免登录免授权，这一步是为局域网里的第一台设备准备的。
2. **先接好飞书，再让智能体批准**（不方便开局域网时）
   - 装好后先把至少一个席位的飞书 IM 接好（侧栏「飞书」扫码），用飞书给那个席位发消息让它跑 `node standalone/device-admin.mjs approve <申请码>`；
   - 或让内网的人打开 `/devices`、或侧栏「设备授权」面板点批准。
3. **命令行批准**（本机 / SSH 到 NAS）
   - 新设备在 `/login` 点「申请授权」拿 8 位授权码，在 NAS 上跑：
     ```bash
     node standalone/device-admin.mjs pending          # 看申请码
     node standalone/device-admin.mjs approve A7K2-9M4Q
     node standalone/device-admin.mjs list             # 看已授权
     node standalone/device-admin.mjs revoke <设备id>   # 吊销（立刻失效）
     ```

注意：
- **外网（公网 IP 经反代）永远不能自动授权**，也不能批准/吊销；外网设备必须先由内网（第 1/2/3 条）批准，再输口令登录。
- 内网自动授权只认「输对访问口令」：口令错了不会授权任何设备。
- 装好并登录后，侧栏「设备授权」面板可随时看谁在申请、谁已授权、吊销谁。
- 旧版本升级后旧 cookie 会失效，需重新授权一次（本机 127.0.0.1 不受影响）。

### 3. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PI_TOWER_PORT` | `3111` | 派塔台监听端口 |
| `APIHUB_UPSTREAM` | `http://127.0.0.1:3115` | 模型枢纽地址（派塔台 `/v1/*`、`/admin/api/*` 反代到这里） |
| `PI_TOWER_CWD` | 当前目录 | 默认工作目录（各席位可用 `~/.dsh/ai-panel-config.json` 的 `claudeCwd` 等单独覆盖） |
| `PI_TOWER_DATA` | `<项目目录>/data` | 派塔台数据目录（访问口令、飞书凭据、共享线程、桌面状态） |
| `PI_TOWER_EXTRA_ARTIFACT_ROOTS` | 空 | 产物接口额外允许只读的根目录（冒号分隔的绝对路径）；各席位工作目录之外、但交付物会落盘的地方写这里 |
| `PI_TOWER_PASSWORD` | 自动生成 | 固定访问口令（不设则首次启动生成随机口令并保存到 `<数据目录>/ai-panel-auth.json`） |
| `PI_TOWER_AUTH` | 启用 | 设为 `off` 关闭访问鉴权（排障用） |
| `HUB_ADMIN_TOKEN_FILE` | `<数据目录>/hub.tok` | 模型枢纽管理令牌文件 |

### 4. systemd（可选）

仓库内 `pi-tower.service` 是模板：把 `User`、`WorkingDirectory`、`ExecStart` 里的 `<your-user>` 改成你的用户名与路径后：

```bash
sudo cp pi-tower.service /etc/systemd/system/pi-tower.service
sudo systemctl daemon-reload
sudo systemctl enable --now pi-tower
```

---

## 三、模型枢纽（hub）

`hub/` 是模型枢纽的完整源码（Go 单二进制，纯 Go SQLite，无 CGO 依赖）：

- **三种协议入口**：`/v1/chat/completions`、`/v1/responses`、`/v1/messages`（+ `/v1/models`、`/v1/messages/count_tokens`）
- **渠道 / 模型池**：渠道 = 协议 + baseURL + 上游 key（AES 加密存库）+ 优先级 + 启用开关；模型 = 渠道 + 上游模型 id + 显示名
- **席位令牌**：每个席位一个 agent、各自独立的 `zh-…` 令牌（库里只存哈希与尾号）
- **模型 ACL / 默认模型**：每席可单独设置允许的模型与默认模型；越权返回 403
- **同协议优先**：请求走哪条协议，就优先用原生支持该协议的渠道，不跨协议转换
- **流式**：同协议 SSE 原样透传；跨协议真流式翻译（文本增量、工具调用参数增量、思考 / usage / finish）
- **稳定性**：上游 429/5xx 自动重试；HTTP 200 空壳不当成功（重试后仍空则换渠道 / 502）；上游报错统一成 OpenAI 风格错误体
- **用量记账**：每次请求记录席位、模型、渠道、token、耗时、状态码、错误摘要

构建：`cd hub && go build -trimpath -o ../bin/apihub ./cmd/hub`（Go 1.27+）
测试：`cd hub && go test ./...`

> 模型枢纽也单独开源：<https://github.com/chinaantonyfeng/dsh-apihub>（网关核心）。

---

## 四、内置技能（给用户自己的 agent 读）

`skills/pi-tower/` 是一套**装机与对接手册**，任何 AI agent 读完就能替用户把环境配好：

| 文件 | 内容 |
|---|---|
| `SKILL.md` | 总手册：用户要提供什么、起派塔台与第一次怎么进（访问口令 / 设备授权 / 手机 PWA）、六家怎么算接好、装 CLI、配模型枢纽、路径对不上时怎么改、验证、常见问题、边界 |
| `references/claude.md` | Claude Code 对接（`settings.json` 的 env 块） |
| `references/codex.md` | Codex 对接（`config.toml` 的 model_provider） |
| `references/pi.md` | Pi 对接（`models.json` + `settings.json`） |
| `references/opencode.md` | OpenCode 对接（`opencode.jsonc`） |
| `references/kimi.md` | Kimi Code 对接（`config.toml` + `KIMI_MODEL_*` 覆盖） |
| `references/mcode.md` | MiniMax Code 对接（直连 MiniMax 官方） |
| `references/hub.md` | 模型枢纽对接速查（三协议端点、令牌、ACL） |

**怎么用**：

- 面板内：体检面板每个席位有「AI 帮装」按钮 —— 把该席位的手册 + 当前自检结果作为一条消息发给当前 agent，由它按手册装 CLI / 写配置 / 验证。
- 面板外：把你的 agent 指到 `skills/pi-tower/SKILL.md`，说「照这个技能帮我把派塔台装好」。
- HTTP：`GET /dsh-ai-panel/cli-setup?cli=claude`（手册全文）、`?prompt=1`（给 AI 的提示词）；
  `POST /dsh-ai-panel/cli-setup`（`{action:"apply", paths, cwds}`，运行中立即生效）。

---

## 五、目录

| 路径 | 内容 |
|---|---|
| `standalone/server.mjs` | Linux 独立宿主：静态页 + `/dsh-ai-panel/*` 路由 + 反代模型枢纽 + 访问鉴权 |
| `standalone/auth.mjs` | 访问口令：登录页、签名 cookie、失败限速、改口令 |
| `standalone/manifest.webmanifest` / `standalone/sw.js` | PWA：添加到主屏幕、只缓存外壳的 service worker |
| `index.js` | 服务端：六家 CLI 的接入、路由、自动发现、技能 |
| `client.js` | 面板前端（React，单文件） |
| `hub/` | 模型枢纽源码（Go） |
| `hub-admin.js` | 模型枢纽管理代理（派塔台「模型枢纽」页的后端） |
| `feishu-im.js` | 内置飞书 IM：共享线程、长连接、扫码创建机器人 |
| `discover.js` | 在本机寻找已安装 CLI |
| `artifacts.js` | 交付产物只读服务（预览、清单） |
| `model-hub.js` | 模型中心（通道 / 模型目录） |
| `updates.js` | 各家 CLI 新版本检查（只读，不自动升级） |
| `desktop-state.js` | 桌面状态镜像（会话 / 设置） |
| `skills/pi-tower/` | 内置装机技能 |
| `icons/` | 六家 CLI 图标（第三方，见 THIRD_PARTY_NOTICES） |
| `static/` | 捆绑前端资源（xterm / OpenUI，见 THIRD_PARTY_NOTICES） |
| `docs/DETAIL.md` | 详细说明 |

---

## 六、许可与声明

- [LICENSE](LICENSE) —— MIT
- [OPEN_SOURCE_POLICY.md](OPEN_SOURCE_POLICY.md) —— 完全开源；可修改、可再分发、可商用，**须注明出处**
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) —— 第三方代码、图标与商标声明

本项目与 DeepSeek、Anthropic、OpenAI、Nous Research、MiniMax、Moonshot 及本项目接入的各 CLI 厂商**无关联**，
未获其授权或背书。所有被接入的命令行工具由用户自行安装、使用并承担相应费用与条款。
