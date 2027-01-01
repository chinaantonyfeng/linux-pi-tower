/**
 * AI panel: left-sidebar entries that drive the local Claude Code / Codex CLIs.
 *
 * Streaming, multi-turn, and tool activity:
 *   POST /dsh-ai-panel/chat  { cli, prompt, sessionId?, history?, cwd? }
 *   -> text/event-stream of  data: {"kind":"session"|"text"|"tool"|"result"|"error"|"done", ...}
 *
 * The CLIs stay independent programs: claude runs with --output-format
 * stream-json and resumes with --resume; codex runs with --json and gets the
 * conversation replayed into its prompt (its resume subcommand is not used here).
 *
 * @module ai-panel
 */

import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { Readable, Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { AGENTS, probe as probeAgents, resolveShim, effectiveCwd } from './discover.js'
import { registerArtifactRoutes, resolveArtifact, classifyArtifact, isDeniedName, isDeniedSegment, isNoiseArtifactDir, isNoiseArtifactFile } from './artifacts.js'
import { createFeishuIm, FEISHU_SEATS } from './feishu-im.js'
import { createDesktopStateStore, DESKTOP_SEATS } from './desktop-state.js'
import { createUpdateChecker, probeInstalledVersions } from './updates.js'
import {
  HUB_CLIS, credentialValue, hubOptions, hubProviderOf, hubProviders, refreshRouterCatalog,
} from './model-hub.js'
import {
  hubSnapshot, saveChannel, deleteChannel, saveModel, deleteModel, saveSeatAssignment, ensureHubSeats,
} from './hub-admin.js'
import { panelVersion, PANEL_EDITION } from './version.js'

// node-pty is a native addon installed into this package's own node_modules; it
// is optional so a missing build degrades to "terminal tab unavailable" instead
// of taking the whole panel down.
const requireFromPanel = createRequire(import.meta.url)
let nodePty = null
try { nodePty = requireFromPanel('node-pty') } catch { /* not installed */ }

/** Live PTY sessions: id -> { pty, res } (one per terminal tab). */
const PTY_SESSIONS = new Map()

export const name = 'ai-panel'
export const inject = ['webServer']

const DEFAULTS = {
  /**
   * ★ 发布包里**不写任何一台机器的路径**：留空 = 自动发现（PATH / npm 全局目录 /
   * 常见安装位置）。要固定某一家，用 `ai_panel_setup` 写进面板自己的配置，或写进
   * 面板的本机配置文件 `~/.dsh/ai-panel-config.json`（见 readLocalConfig）。
   */
  claudePath: '',
  /** Our own deny list, merged into the CLI's settings (never instead of them). */
  claudeGuardrails: '',
  codexPath: '',
  /** Default working directory for a task; the CLI inherits nothing else. */
  cwd: '',
  /**
   * 判定「卡住」的唯一依据是**进程还在不在**，不是它多久没说话。
   * 一个长任务在一条命令里待上半小时是正常的工作状态（pi 跑 OCR、codex 跑构建
   * 都是这样），静默≠卡住，所以默认**不按静默杀**（0 = 关）。真要上限就显式
   * 配一个毫秒数；进程自己退出、用户点停止、插件卸载这三条路都不受影响。
   */
  idleTimeoutMs: 0,
  /** Legacy name for the same knob; still read when idleTimeoutMs is absent. */
  timeoutMs: 0,
  /**
   * 没人看了（浏览器断开）时，这一轮最多再让它跑多久。默认 2 小时：够跑完一个
   * 长任务，又不至于留下永久的僵尸进程。
   */
  orphanCapMs: 2 * 60 * 60_000,
  /** Per-CLI working directories; when they exist they win over the shared cwd. */
  codexCwd: '',
  claudeCwd: '',
  /** Pi coding agent (npm @earendil-works/pi-coding-agent): JSON event stream. */
  piPath: '',
  piCwd: '',
  /** OpenCode (sst/opencode): one real exe, `run --format json` streams events. */
  opencodePath: '',
  opencodeCwd: '',
  /** Kimi Code CLI (MoonshotAI/kimi-code): one native exe, `-p --output-format stream-json`. */
  kimiPath: '',
  kimiCwd: '',
  /**
   * MiniMax Code CLI (npm @minimax-ai/code, command `mcode`): `mcode exec
   * --output-format stream-json` prints one JSON object per line. Its entry is
   * the package's own cli.js, so the discovered install is an npm `.cmd` shim.
   */
  mcodePath: '',
  mcodeCwd: '',
  /**
   * mcode's data root (`MINIMAX_DATA_DIR`). Empty = let it use its default
   * (`~/.minimax`), which the desktop app also reads — so a panel-driven
   * version bump can migrate the config the desktop app depends on. Pointing
   * this at a private directory keeps the two installs fully separate.
   */
  mcodeDataDir: '',
  /** Safety caps for one mcode run (`--timeout` / `--max-steps`); '' / 0 = off. */
  mcodeTimeout: '30m',
  mcodeMaxSteps: 100,
  /** Extra directories to search (binaries) / treat as npm prefixes (packages). */
  extraSearchDirs: [],
  /**
   * 交付产物接口（/dsh-ai-panel/file、/artifacts、/open）额外允许的只读根目录
   * （绝对路径）。各家工作目录之外、但交付物会落盘的地方（如 17 号 mcode 的私有
   * 工作区）写在这里；不放行就会被 resolveArtifact 拒成 403。
   */
  extraArtifactRoots: [],
  maxHistoryChars: 12_000,
  mmxConfigPath: '',
}

/**
 * 面板的**本机配置**：`~/.dsh/ai-panel-config.json`。
 *
 * 发布包里不能带任何一台机器的路径，所以「这台机器把各家装在哪」写在这里 ——
 * 它是面板自己的文件（和 `ai-panel-personas.json` / `ai-panel-bots.json` 一起放），
 * 不进包、不进 git、也不碰任何一家的内部配置。
 * 优先级：面板配置页（rawConfig）> 本机配置 > 内置默认（空）。
 */
const LOCAL_CONFIG_FILE = () => path.join(os.homedir(), '.dsh', 'ai-panel-config.json')

function readLocalConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(LOCAL_CONFIG_FILE(), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Which directory a CLI should work in: an explicit request wins, then the
 * per-CLI setting, then the shared default, then this process's own cwd.
 * The two CLIs do not have to share a directory.
 */
function resolveCwd(config, cli, raw) {
  const explicit = raw && fs.existsSync(String(raw)) ? String(raw) : undefined
  if (explicit) return explicit
  return effectiveCwd(config, cli).cwd
}

/** How each CLI is launched as its own interactive TUI inside a PTY. */
/**
 * A pty that runs JavaScript needs a REAL node.exe, not Electron's bundled one.
 * Verified 2026-12-01: Electron-as-node (`DeepSeek Harness.exe` with
 * ELECTRON_RUN_AS_NODE=1) writes NOTHING to a ConPTY — a bare `console.log`
 * probe produced 0 bytes and exit 0 — while the same script under
 * `C:\Program Files\nodejs\node.exe` printed normally. That is why pi's
 * terminal tab "connected" and then instantly exited while claude/codex
 * (own binaries) worked. Pipes are unaffected, which is why turns were fine.
 */
function nodeForPty() {
  // Windows 找 node.exe；Linux / 飞牛 NAS（fnOS）找无后缀的 node，或直接返回当前进程 node
  if (process.platform !== 'win32') return process.execPath
  const fromPath = String(process.env.PATH ?? '')
    .split(path.delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean)
    .map((dir) => path.join(dir, 'node.exe'))
    .find((file) => { try { return fs.existsSync(file) } catch { return false } })
  if (fromPath) return fromPath
  for (const file of [
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
  ]) {
    try { if (fs.existsSync(file)) return file } catch { /* keep looking */ }
  }
  return process.execPath
}

function ptySpecRaw(cli, config, session, opts = {}) {
  const base = { ...process.env }
  const vt = vectideKey()
  if (vt) base.VECTIDE_API_KEY = vt
  // 模型中心：三条通道的 key 终端也要带上。各家的 provider 段写的是 `env_key`
  // （codex: MINIMAX_GO_API_KEY / VECTIDE_API_KEY / TELEAI_API_KEY），只给对话
  // 路径注入、不给 pty 注入时，终端能起来但一发消息就报
  // `ERROR: Missing environment variable: MINIMAX_GO_API_KEY` —— 用户看到的就是
  // 「模型有问题、没法对话」。值只在 DSH 凭据库里，这里按名字取。
  if (HUB_CLIS.includes(cli)) {
    for (const provider of hubProviders(config)) {
      const value = credentialValue(provider.apiKeyEnv)
      if (value) base[provider.apiKeyEnv] = value
    }
  }
  // Carrying the panel's session id into the TUI is what makes the terminal
  // pick up where the chat left off instead of starting a blank conversation.
  const resume = typeof session === 'string' && session.trim() ? session.trim() : ''
  if (cli === 'claude') {
    // Claude reads its provider from its own settings.json; no extra env needed.
    return { file: config.claudePath, args: resume ? ['--resume', resume] : [], env: base }
  }
  if (cli === 'pi') {
    const entry = path.join(path.dirname(config.piPath), 'node_modules', '@earendil-works',
      'pi-coding-agent', 'dist', 'bundle', 'cli.js')
    const env = { ...base, ELECTRON_RUN_AS_NODE: '1' }
    delete env.MINIMAX_API_KEY
    // On this Linux host pi is installed as a self-contained launcher script
    // (own node runtime + private pi-global package), not beside a sibling
    // `node_modules`; in that layout the launcher itself is the entry.
    if (!fs.existsSync(entry)) {
      return { file: config.piPath, args: resume ? ['--session-id', resume] : [], env }
    }
    return { file: nodeForPty(), args: resume ? [entry, '--session-id', resume] : [entry], env }
  }
  if (cli === 'codex') {
    const env = { ...base }
    const home = codexHome(config.codexPath)
    if (home) env.CODEX_HOME = home
    const key = minimaxKey(config)
    if (key && !env.MINIMAX_API_KEY) env.MINIMAX_API_KEY = key
    // 终端和聊天面板用同一个模型/思考档：面板上选了就显式传 -m，没选就跟
    // config.toml 的默认走（两条线看到的才是同一个 18 号）。
    const model = typeof opts.model === 'string' ? opts.model.trim().slice(0, 120) : ''
    const thinking = typeof opts.thinking === 'string' ? opts.thinking.trim().slice(0, 12) : ''
    // ★ 2026-12-21 统帅反馈「UI 里对话，CLI 里没有任何对话」：2026-12-20 为躲
    //   写锁把 codex 终端的 resume 删了（终端一律开新会话），于是聊天面板谈完
    //   的会话在终端页签里完全看不到。现在把 resume 放回去：终端页签打开的
    //   就是聊天那条线程。写锁只在终端页签开着时存在 —— 切回对话时页签卸载、
    //   PTY 被 kill，锁随之释放（实测 TUI kill 后 `codex exec resume` 立即恢复）。
    //   没显式选模型时按这条会话记录里的模型传，免得 codex 以模型不一致拒绝 resume。
    let effectiveModel = model
    if (resume && home && !effectiveModel) effectiveModel = codexSessionModel(home, resume)
    const args = []
    if (effectiveModel) {
      args.push('-m', effectiveModel, '-c', 'model_provider="hub"')
      const hubProvider = hubProviderOf(config, effectiveModel)
      if (hubProvider && hubProvider.key === 'teleai') args.push('-c', 'web_search="disabled"')
    }
    if (thinking && thinking !== 'default') args.push('-c', `model_reasoning_effort="${thinking}"`)
    if (resume) args.push('resume', resume)
    return { file: config.codexPath, args, env }
  }
  if (cli === 'opencode') {
    // Its own TUI; `-s <id>` opens an existing session instead of a new one.
    return {
      file: config.opencodePath,
      args: resume ? ['-s', resume] : [],
      env: { ...base },
    }
  }
  if (cli === 'kimi') {
    // Kimi Code TUI; `--session <id>` opens the existing session.
    // 模型/思考与对话共用同一条 KIMI_MODEL_* 环境变量覆盖（不改 kimi 的 config.toml）：
    // `-m` 只能指向 config.toml 里已声明的别名，枢纽里的模型（尤其 kimi-k3.2-flash）没声明就会报错。
    const env = { ...base }
    const args = []
    const kimiModel = typeof opts.model === 'string' ? opts.model.trim() : ''
    const kimiThinking = typeof opts.thinking === 'string' ? opts.thinking.trim() : ''
    const kimiTargetModel = kimiModel || (kimiThinking ? String(kimiModels(config).current || '').replace(/^hub\//, '') : '')
    if (kimiTargetModel || kimiThinking) {
      const provider = hubProviderOf(config, kimiModel) ?? hubProviders(config)[0] ?? null
      const baseRaw = provider?.openaiBaseUrl || 'http://127.0.0.1:3115/v1'
      const baseUrl = /\/v1\/?$/.test(baseRaw) ? baseRaw : `${baseRaw.replace(/\/+$/, '')}/v1`
      const keyValue = kimiSeatKey(config) || (provider?.apiKeyEnv && credentialValue(provider.apiKeyEnv)) || ''
      if (kimiTargetModel) {
        env.KIMI_MODEL_NAME = kimiTargetModel.replace(/^hub\//, '')
        env.KIMI_MODEL_BASE_URL = baseUrl
        if (keyValue) env.KIMI_MODEL_API_KEY = keyValue
        env.KIMI_MODEL_PROVIDER_TYPE = 'kimi'
        env.KIMI_MODEL_CAPABILITIES = 'tool_use,always_thinking'
        env.KIMI_MODEL_MAX_CONTEXT_SIZE = '500000'
        if (!env.KIMI_MODEL_MAX_OUTPUT_SIZE) env.KIMI_MODEL_MAX_OUTPUT_SIZE = '32768'
      }
      if (kimiThinking && ['off', 'low', 'medium', 'high', 'xhigh', 'max'].includes(kimiThinking)) {
        env.KIMI_MODEL_THINKING_EFFORT = kimiThinking
      }
    }
    if (resume) args.push('--session', resume)
    return { file: config.kimiPath, args, env }
  }
  if (cli === 'mcode') {
    // Its own TUI; `--session <id>` opens an existing session instead of a new
    // one (same id the chat turns carry, so the terminal picks the thread up).
    const env = { ...base }
    // The terminal must live in the same data root as the chat turns; otherwise
    // it would sign in / read config from the shared default directory.
    const dataDir = typeof config.mcodeDataDir === 'string' ? config.mcodeDataDir.trim() : ''
    if (dataDir) {
      env.MINIMAX_DATA_DIR = dataDir
      env.MAVIS_DATA_DIR = dataDir
    }
    const resumeArgs = resume ? ['--session', resume] : []
    // A configured entry may be the package's cli.js itself (private prefix
    // install). ConPTY cannot host a script, and resolveShim finds no `.cmd`
    // there, so hand it to the real node.exe — exactly like pi / openclaw.
    if (/\.(c|m)?js$/i.test(String(config.mcodePath ?? ''))) {
      return { file: nodeForPty(), args: [config.mcodePath, ...resumeArgs], env }
    }
    return { file: config.mcodePath, args: resumeArgs, env }
  }
  return null
}

/**
 * The terminal tab must run something a ConPTY can host: a discovered install is
 * often an npm `.cmd` shim (which node-pty cannot launch), so run what the shim
 * actually runs — with a REAL node.exe, never Electron's.
 */
function ptySpec(cli, config, session, opts = {}) {
  const spec = ptySpecRaw(cli, config, session, opts)
  if (!spec) return null
  const shim = resolveShim(spec.file)
  if (!shim) return spec
  if (/\.exe$/i.test(shim)) return { ...spec, file: shim }
  return { ...spec, file: nodeForPty(), args: [shim, ...spec.args] }
}

/**
 * Is the process behind a remembered child handle still there? `exitCode`
 * stays null when the child was killed from outside, so the panel would keep
 * refusing new turns with "上一轮还在跑" while nothing runs.
 */
function processAlive(pid) {
  if (!Number.isFinite(Number(pid)) || Number(pid) <= 0) return false
  try {
    process.kill(Number(pid), 0)
    return true
  } catch (error) {
    // EPERM means it exists but belongs to someone else — still alive.
    return error?.code === 'EPERM'
  }
}

/** Codex is configured against the MiniMax provider and aborts without this key. */
function minimaxKey(config) {
  if (process.env.MINIMAX_API_KEY) return process.env.MINIMAX_API_KEY
  const file = config.mmxConfigPath || path.join(os.homedir(), '.mmx', 'config.json')
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const key = parsed.api_key ?? parsed.apiKey
    return typeof key === 'string' && key.length > 10 ? key : undefined
  } catch {
    return undefined
  }
}

/**
 * The panel's own deny list for Claude, applied with --settings so it merges
 * with (not replaces) whatever the project already configured.
 *
 * ★ Generated on this machine, never shipped: a static file full of one
 * developer's paths protects nobody else (and publishes their layout). These
 * rules are the user's own credential files under their home directory plus the
 * secret files the panel knows about inside the working directories it runs in.
 */
const GUARDRAILS_FILE = () => path.join(os.homedir(), '.dsh', 'ai-panel-guardrails.claude.json')

function guardrailRules(config) {
  const home = os.homedir()
  const rules = [
    path.join(home, '.dsh', '.credentials.yaml'),
    path.join(home, '.mmx', 'config.json'),
  ]
  const dirs = new Set()
  for (const key of ['cwd', 'claudeCwd', 'codexCwd', 'piCwd', 'opencodeCwd', 'kimiCwd', 'mcodeCwd']) {
    const dir = String(config?.[key] ?? '').trim()
    if (dir && fs.existsSync(dir)) dirs.add(dir)
  }
  for (const dir of dirs) {
    rules.push(path.join(dir, 'tools', 'kb', 'kb-secret.env'))
    rules.push(path.join(dir, 'memory-db', 'db-secret.env'))
    rules.push(path.join(dir, 'memory-db', 'db-secret.env.*'))
  }
  return rules
}

export function claudeGuardrailsPath(config) {
  const explicit = String(config?.claudeGuardrails ?? '').trim()
  if (explicit) return fs.existsSync(explicit) ? explicit : ''
  const payload = {
    permissions: {
      deny: [
        ...guardrailRules(config).map((rule) => `Read(${rule})`),
        'Bash(git push:*)',
        'Bash(npm publish:*)',
      ],
    },
  }
  const text = `${JSON.stringify(payload, null, 2)}\n`
  const file = GUARDRAILS_FILE()
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return file
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text, 'utf8')
    return file
  } catch {
    return ''
  }
}

/** The vectide key lives in DSH's credential store; both CLIs need it in env. */
function vectideKey() {
  // The credential store wins on purpose: a stale VECTIDE_API_KEY left in the
  // user's environment (a DSH process started hours ago keeps its own copy)
  // answers 401 on vectide, and that is what the panel would otherwise pass on.
  try {
    const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const m = raw.match(/^\s*VECTIDE_API_KEY:\s*(\S+)\s*$/m)
    if (m && m[1].length > 10) return m[1]
  } catch { /* no store: fall through to the environment */ }
  return process.env.VECTIDE_API_KEY
}

/**
 * TeleAI (Xing4.1) key: same store, same read rule as vectide's. The four CLIs
 * that can reach it name it `TELEAI_API_KEY` in their own config (`{env:…}` in
 * opencode, `$TELEAI_API_KEY` in pi, an env reference in openclaw, `env_key` in
 * codex), so the panel only has to put it in the child's environment.
 */
function teleaiKey() {
  try {
    const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const m = raw.match(/^\s*TELEAI_API_KEY:\s*(\S+)\s*$/m)
    if (m && m[1].length > 10) return m[1]
  } catch { /* no store: fall through to the environment */ }
  return process.env.TELEAI_API_KEY
}

/**
 * Which provider a codex model belongs to, from the panel's own catalogue
 * (`models.json` in CODEX_HOME). codex selects a provider globally, so a model
 * that lives on a non-default provider needs `-c model_provider=…` alongside
 * `-m`; entries may also say `web_search: "disabled"` for providers that reject
 * codex's built-in search tool. No catalogue entry ⇒ no extra flags, which is
 * exactly the old behaviour.
 */
function codexModelRoute(home, model) {
  if (!home || !model) return null
  try {
    const json = JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))
    const entry = (json.models ?? []).find((item) => item && item.slug === model)
    if (!entry || typeof entry.provider !== 'string' || !entry.provider) return null
    return {
      provider: entry.provider,
      webSearch: typeof entry.web_search === 'string' ? entry.web_search : '',
    }
  } catch { return null }
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch (error) { reject(error) }
    })
    req.on('error', reject)
  })
}

/**
 * 发 JSON：大响应默认 gzip，带 ETag（浏览器带 if-none-match 且没变就 304，不重传）。
 * 桌面镜像 4.7MB → 去重后 0.29MB → gzip 后 ~50KB：浏览器 6 个连接槽不会再被大包堵死。
 */
function sendJson(req, res, payload, { cache = false } = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', cache ? 'private, no-cache' : 'no-store')
  if (cache) {
    const etag = `"${createHash('sha1').update(body).digest('hex').slice(0, 16)}"`
    res.setHeader('etag', etag)
    if (req.headers['if-none-match'] === etag) {
      res.statusCode = 304
      res.end()
      return
    }
  }
  const accept = String(req.headers['accept-encoding'] || '')
  if (body.length > 32 * 1024 && /\bgzip\b/.test(accept)) {
    const gz = zlib.gzipSync(body)
    res.setHeader('content-encoding', 'gzip')
    res.setHeader('vary', 'accept-encoding')
    res.setHeader('content-length', gz.length)
    res.end(gz)
    return
  }
  res.setHeader('content-length', body.length)
  res.end(body)
}

/** Decode a `data:image/...;base64,` URL the browser sent; null when unusable. */
function parseImageData(value) {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(value ?? '').trim())
  if (!match) return null
  const mediaType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1]
  let buffer
  try { buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64') } catch { return null }
  if (!buffer.length || buffer.length > 4_000_000) return null
  return { mediaType, buffer }
}

const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }

/**
 * Kill the CLI and everything it spawned. On Windows `child.kill()` only ends
 * the wrapper; the grandchildren keep running and keep codex's thread lock
 * alive ("already has an active writer" on the next resume).
 */
function killTree(child) {
  if (!child || child.killed || !child.pid) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    }
  } catch {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

/**
 * Every CLI run this plugin started, and which CLI is busy right now.
 *
 * Two things go wrong without these: a second run for the same CLI collides
 * with the first (codex: "already has an active writer"), and reloading the plugin used to leave
 * the old children running forever — still holding that lock — because the
 * request handler and its watchdog were torn down but the process was not.
 */
const LIVE_CHILDREN = new Set()
/**
 * ★ 2026-12-31：同一个席位按「会话线程」分槽（cli -> Map(threadKey -> child)）。
 * 同一条会话同一时间只能跑一个（同一个 CLI session 不能被两个进程同时 resume）；
 * 不同的会话各自起进程、互不等待。只有会话互不共享存储的 CLI 放得开
 * （CONCURRENT_THREAD_CLIS）；codex（thread store / state db 写锁）和 mcode 仍整席串行。
 */
const BUSY_CLI = new Map()
const CONCURRENT_THREAD_CLIS = new Set(['claude', 'pi', 'opencode', 'kimi'])

/** 这个子进程还算「在跑」吗（退出/被杀/已收尾/进程没了都算不在跑）。 */
function childRunning(child) {
  return Boolean(child) && child.exitCode === null && !child.killed && !child.turnSettled && processAlive(child.pid)
}

/** 某席位某线程槽里正在跑的 child（没有 / 已死 → null，顺手清掉死条目）。 */
function busyChildFor(cli, threadKey) {
  const map = BUSY_CLI.get(cli)
  if (!map) return null
  const slot = String(threadKey ?? '')
  const child = map.get(slot)
  if (!child) return null
  if (!childRunning(child)) { map.delete(slot); return null }
  return child
}

/** 某席位所有正在跑的 child（按槽）。 */
function busyChildren(cli) {
  const map = BUSY_CLI.get(cli)
  if (!map) return []
  for (const [slot, child] of [...map]) if (!childRunning(child)) map.delete(slot)
  return [...map.values()]
}

/** 给某席位某线程槽登记一个 child（调用方负责在 release 时删除）。 */
function setBusyChild(cli, threadKey, child) {
  let map = BUSY_CLI.get(cli)
  if (!map) { map = new Map(); BUSY_CLI.set(cli, map) }
  map.set(String(threadKey ?? ''), child)
}

/** 某席位某线程槽里可插话的 child（claude stdin / pi rpc）。 */
function steerableFor(cli, threadKey) {
  const map = STEERABLE.get(cli)
  if (!map) return null
  const slot = String(threadKey ?? '')
  const child = map.get(slot)
  if (!child) return null
  if (!childRunning(child)) { map.delete(slot); return null }
  return child
}
/**
 * Which working directory each MiniMax Code session was created under.
 *
 * mcode validates a resumed session against `--cwd` and kills the whole turn
 * ("Session workspace does not match --cwd: mvs_…") when the directory changed,
 * and it refuses an archived session just as hard. The panel stores the session
 * id per thread, so it has to know where that session was born before it passes
 * `--session`. Kept in memory only: a session from before a restart simply
 * takes the "it refused, start fresh" path in the chat route.
 */
const MCODE_SESSION_CWD = new Map()
/** codex 的每条会话是用哪条通道开的；换通道时不能 resume，只能新开。 */
const CODEX_SESSION_PROVIDER = new Map()
const MCODE_STALE_SESSION = /Session workspace does not match --cwd|Session is archived|Sub-agent Sessions are internal|Session not found/i
/** mcode compares resolved paths, case-insensitively on Windows. */
function samePath(left, right) {
  const a = path.resolve(String(left ?? ''))
  const b = path.resolve(String(right ?? ''))
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
function rememberMcodeSession(id, cwd) {
  const value = String(id ?? '').trim()
  if (!value) return
  MCODE_SESSION_CWD.delete(value)
  MCODE_SESSION_CWD.set(value, String(cwd ?? ''))
  while (MCODE_SESSION_CWD.size > 400) MCODE_SESSION_CWD.delete(MCODE_SESSION_CWD.keys().next().value)
}
/**
 * Which memory backends each agent already brings. The panel must NOT invent a
 * second memory: every CLI here ships its own (an MCP memory server, a
 * database, a knowledge graph), so the panel only reports what is there and
 * leaves the writing to the agent.
 */
function memorySources(cli, config) {
  const found = []
  const looksLikeMemory = (name, command) => {
    const text = String(`${name ?? ''} ${command ?? ''}`).toLowerCase()
    return text.includes('memory') || text.includes('记忆') || text.includes('remember') || text.includes('memory-db')
  }
  if (cli === 'claude') {
    for (const file of [path.join(os.homedir(), '.claude.json'), path.join(os.homedir(), '.claude', 'settings.json')]) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
        for (const [name, server] of Object.entries(parsed.mcpServers ?? {})) {
          if (looksLikeMemory(name, server?.command)) found.push(`MCP ${name}`)
        }
      } catch { /* missing */ }
    }
  }
  if (cli === 'codex') {
    const home = codexHome(config.codexPath)
    try {
      const toml = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
      for (const line of toml.split('\n')) {
        const hit = /^\[mcp_servers\.([^\]]+)\]/.exec(line.trim())
        if (hit && looksLikeMemory(hit[1])) found.push(`MCP ${hit[1]}`)
      }
    } catch { /* missing */ }
  }
  if (cli === 'opencode') {
    try {
      const raw = fs.readFileSync(path.join(os.homedir(), '.config', 'opencode', 'opencode.jsonc'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      for (const name of Object.keys(JSON.parse(raw).mcp ?? {})) {
        if (looksLikeMemory(name)) found.push(`MCP ${name}`)
      }
    } catch { /* missing */ }
  }
  // File-based memory: several agents keep a memory/ folder or a MEMORY.md in
  // their working directory instead of (or besides) an MCP server.
  const cwd = resolveCwd(config, cli, '')
  for (const entry of ['memory', 'MEMORY.md', 'SOUL.md']) {
    const candidate = path.join(cwd, entry)
    try {
      if (fs.existsSync(candidate)) found.push(`目录 ${entry}`)
    } catch { /* missing */ }
  }
  // ★ pi / opencode 的记忆是「工作目录里的说明 + 一个小 CLI/技能」，直连同一个
  //   MariaDB（地址写在它们自己的配置/说明里）。这里**只读**它们的配置与说明来找
  //   「连的是哪个库」——绝不改它们的任何文件，也不替它们猜地址。
  const memoryDb = (() => {
    if (cli === 'opencode') {
      for (const rel of ['.opencode/memory/config.json', '.opencode/memory.json']) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(cwd, rel), 'utf8'))
          const host = parsed.host || parsed.hostname || ''
          const port = parsed.port || ''
          const db = parsed.database || parsed.db || parsed.databaseName
          if (!host && !db) continue
          return `${host}${port ? `:${port}` : ''}${db ? `/${db}` : ''}`
        } catch { /* try next */ }
      }
      return null
    }
    if (cli === 'pi') {
      for (const rel of ['README.md', 'AGENTS.md', '.pi/AGENTS.md', '04-脚本/memory/README.md']) {
        try {
          const text = fs.readFileSync(path.join(cwd, rel), 'utf8')
          const endpoint = /(\d+\.\d+\.\d+\.\d+):(\d+)/.exec(text)
          const db = /库\s*`?([a-z0-9_]+)`?/i.exec(text)?.[1]
          if (endpoint) return `${endpoint[1]}:${endpoint[2]}${db ? `/${db}` : ''}`
        } catch { /* try next */ }
      }
      return null
    }
    if (cli === 'codex') {
      try {
        const text = fs.readFileSync(path.join(cwd, 'memory', 'README.md'), 'utf8')
        const db = /(win_[a-z0-9_]+)/i.exec(text)?.[1]
        const endpoint = /(\d+\.\d+\.\d+\.\d+):(\d+)/.exec(text)
        if (db) return `${endpoint ? `${endpoint[1]}:${endpoint[2]}` : 'MariaDB'}/${db}`
      } catch { /* missing */ }
    }
    return null
  })()
  if (memoryDb) found.push(`记忆库 ${memoryDb}`)
  for (const rel of ['04-脚本/memory', '.opencode/skill/memory']) {
    try {
      if (fs.existsSync(path.join(cwd, rel))) found.push(`技能 ${rel.split('/').pop()}`)
    } catch { /* missing */ }
  }
  return found
}

/** cli -> Map(threadKey -> running child) that accepts a mid-turn message (claude stdin / pi rpc). */
const STEERABLE = new Map()

/** 登记某席位某线程槽的可插话 child。 */
function setSteerable(cli, threadKey, child) {
  let map = STEERABLE.get(cli)
  if (!map) { map = new Map(); STEERABLE.set(cli, map) }
  map.set(String(threadKey ?? ''), child)
}

/** 摘掉某席位某线程槽的可插话 child（仅当还是它）。 */
function clearSteerable(cli, threadKey, child) {
  const map = STEERABLE.get(cli)
  if (!map) return
  const slot = String(threadKey ?? '')
  if (map.get(slot) === child) map.delete(slot)
}

/**
 * L2「bot 能主动」: scheduled turns. A job is {id, cli, prompt, everyMinutes,
 * enabled, nextAt, lastRunAt, lastResult}. The ticker calls the panel's own
 * /chat endpoint (captured port), so a scheduled run goes through exactly the
 * same code path as a typed one — no second implementation to drift.
 */
const BOT_JOBS = new Map()
const BOT_INBOX = []          // newest first, capped
/** Deleted job ids: a merge-save would otherwise resurrect them from disk. */
const BOT_REMOVED = new Set()
let SELF_PORT = null          // learned from the first incoming request
let BOT_TICKER = null
let BOT_TICKS = 0             // diagnostic: how many times the ticker has fired

/**
 * OpenUI 卡片回答（2026-12-16 试点）：面板里发 `/openui 问题` 时，服务端在这条提示词
 * 前面接上**官方的 openui-lang 系统提示**（static/openui-prompt.txt = 用
 * @openuidev/lang-core 的 generateSystemPrompt 对 openuiChatLibrary 原样生成），
 * 模型据此只回 OpenUI Lang；面板前端再把 Lang 交给官方 browser-bundle 渲染成卡片。
 * ★ 提示词是照「系统提示」写的，这里只能当用户消息前缀塞进去 —— CLI 自己还有一层
 *   系统提示，实测模型仍会照做（输出纯 Lang 或包一层 ```openui 围栏，前端两种都认）。
 * ★ hermes 的 `-q 提示词` 与 openclaw 的 `-m 提示词` 把提示词放命令行参数里，Windows
 *   命令行上限 32767 字符，47KB 的官方提示放不下 ⇒ 这两家这一轮直接拒绝并说清楚。
 */
const OPENUI_ARGV_LIMIT_CLIS = new Set()
let OPENUI_PROMPT_CACHED = null
function openuiPromptText() {
  if (OPENUI_PROMPT_CACHED !== null) return OPENUI_PROMPT_CACHED
  try {
    OPENUI_PROMPT_CACHED = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'static', 'openui-prompt.txt'), 'utf8')
  } catch { OPENUI_PROMPT_CACHED = '' }
  return OPENUI_PROMPT_CACHED
}
function withOpenUI(prompt) {
  const sys = openuiPromptText()
  const tail = '## 本次回答\n严格遵守上面 openui-lang 的全部规则：你的**最终回复必须只包含 openui-lang 代码**（不要 markdown 围栏、不要解释文字、不要附加说明）。用一张卡片回答下面的问题。\n\n用户的问题：'
  if (!sys) return `【OpenUI 卡片回答】本轮请用 OpenUI Lang（openui-lang）回答，只输出 openui-lang 代码，不要 markdown 围栏、不要解释。\n\n${tail}${prompt}`
  return `${sys}\n\n---\n\n${tail}${prompt}`
}

/** Learn the port we are served on — the bot scheduler calls our own /chat. */function learnPort(req) {
  const match = /:(\d+)$/.exec(String(req.headers?.host ?? ''))
  if (match) SELF_PORT = match[1]
  return SELF_PORT
}

function botsFile() {
  return path.join(os.homedir(), '.dsh', 'ai-panel-bots.json')
}

function loadBotJobs() {
  try {
    const raw = JSON.parse(fs.readFileSync(botsFile(), 'utf8'))
    for (const id of raw.removed ?? []) BOT_REMOVED.add(id)
    for (const job of raw.jobs ?? []) {
      if (BOT_REMOVED.has(job.id)) continue
      // ★ Never clobber an object that is live in memory: a running job keeps
      // its `running` flag and last mtime on that instance, and replacing it
      // mid-flight silently drops the result we just computed.
      if (!BOT_JOBS.has(job.id)) BOT_JOBS.set(job.id, job)
    }
    if (!BOT_INBOX.length) {
      for (const item of raw.inbox ?? []) BOT_INBOX.push(item)
    }
  } catch { /* first run */ }
}

function saveBotJobs() {
  try {
    fs.mkdirSync(path.dirname(botsFile()), { recursive: true })
    // Merge instead of overwrite: an older plugin instance whose scheduler
    // outlived a reload would otherwise write its own stale view and erase the
    // jobs the current instance just created.
    let onDisk = { jobs: [], inbox: [] }
    try { onDisk = JSON.parse(fs.readFileSync(botsFile(), 'utf8')) } catch { /* first write */ }
    const merged = new Map()
    for (const job of onDisk.jobs ?? []) {
      if (BOT_REMOVED.has(job.id)) continue
      merged.set(job.id, job)
    }
    for (const job of BOT_JOBS.values()) merged.set(job.id, job)
    const inbox = [...BOT_INBOX, ...(onDisk.inbox ?? [])]
      .filter((item, index, all) => all.findIndex((other) => other.id === item.id && other.at === item.at) === index)
      .slice(0, 20)
    fs.writeFileSync(botsFile(), JSON.stringify({
      jobs: [...merged.values()],
      inbox,
      removed: [...BOT_REMOVED].slice(-100),
    }, null, 2), 'utf8')
    for (const job of onDisk.jobs ?? []) {
      if (BOT_REMOVED.has(job.id)) continue
      if (!BOT_JOBS.has(job.id)) BOT_JOBS.set(job.id, job)
    }
  } catch { /* disk full / permissions: keep running in memory */ }
}

/** Newest mtime under a path (a file, or the top level of a directory). */
function newestMtime(target) {
  try {
    const stat = fs.statSync(target)
    if (stat.isFile()) return stat.mtimeMs
    let newest = stat.mtimeMs
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      try {
        const child = fs.statSync(path.join(target, entry.name))
        if (child.mtimeMs > newest) newest = child.mtimeMs
      } catch { /* vanished between listing and stat */ }
    }
    return newest
  } catch {
    return null
  }
}

/**
 * A scheduled turn has nobody to answer approval prompts, so it must run with
 * the "full permission" equivalent of whichever CLI it is: claude spells it
 * bypassPermissions, codex/opencode/mcode take 'full', pi only has project trust.
 */
function botPermission(cli) {
  if (cli === 'claude') return 'bypassPermissions'
  if (cli === 'pi') return 'trust'
  return 'full'
}

/** One scheduled turn, run through the plugin's own /chat endpoint. */
async function runBotJob(job) {
  if (!SELF_PORT) return
  const busy = busyChildren(job.cli)[0]
  // Never fight a human turn: postpone instead of queueing behind it.
  if (busy) {
    job.nextAt = Date.now() + 5 * 60_000
    return
  }
  job.running = true
  const startedAt = Date.now()
  let text = ''
  let error = ''
  // A scheduled turn has nobody watching: cap it, or a wedged CLI keeps the job
  // "running" forever and the bot silently stops doing anything at all.
  const controller = new AbortController()
  const cap = setTimeout(() => controller.abort(), 5 * 60_000)
  try {
    const response = await fetch(`http://127.0.0.1:${SELF_PORT}/dsh-ai-panel/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cli: job.cli, prompt: job.prompt, permission: botPermission(job.cli) }),
      signal: controller.signal,
    })
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let index
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const line = frame.split('\n').find((entry) => entry.startsWith('data: '))
        if (!line) continue
        let event
        try { event = JSON.parse(line.slice(6)) } catch { continue }
        if (event.kind === 'text') text += event.text
        if (event.kind === 'error') error = String(event.text || '').slice(0, 200)
      }
    }
  } catch (caught) {
    error = controller.signal.aborted ? '定时任务超过 5 分钟，已放弃这一轮' : String((caught && caught.message) || caught)
  } finally {
    clearTimeout(cap)
    job.running = false
  }
  job.lastRunAt = Date.now()
  job.lastMs = Date.now() - startedAt
  job.lastResult = (text || error || '（没有输出）').slice(0, 600)
  job.nextAt = Date.now() + Math.max(5, Number(job.everyMinutes) || 60) * 60_000
  // A watch job must not fire again for the same change it just handled.
  if (job.watchPath) job.lastMtime = newestMtime(job.watchPath)
  BOT_INBOX.unshift({
    id: job.id,
    cli: job.cli,
    at: job.lastRunAt,
    ms: job.lastMs,
    error: error || null,
    text: job.lastResult,
  })
  BOT_INBOX.splice(40)
  saveBotJobs()
}

function startBotTicker(log) {
  if (BOT_TICKER) return
  BOT_TICKER = setInterval(() => {
    const now = Date.now()
    BOT_TICKS += 1
    for (const job of BOT_JOBS.values()) {
      if (!job.enabled || job.running) continue
      // Watch jobs fire on change (with a cooldown); timed jobs fire on schedule.
      if (job.watchPath) {
        const changed = (() => {
          const current = newestMtime(job.watchPath)
          if (current === null) return false
          if (!job.lastMtime) { job.lastMtime = current; saveBotJobs(); return false }
          return current > job.lastMtime
        })()
        // Watch jobs react quickly: a fixed 2-minute cooldown, not the scheduled
        // interval — otherwise a single edit is ignored for half an hour.
        const cooled = !job.lastRunAt || now - job.lastRunAt > 120_000
        if (changed && cooled) void runBotJob(job).catch((error) => log?.(`bot watch ${job.id} failed: ${error.message}`))
        continue
      }
      if (!job.nextAt || job.nextAt > now) continue
      void runBotJob(job).catch((error) => log?.(`bot job ${job.id} failed: ${error.message}`))
    }
  }, 30_000)
  BOT_TICKER.unref?.()
}

/**
 * Per-agent "bot" bookkeeping: how many turns today, when it last worked, and
 * how the last one ended. This is what turns six CLIs into six bots you can see
 * at a glance — a bot that has been idle for a day reads differently from one
 * that just answered.
 */
const BOT_STATS = new Map()
function botStat(cli) {
  const today = new Date().toISOString().slice(0, 10)
  let stat = BOT_STATS.get(cli)
  if (!stat || stat.day !== today) {
    stat = { day: today, turns: 0, lastAt: null, lastMs: null, lastError: null }
    BOT_STATS.set(cli, stat)
  }
  return stat
}

/**
 * Approval bridge. Claude Code asks "may I run this?" through an MCP tool
 * (`--permission-prompt-tool`), not through stdout, so the panel hosts that
 * tool itself: the tool call arrives over /dsh-ai-panel/mcp, the panel renders
 * a card, and the human's click resolves the hung tool call.
 *   APPROVAL_TURNS: turnId -> { cli, send }  (which stream to push the card to)
 *   APPROVAL_CALLS: approvalId -> { resolve, turnId } (the blocked MCP call)
 */
const APPROVAL_TURNS = new Map()
const APPROVAL_CALLS = new Map()
/** Nobody watching / user away: deny rather than leave the CLI hanging forever. */
const APPROVAL_TIMEOUT_MS = 120000

/**
 * ★ v1.4 断线续传（reconnectable SSE）：浏览器连接断了，这一轮照旧在跑。
 * 以前断了就只能靠前端 4 秒轮询 /models + 结束后读转录去「接回」，期间输出
 * 全丢、界面挂着「连接断了」。现在每一轮把事件按序号存进内存缓冲：
 *   TURN_STREAMS: turnId -> { cli, threadKey, events: [{ seq, payload }], done, code,
 *                            at, waiters: Set<(ev|null)=>void> }
 * 浏览器用 GET /dsh-ai-panel/chat-stream?turn=<id>&after=<seq> 重连，
 * 先补发 after 之后的所有事件（含 done），还没结束就挂着继续收（新的 SSE 长连）。
 * 缓冲 10 分钟后清理；同一轮最多保留 4000 条事件。
 */
const TURN_STREAMS = new Map()
const TURN_STREAM_TTL_MS = 10 * 60_000
const TURN_STREAM_MAX_EVENTS = 4000

function pruneTurnStreams(now = Date.now()) {
  for (const [id, turn] of TURN_STREAMS) {
    if (now - (turn.at || 0) > TURN_STREAM_TTL_MS && turn.done) TURN_STREAMS.delete(id)
  }
}

/** 把一条事件记进这一轮的缓冲，并叫醒所有挂着的重连者。 */
function recordTurnEvent(turn, payload) {
  if (!turn) return payload
  const seq = turn.seq++
  const enriched = { ...payload, seq }
  turn.events.push({ seq, payload: enriched })
  if (turn.events.length > TURN_STREAM_MAX_EVENTS) turn.events.splice(0, turn.events.length - TURN_STREAM_MAX_EVENTS)
  turn.at = Date.now()
  if (enriched.kind === 'done') turn.done = true
  for (const wake of [...turn.waiters]) { try { wake() } catch { /* gone */ } }
  if (turn.events.length % 200 === 0) pruneTurnStreams()
  return enriched
}

/** 重连时补发 after 之后的事件（含 done）；没有更多就挂着等。返回 { events, done }。 */
function drainTurnEvents(turn, after) {
  const out = []
  for (const entry of turn.events) {
    if (entry.seq >= after) out.push(entry)
  }
  if (!out.length && turn.done === true) {
    // 这一轮已经收尾、重连者只要 done：把最后那条 done 再补发一次，流才能正常结束。
    const last = [...turn.events].reverse().find((entry) => entry.payload && entry.payload.kind === 'done')
    if (last) out.push(last)
  }
  return { events: out, done: turn.done === true }
}

function resolveApproval(id, allow) {
  const call = APPROVAL_CALLS.get(id)
  if (!call) return false
  APPROVAL_CALLS.delete(id)
  clearTimeout(call.timer)
  call.resolve(allow)
  return true
}

/** What the card leads with: the actual file / command being asked about. */
function describeApproval(toolName, input) {
  const tool = String(toolName || 'tool')
  const value = input && typeof input === 'object' ? input : {}
  const file = value.file_path || value.path || value.notebook_path
  if (file) return `${tool} · ${file}`
  if (value.command) return `${tool} · ${String(value.command).slice(0, 200)}`
  if (value.url) return `${tool} · ${String(value.url).slice(0, 200)}`
  try {
    const json = JSON.stringify(value)
    return json && json !== '{}' ? `${tool} · ${json.slice(0, 200)}` : tool
  } catch {
    return tool
  }
}

/**
 * Claude Code only asks a question when there is something to ask: it routes
 * "may I?" through an MCP tool named by --permission-prompt-tool. Point that at
 * our own loopback endpoint, carrying the turn id so the answer reaches the
 * right stream. Returns null when the panel's own address is not loopback —
 * in that case the turn simply keeps the old behaviour (refuse silently).
 */
function approvalMcpSetup(turnId, req) {
  const host = String(req.headers?.host || '')
  const port = /:(\d+)$/.exec(host)?.[1]
  if (!port) return null
  const url = `http://127.0.0.1:${port}/dsh-ai-panel/mcp?turn=${encodeURIComponent(turnId)}`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ai-panel-mcp-'))
  const file = path.join(dir, 'mcp.json')
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { dshpanel: { type: 'http', url } } }), 'utf8')
  return {
    dir,
    args: ['--mcp-config', file, '--permission-prompt-tool', 'mcp__dshpanel__approval_prompt'],
  }
}

/**
 * Some CLI refusals are really "another copy of me is running". Codex locks its
 * thread store, openclaw locks its state database; both print a raw English
 * sentence that reads like a bug in the panel. Restate them as what happened,
 * and say what to do about it.
 */
function friendlyCliFailure(text) {
  const raw = String(text ?? '')
  if (/already has an active writer|thread-store conflict/i.test(raw)) {
    return 'codex 的那个会话还被另一个 codex 进程占着（多半是终端页签开着同一条会话）。先切回对话或关掉终端页签，再发一次即可；会话和历史都还在。'
  }
  if (MCODE_STALE_SESSION.test(raw)) {
    return 'MiniMax Code 这条会话已经接不上了（会话不存在、工作目录换过，或它把这条会话归档了）。面板已清掉这条会话的记录，再发一次就会新开一条——面板里的历史都在。'
  }
  return ''
}

function killAllChildren() {
  for (const child of LIVE_CHILDREN) killTree(child)
  LIVE_CHILDREN.clear()
  BUSY_CLI.clear()
  STEERABLE.clear()
}

/** Cap a payload so one huge edit cannot blow up the stream. */
function clipText(value, limit = 12000) {
  const text = String(value ?? '')
  return text.length > limit ? `${text.slice(0, limit)}\n…（已截断 ${text.length - limit} 字符）` : text
}

/**
 * mcode's `exec --output-format stream-json`: one JSON object per line, every
 * line carrying schemaVersion / sequence / runId / sessionId / turnId / type.
 *
 * Measured shape (0.8.2): exec.started → session.started | session.resumed →
 * turn.started → item.started / item.updated / item.completed (item.type is
 * agent_message, reasoning, tool_call, …) → turn.completed (usage) →
 * exec.completed (result, same shape as `--output-format json`).
 *
 * ★ Everything is dispatched on `type` / `item.type` only: an unknown type is
 *   ignored, never thrown on.
 * ★ The answer comes from `item.completed`'s `item.content`. The
 *   `contentDelta` of `item.started` / `item.updated` is only kept as a
 *   fallback for a message that never completed — emitting both would print
 *   the same sentence twice in the bubble.
 * ★ `exec.completed` is the end of the run; the caller treats it as "the CLI
 *   reported a result" (the exit code is still checked separately).
 *
 * @param send       panel event sink (`{kind, ...}`), same contract as the chat route
 * @param sendSession called with the session id (`mvs_…`) the run belongs to
 */
export function createMcodeParser(send, sendSession = () => {}, onTouched = () => {}) {
  /** item id -> { type, body }: streamed deltas, used only when nothing completed. */
  const streamed = new Map()
  /** Tool cards already emitted (a tool item reports started *and* completed). */
  const toolsSent = new Set()
  let sentText = false
  let finished = false

  const emitText = (value) => {
    const body = String(value ?? '')
    if (!body) return
    sentText = true
    send({ kind: 'text', text: body })
  }
  const emitThinking = (value) => {
    const body = String(value ?? '')
    if (body) send({ kind: 'thinking', text: body.slice(0, 4000) })
  }
  /** What a tool card leads with: the command / file / description it was given. */
  const detailOf = (input) => {
    if (!input || typeof input !== 'object') return ''
    const pick = input.command ?? input.filePath ?? input.file_path ?? input.path
      ?? input.pattern ?? input.url ?? input.description ?? input.code
    return String(pick ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  }
  const emitTool = (item) => {
    const id = String(item.id ?? '')
    if (id && toolsSent.has(id)) return
    if (id) toolsSent.add(id)
    const call = item.toolCall && typeof item.toolCall === 'object' ? item.toolCall : {}
    const input = call.input ?? item.input
    if (input && typeof input === 'object') onTouched(input.filePath ?? input.file_path ?? input.path)
    let args = ''
    try { args = JSON.stringify(input ?? {}).slice(0, 6000) } catch { args = '' }
    send({
      kind: 'tool',
      name: String(call.name ?? item.name ?? item.type ?? 'tool').slice(0, 80),
      detail: detailOf(input),
      args,
    })
  }

  /**
   * One stream-json line. Returns true once `exec.completed` has been seen.
   * A line that is not JSON (or not an object) is ignored.
   */
  const line = (raw) => {
    const text = String(raw ?? '').trim()
    if (!text.startsWith('{')) return finished
    let event
    try { event = JSON.parse(text) } catch { return finished }
    if (!event || typeof event !== 'object') return finished
    if (typeof event.sessionId === 'string' && event.sessionId) sendSession(event.sessionId)
    const type = String(event.type ?? '')

    if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
      const item = event.item && typeof event.item === 'object' ? event.item : {}
      const id = String(item.id ?? '')
      const itemType = String(item.type ?? '')
      const delta = typeof item.contentDelta === 'string' ? item.contentDelta : ''
      if (delta && id && (itemType === 'agent_message' || itemType === 'reasoning')) {
        const previous = streamed.get(id)
        streamed.set(id, { type: itemType, body: `${previous?.body ?? ''}${delta}` })
      }
      if (itemType === 'tool_call') {
        // The card waits for the arguments: mcode reports a tool as `started`
        // before its input exists (run_code arrives with an empty input and
        // fills it in on a later `item.updated`), and a card without arguments
        // says nothing. `item.completed` is the last chance, so a tool whose
        // input never showed up still gets its card.
        const id = String(item.id ?? '')
        const call = item.toolCall && typeof item.toolCall === 'object' ? item.toolCall : {}
        const input = call.input ?? item.input
        const hasInput = Boolean(input && typeof input === 'object' && Object.keys(input).length > 0)
        if (!id || !toolsSent.has(id)) {
          if (hasInput || type === 'item.completed') emitTool(item)
        }
        return finished
      }
      if (type !== 'item.completed') return finished
      const content = typeof item.content === 'string' ? item.content : ''
      const fallback = id ? streamed.get(id)?.body ?? '' : ''
      if (id) streamed.delete(id)
      if (itemType === 'agent_message') emitText(content || fallback)
      else if (itemType === 'reasoning') emitThinking(content || fallback)
      // Any other item.type (patches, todos, …) has a shape we do not know:
      // leave it out rather than guess — and never fail the turn over it.
      return finished
    }

    if (type === 'turn.completed') {
      const usage = event.usage && typeof event.usage === 'object' ? event.usage : {}
      send({
        kind: 'usage',
        usage: {
          input: usage.inputTokens ?? null,
          output: usage.outputTokens ?? null,
          cacheRead: usage.cacheReadTokens ?? null,
          cacheWrite: null,
          durationMs: event.durationMs ?? null,
        },
      })
      return finished
    }

    if (type === 'exec.completed') {
      finished = true
      const result = event.result && typeof event.result === 'object' ? event.result : {}
      const usage = result.usage && typeof result.usage === 'object' ? result.usage : {}
      // Verdict: an `output` body plus status === 'succeeded' (the route still
      // checks the exit code). Only fall back to `output` when no message item
      // carried the text, so a normal run never prints it twice.
      if (!sentText && typeof result.output === 'string') emitText(result.output)
      if (result.status && result.status !== 'succeeded') {
        const detail = typeof result.error === 'string' ? `：${result.error.slice(0, 300)}` : ''
        send({ kind: 'error', text: `mcode 这一轮没有成功（status: ${String(result.status)}）${detail}` })
      }
      send({
        kind: 'result',
        ok: result.status === 'succeeded',
        cost: null,
        turns: null,
        usage: {
          input: usage.inputTokens ?? null,
          output: usage.outputTokens ?? null,
          cacheRead: usage.cacheReadTokens ?? null,
          cacheWrite: null,
          durationMs: result.durationMs ?? null,
        },
      })
      return true
    }
    return finished
  }

  /** End of the run: a message that only ever streamed deltas still gets shown. */
  const flush = () => {
    for (const entry of streamed.values()) {
      if (entry?.type === 'agent_message') emitText(entry.body)
      else if (entry?.type === 'reasoning') emitThinking(entry.body)
    }
    streamed.clear()
  }

  return { line, flush, get finished() { return finished } }
}

/**
 * What this round actually changed on disk.
 *
 * Codex edits files by running shell commands (Set-Content, >, etc.), so it
 * never reports a structured patch. Asking git afterwards is the only reliable
 * way to show the user a real diff.
 */
export function collectWorkspaceChanges(cwd, sinceMs, limit = 12) {
  // git 只在工作区里有用；codex 的 Codex工作区不是 git 仓库，`git status`
  // 每轮都失败并把致命错误漏进 pi-tower.log。先安静地问一句是不是仓库，
  // 不是就退回按修改时间扫描（至少把本轮改过的文件如实列出来）。
  const git = (args) => execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 8 << 20, timeout: 8000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let status = ''
  try {
    if (git(['rev-parse', '--is-inside-work-tree']).trim() !== 'true') {
      return collectModifiedFiles(cwd, sinceMs, limit)
    }
    status = git(['status', '--porcelain', '--untracked-files=all'])
  } catch {
    return collectModifiedFiles(cwd, sinceMs, limit)
  }
  const changes = []
  for (const line of status.split('\n')) {
    if (!line.trim() || changes.length >= limit) continue
    const flags = line.slice(0, 2)
    const rel = line.slice(3).trim().replace(/^"|"$/g, '')
    if (!rel) continue
    const full = path.resolve(cwd, rel)
    let stat
    try { stat = fs.statSync(full) } catch { continue }
    if (!stat.isFile() || stat.mtimeMs < sinceMs - 2000) continue
    const untracked = flags.includes('?')
    try {
      if (untracked) {
        const text = fs.readFileSync(full, 'utf8')
        changes.push({ path: full, patch: text.split('\n').slice(0, 400).map((l) => `+${l}`).join('\n') })
      } else {
        const patch = git(['diff', '--unified=3', '--', rel])
        if (patch.trim()) changes.push({ path: full, patch: clipText(patch) })
      }
    } catch { /* unreadable or binary: skip it rather than fail the round */ }
  }
  return changes
}

/** 非 git 工作区的后备：本轮被改过的文本文件按 mtime 扫出来，作为「+新内容」diff 卡片。 */
function collectModifiedFiles(cwd, sinceMs, limit = 12) {
  const out = []
  if (!cwd || !sinceMs) return out
  const started = sinceMs - 2000
  let visited = 0
  const stack = [{ dir: cwd, depth: 0 }]
  while (stack.length && visited < 6000) {
    const { dir, depth } = stack.pop()
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      visited += 1
      if (visited > 6000) break
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 5 && !isNoiseArtifactDir(entry.name) && !isDeniedSegment(entry.name)) {
          stack.push({ dir: full, depth: depth + 1 })
        }
        continue
      }
      if (!entry.isFile() || isNoiseArtifactFile(entry.name) || isDeniedName(entry.name)) continue
      let stat
      try { stat = fs.statSync(full) } catch { continue }
      if (stat.mtimeMs < started || stat.size === 0 || stat.size > 1_000_000) continue
      let text
      try { text = fs.readFileSync(full, 'utf8') } catch { continue }
      if (text.includes('\u0000')) continue
      out.push({
        path: full,
        patch: text.split('\n').slice(0, 400).map((line) => `+${line}`).join('\n'),
        mtime: stat.mtimeMs,
      })
    }
  }
  out.sort((a, b) => b.mtime - a.mtime)
  return out.slice(0, limit).map((item) => ({ path: item.path, patch: item.patch }))
}

/**
 * 本轮产物：这一轮里 agent 在工作目录里**新写或改过**的文件（按修改时间筛）。
 * 给面板的「本轮产物」卡片用 —— agent 不必在回答里写出绝对路径，用户也能像
 * 点交付物卡片那样点开就看到。只挑白名单里的普通文件（artifacts.js 的扩展名表 /
 * 敏感名同样受管）；跳过依赖、版本库等目录；超过该类大小上限的不要。
 * 2026-12-16 用户「最想要的就是这种交付物，我可以直接点击就能看到」。
 */
// 2026-12-17 用户「怎么不相关的给了产物列表了」：只按 mtime 筛时，codex 在小说项目里跑一轮
// （18:28–18:40）把追踪底账、角色状态卡、写手提示词等内部工作文件全当成「本轮产物」发了出去
// （实测 10 条里 9 条是这类），把对话淹了。噪音口径（隐藏目录 / 状态账本 / 提示词 / 备份临时）
// 与产物抽屉的列表共用 artifacts.js 的 isNoiseArtifactDir / isNoiseArtifactFile。
export function collectTurnArtifacts(cwd, sinceMs, limit = 10, touched = []) {
  const out = []
  if (!cwd || !sinceMs) return out
  const started = sinceMs - 1500
  // ★ 2026-12-31：本轮工具明确改过的文件（tool_use file_path / file_change 等）优先收进来。
  //   以前只靠扫工作目录的 mtime：工作目录很大时（几十万条目录项），6000 次访问
  //   上限根本走不到子目录，结果「本轮产物」永远是空的。
  const seen = new Set()
  for (const filePath of Array.isArray(touched) ? touched : []) {
    if (!filePath || seen.has(filePath)) continue
    seen.add(filePath)
    // 2027-01-01：touched 也要过和扫描循环同一道噪音/敏感闸。以前这里漏了 → 席位每轮顺手
    // 更新自己的当前态台账（LEDGER.md）就被当「本轮产物」发给客户端，用户明确说不要。
    const base = path.basename(filePath)
    if (isNoiseArtifactFile(base) || isDeniedName(base)) continue
    const parts = filePath.split(/[\\/]+/).filter(Boolean)
    if (parts.slice(0, -1).some((segment) => isNoiseArtifactDir(segment) || isDeniedSegment(segment))) continue
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile() || stat.size === 0) continue
      const info = classifyArtifact(filePath)
      if (!info || stat.size > info.maxBytes) continue
      out.push({ path: filePath, kind: info.kind, size: stat.size, mtime: Math.round(stat.mtimeMs) })
    } catch { /* 文件已不存在：跳过 */ }
  }
  let visited = 0
  const stack = [{ dir: cwd, depth: 0 }]
  while (stack.length && visited < 6000) {
    const { dir, depth } = stack.pop()
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      visited += 1
      if (visited > 6000) break
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 5 && !isNoiseArtifactDir(entry.name) && !isDeniedSegment(entry.name)) {
          stack.push({ dir: full, depth: depth + 1 })
        }
        continue
      }
      if (!entry.isFile()) continue
      if (isNoiseArtifactFile(entry.name)) continue
      let stat
      try { stat = fs.statSync(full) } catch { continue }
      if (stat.mtimeMs < started) continue
      if (isDeniedName(entry.name)) continue
      const info = classifyArtifact(full)
      if (!info || stat.size > info.maxBytes || stat.size === 0) continue
      if (seen.has(full)) continue
      out.push({ path: full, kind: info.kind, size: stat.size, mtime: Math.round(stat.mtimeMs) })
    }
  }
  out.sort((a, b) => b.mtime - a.mtime)
  return out.slice(0, limit)
}

/** Replay past turns into one prompt (codex/opencode fallback when there is no thread to resume). */
function withHistory(prompt, history, maxChars) {
  if (!Array.isArray(history) || history.length === 0) return prompt
  const lines = []
  let previous = ''
  for (const turn of history) {
    const role = turn?.role === 'assistant' ? 'Assistant' : 'User'
    const text = String(turn?.text ?? '').trim()
    if (!text) continue
    // ★ 2026-12-20：旧会话被「回放历史」带偏后留下的复读句，不要再带进新会话
    //   （18 号实测每轮都回「本次调用的服务名称是…，由向量潮汐提供。」）。
    if (role === 'Assistant' && /^本次调用的服务名称是「[^」]*」，由.+提供。?$/.test(text)) continue
    const line = `${role}: ${text}`
    // 同一句连续重复（用户重发 / 失败重试）只保留一次
    if (line === previous) continue
    previous = line
    lines.push(line)
  }
  let replay = lines.join('\n\n')
  if (replay.length > maxChars) replay = replay.slice(-maxChars)
  return `${replay}\n\nUser: ${prompt}`
}

/**
 * Directory name Claude Code uses for one project path.
 *
 * Every character that is not a letter or digit becomes '-', including CJK
 * characters: `…\work\我的项目` is stored as `--work-----`.
 * Replacing only `:` and separators silently breaks any non-ASCII path.
 */
export function claudeProjectSlug(cwd) {
  return String(cwd).replace(/[^A-Za-z0-9]/g, '-')
}

/** Read at most `bytes` from the head of a file (history titles need no more). */
function readHead(file, bytes = 64 * 1024) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const buffer = Buffer.alloc(bytes)
    const read = fs.readSync(fd, buffer, 0, bytes, 0)
    return buffer.slice(0, read).toString('utf8')
  } catch {
    return ''
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd) } catch { /* already closed */ }
  }
}

/** CLI/宿主注入的占位文本（不是真人说话，也不是给用户的答复）：磁盘历史里不显示。 */
const isHarnessNoise = (value) => {
  const text = String(value || '').trim()
  if (!text) return true
  return /^\[Your previous response had no visible output/i.test(text)
    || /^This session is being continued from a previous conversation/i.test(text)
    || /^No response requested\.?$/i.test(text)
}

/** Shared merge rule: one turn = one assistant bubble. */
function pushClaudeMessage(messages, message) {
  // 同一轮里 CLI 把「叙述 / 工具调用 / 最终答复」分成几条 assistant 记录，
  // 面板里一条回答 = 一个气泡：相邻的 assistant 记录合并成同一条消息。
  const last = messages[messages.length - 1]
  if (message.role === 'assistant' && last && last.role === 'assistant') {
    if (message.thinking) last.thinking = [last.thinking, message.thinking].filter(Boolean).join('\n\n').slice(-8000)
    if (message.text) last.text = [last.text, message.text].filter(Boolean).join('\n\n')
    if (message.tools.length) last.tools = [...last.tools, ...message.tools]
    return
  }
  messages.push(message)
}

/** One transcript line -> zero or one message appended to `messages`. */
function consumeClaudeLine(messages, line) {
  if (!line || !line.trim()) return
  // api-request-blob 之类的大记录与对话无关：不解析直接跳过（能省下大量 JSON.parse）
  if (line.startsWith('{"type":"') && !line.startsWith('{"type":"user"') && !line.startsWith('{"type":"assistant"')) return
  let entry
  try { entry = JSON.parse(line) } catch { return }
  if (entry.type !== 'user' && entry.type !== 'assistant') return
  const content = entry.message?.content
  const blocks = typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : Array.isArray(content) ? content : []
  // ★ 2026-12-20：CLI 调用工具前输出的叙述正文（stop_reason=tool_use，或同条
  //   消息里带 tool_use 块）不是给用户的答复 —— 归入 thinking（折叠显示），
  //   正文只留 end_turn 的最终答复。与实时流（claude 分支 + client.js tool 事件）同一规则。
  const isNarration = entry.type === 'assistant'
    && (String(entry.message?.stop_reason ?? '') === 'tool_use' || blocks.some((block) => block?.type === 'tool_use'))
  const texts = []
  const thinks = []
  const tools = []
  for (const block of blocks) {
    if (block.type === 'text' && block.text) (isNarration ? thinks : texts).push(block.text)
    else if (block.type === 'thinking' && (block.thinking || block.text)) thinks.push(String(block.thinking ?? block.text))
    else if (block.type === 'tool_use') {
      const detail = block.input?.command ?? block.input?.file_path ?? block.input?.pattern ?? ''
      tools.push(`${block.name ?? 'tool'}: ${String(detail).slice(0, 200)}`)
    }
  }
  const body = texts.join('\n\n').trim()
  const thinking = thinks.join('\n\n').trim()
  // 占位/注入文本（空回合的 "No response requested."、harness 提示等）不进历史
  if (!tools.length && !thinking && isHarnessNoise(body)) return
  // A user entry that only carries tool_result has nothing to show.
  if (!body && !thinking && tools.length === 0) return
  const message = { role: entry.type === 'user' ? 'user' : 'assistant', text: body, tools, done: true }
  if (thinking) message.thinking = thinking.slice(-8000)
  pushClaudeMessage(messages, message)
}

/** Turn one Claude Code transcript into panel messages. */
export function parseClaudeTranscript(text, limit = 600) {
  const messages = []
  for (const line of String(text).split('\n')) consumeClaudeLine(messages, line)
  return messages.slice(-limit)
}

const CLAUDE_CONV_PREFIXES = [
  Buffer.from('{"parentUuid"'),
  Buffer.from('{"type":"user"'),
  Buffer.from('{"type":"assistant"'),
]
const CLAUDE_CONV_HEAD = 20 // longest prefix ({"type":"assistant" = 20 bytes)
const isClaudeConversationHead = (head) => CLAUDE_CONV_PREFIXES
  .some((prefix) => head.length >= prefix.length && head.compare(prefix, 0, prefix.length, 0, prefix.length) === 0)

/**
 * ★ 2026-12-21：/session 以前同步读 768MB 转录（3.7s 卡死整个事件循环），期间
 *   SSE 心跳/流全停，浏览器看到的就是 `network error` /「与面板的连接断了」。
 *   现在改成：
 *   1) 异步分块读，每块让出事件循环（浏览器心跳/别的请求照常流通）；
 *   2) 直接在 Buffer 上按行前缀筛（api-request-blob 之类十几 MB 的大行整行跳过，
 *      不做 UTF-8 解码、不做 JSON.parse —— 只解码对话行）；
 *   3) 边扫边解析（只留最近 600 条），按 (size, mtime) 缓存，转录没变就不再扫。
 */
const CLAUDE_TRANSCRIPT_CACHE = new Map()
async function scanClaudeTranscript(file, size) {
  const handle = await fs.promises.open(file, 'r')
  const messages = []
  const CHUNK = 8 << 20
  const chunk = Buffer.allocUnsafe(CHUNK)
  let offset = 0
  // 逐行状态机：state 0 = 行首（判断前缀），1 = 对话行收集，-1 = 跳过这一行
  let state = 0
  let headParts = []
  let headLen = 0
  let convParts = []
  const finishConv = () => {
    const line = Buffer.concat(convParts).toString('utf8')
    convParts = []
    consumeClaudeLine(messages, line)
    // 合并只依赖最后一条：从头部裁掉是安全的，内存不会随转录变长
    if (messages.length > 2400) messages.splice(0, messages.length - 600)
  }
  try {
    while (offset < size) {
      const { bytesRead } = await handle.read(chunk, 0, CHUNK, offset)
      if (!bytesRead) break
      offset += bytesRead
      let pos = 0
      while (pos < bytesRead) {
        if (state === -1) {
          const nl = chunk.indexOf(10, pos)
          if (nl < 0 || nl >= bytesRead) { pos = bytesRead; break }
          pos = nl + 1
          state = 0
          continue
        }
        if (state === 0) {
          const need = CLAUDE_CONV_HEAD - headLen
          const take = Math.min(need, bytesRead - pos)
          let nl = -1
          for (let i = pos; i < pos + take; i++) if (chunk[i] === 10) { nl = i; break }
          if (nl >= 0) {
            // 整个前缀不足 20 字节就换行了：短行，直接判断
            const piece = Buffer.from(chunk.subarray(pos, nl))
            if (piece.length) { headParts.push(piece); headLen += piece.length }
            const head = headParts.length > 1 ? Buffer.concat(headParts) : (headParts[0] ?? Buffer.alloc(0))
            if (isClaudeConversationHead(head)) consumeClaudeLine(messages, head.toString('utf8'))
            headParts = []; headLen = 0
            pos = nl + 1
            continue
          }
          const piece = Buffer.from(chunk.subarray(pos, pos + take))
          if (piece.length) { headParts.push(piece); headLen += piece.length }
          pos += take
          if (headLen < CLAUDE_CONV_HEAD) break // 前缀跨块：下一块接着攒
          {
            const head = headParts.length > 1 ? Buffer.concat(headParts) : (headParts[0] ?? Buffer.alloc(0))
            if (isClaudeConversationHead(head)) {
              convParts = [head]
              state = 1
            } else {
              state = -1
            }
            headParts = []; headLen = 0
          }
          continue
        }
        // state === 1：对话行，找行尾
        const nl = chunk.indexOf(10, pos)
        if (nl < 0 || nl >= bytesRead) {
          convParts.push(Buffer.from(chunk.subarray(pos, bytesRead)))
          pos = bytesRead
          break
        }
        if (nl > pos) convParts.push(Buffer.from(chunk.subarray(pos, nl)))
        finishConv()
        pos = nl + 1
        state = 0
      }
    }
    // 文件最后一行没有换行
    if (state === 1) finishConv()
    else if (state === 0 && headParts.length) {
      const head = headParts.length > 1 ? Buffer.concat(headParts) : headParts[0]
      if (isClaudeConversationHead(head)) consumeClaudeLine(messages, head.toString('utf8'))
    }
    return messages
  } finally {
    await handle.close()
  }
}

export async function claudeTranscriptMessages(file, limit = 600) {
  const stat = await fs.promises.stat(file)
  const key = `${stat.size}:${Math.round(stat.mtimeMs)}`
  let cached = CLAUDE_TRANSCRIPT_CACHE.get(file)
  if (!cached || cached.key !== key) {
    const messages = await scanClaudeTranscript(file, stat.size)
    cached = { key, messages: messages.slice(-600) }
    CLAUDE_TRANSCRIPT_CACHE.set(file, cached)
    while (CLAUDE_TRANSCRIPT_CACHE.size > 8) {
      const oldest = CLAUDE_TRANSCRIPT_CACHE.keys().next().value
      CLAUDE_TRANSCRIPT_CACHE.delete(oldest)
    }
  }
  return cached.messages.slice(-limit)
}

/** codex CLI 自己注入的上下文（不是真人说的话）：历史里跳过。 */
const isCodexHarnessText = (value) => {
  const text = String(value ?? '').trim()
  if (!text) return true
  return /^#\s*AGENTS\.md instructions/i.test(text)
    || /^<(?:environment_context|turn_aborted|permissions|skills_instructions|user_instructions|instructions|collaboration_mode)\b/i.test(text)
}

const codexMessageText = (payload) => {
  const parts = Array.isArray(payload?.content) ? payload.content : []
  return parts.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).filter(Boolean).join('\n')
}

const codexToolDetail = (name, rawArgs) => {
  const text = String(rawArgs ?? '').trim()
  let args = null
  try { args = JSON.parse(text) } catch { /* not json */ }
  if (args && typeof args === 'object') {
    const detail = args.cmd ?? args.command ?? args.chars ?? args.session_id ?? args.path ?? args.pattern ?? ''
    return String(detail || text).slice(0, 200)
  }
  return text.slice(0, 200)
}

/**
 * Turn one codex rollout (JSONL) into panel messages, same shape as
 * parseClaudeTranscript. 实测两种 rollout 都写 `response_item`：
 *   - codex exec：message(user/assistant) + function_call(exec_command/write_stdin)
 *   - codex TUI：同上（event_msg item_completed 与 response_item 重复，不重复取）
 */
export function parseCodexTranscript(text, limit = 600) {
  const messages = []
  const push = (message) => {
    const last = messages[messages.length - 1]
    if (message.role === 'assistant' && last && last.role === 'assistant') {
      if (message.thinking) last.thinking = [last.thinking, message.thinking].filter(Boolean).join('\n\n').slice(-8000)
      if (message.text) last.text = [last.text, message.text].filter(Boolean).join('\n\n')
      if (message.tools.length) last.tools = [...last.tools, ...message.tools]
      return last
    }
    messages.push(message)
    return message
  }
  for (const line of String(text).split('\n')) {
    if (!line.trim() || !line.startsWith('{')) continue
    // 与对话无关的记录（token_count / world_state / turn_context…）不解析
    if (!line.includes('"type":"response_item"')) continue
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    if (entry.type !== 'response_item') continue
    const payload = entry.payload ?? {}
    const kind = payload.type
    if (kind === 'message') {
      const role = payload.role
      if (role !== 'user' && role !== 'assistant') continue
      const body = codexMessageText(payload).trim()
      if (!body) continue
      if (role === 'user') {
        if (isCodexHarnessText(body)) continue
        push({ role: 'user', text: body, tools: [], done: true })
      } else {
        push({ role: 'assistant', text: body, tools: [], done: true })
      }
      continue
    }
    if (kind === 'function_call' || kind === 'custom_tool_call') {
      const name = String(payload.name ?? 'tool')
      const rawArgs = payload.arguments ?? payload.input ?? ''
      const detail = codexToolDetail(name, rawArgs)
      const tool = `${name === 'exec_command' ? 'shell' : name}: ${detail}`
      const last = messages[messages.length - 1]
      const target = last && last.role === 'assistant' ? last : push({ role: 'assistant', text: '', tools: [], done: true })
      // 工具调用前已经流出的正文是过程口播（与实时流/前端规则一致）：挪进思考区
      if (String(target.text || '').trim()) {
        target.thinking = [target.thinking, String(target.text).trim()].filter(Boolean).join('\n\n').slice(-8000)
        target.text = ''
      }
      target.tools.push(tool)
      continue
    }
    if (kind === 'reasoning') {
      const summary = Array.isArray(payload.summary)
        ? payload.summary.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('\n')
        : ''
      const content = Array.isArray(payload.content)
        ? payload.content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('\n')
        : ''
      const think = String(summary || content).trim()
      if (!think) continue
      const last = messages[messages.length - 1]
      const target = last && last.role === 'assistant' ? last : push({ role: 'assistant', text: '', tools: [], done: true })
      target.thinking = [target.thinking, think].filter(Boolean).join('\n\n').slice(-8000)
    }
  }
  return messages
    .filter((message) => message.role === 'user' || String(message.text || '').trim() || message.thinking || message.tools.length)
    .slice(-limit)
}

/** Read at most `maxBytes` from the end of a file (codex rollouts can be large). */
async function readFileTail(file, maxBytes) {
  const handle = await fs.promises.open(file, 'r')
  try {
    const { size } = await handle.stat()
    const start = Math.max(0, size - maxBytes)
    const len = size - start
    const buffer = Buffer.allocUnsafe(len)
    let got = 0
    while (got < len) {
      const { bytesRead } = await handle.read(buffer, got, len - got, start + got)
      if (!bytesRead) break
      got += bytesRead
    }
    let text = buffer.toString('utf8', 0, got)
    if (start > 0) {
      const nl = text.indexOf('\n')
      text = nl >= 0 ? text.slice(nl + 1) : ''
    }
    return text
  } finally {
    await handle.close()
  }
}

/** First line of a JSONL file (codex session_meta can be > 8KB because of base_instructions). */
function readFirstLine(file, maxBytes = 256 * 1024) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const parts = []
    const buf = Buffer.allocUnsafe(16 * 1024)
    let total = 0
    while (total < maxBytes) {
      const read = fs.readSync(fd, buf, 0, buf.length, total)
      if (read <= 0) break
      const slice = buf.subarray(0, read)
      const nl = slice.indexOf(10)
      if (nl >= 0) { parts.push(Buffer.from(slice.subarray(0, nl))); break }
      parts.push(Buffer.from(slice))
      total += read
    }
    return Buffer.concat(parts).toString('utf8')
  } catch {
    return ''
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd) } catch { /* already closed */ }
  }
}

/** Find the rollout file of one codex session id (the filename carries the uuid). */
export function findCodexRollout(home, sessionId) {
  const id = String(sessionId ?? '').trim()
  if (!id || !home) return ''
  let found = ''
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    // 新日期目录优先：目录名 YYYY/MM/DD 排序即时间顺序
    entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (walk(full)) return true; continue }
      if (!entry.name.startsWith('rollout-') || !entry.name.includes(id)) continue
      found = full
      return true
    }
    return false
  }
  walk(path.join(home, 'sessions'))
  return found
}

/**
 * Find the codex TUI rollout a terminal pane just created.
 * codex 0.179 的 TUI 只有发出第一条消息才写 rollout；`originator` 是 codex-tui
 * （聊天侧 codex exec 写的是 codex_exec），所以按启动时间之后 + originator 过滤。
 */
export function findCodexTuiSession(home, sinceMs, cwd = '', exclude = null) {
  if (!home) return ''
  const cutoff = Number(sinceMs) > 0 ? Number(sinceMs) - 2000 : 0
  let best = null
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.name.startsWith('rollout-')) continue
      let stat
      try { stat = fs.statSync(full) } catch { continue }
      if (cutoff && stat.mtimeMs < cutoff) continue
      let meta
      try { meta = JSON.parse(readFirstLine(full))?.payload ?? {} } catch { continue }
      if (!/tui/i.test(String(meta.originator ?? ''))) continue
      if (cwd && meta.cwd && path.resolve(meta.cwd) !== path.resolve(cwd)) continue
      const id = String(meta.session_id || meta.id || '').trim()
      if (!id || (exclude && exclude.has(id))) continue
      // 用会话自身的创建时间排序（rollout 文件 mtime 会随对话增长而变），取启动之后最早创建的那条
      const created = Date.parse(String(meta.timestamp ?? '')) || stat.mtimeMs
      if (cutoff && created < cutoff) continue
      if (best && created >= best.created) continue
      best = { id, created }
    }
  }
  walk(path.join(home, 'sessions'))
  return best?.id ?? ''
}

/**
 * The directory codex actually reads: it honours CODEX_HOME, and a portable
 * install keeps its config beside the executable (`<exe>/../codex-home`).
 * `~/.codex` is only a fallback — on this machine it holds no model line.
 */
export function codexHome(codexPath) {
  const candidates = []
  if (process.env.CODEX_HOME) candidates.push(process.env.CODEX_HOME)
  if (codexPath) candidates.push(path.join(path.dirname(codexPath), '..', 'codex-home'))
  candidates.push(path.join(os.homedir(), '.codex'))
  let fallback = null
  for (const dir of candidates) {
    const file = path.join(dir, 'config.toml')
    if (!fs.existsSync(file)) continue
    if (fallback === null) fallback = dir
    try {
      if (/^\s*model\s*=/m.test(fs.readFileSync(file, 'utf8'))) return dir
    } catch { /* unreadable config: keep looking */ }
  }
  return fallback ?? candidates[candidates.length - 1]
}

/**
 * 这条 codex 会话当初是开在哪条通道上的（`minimax-cn` / `vectide` / `teleai`）。
 *
 * ★ 2026-12-16 实测报错：`thread/resume failed: Cannot change this thread's model
 *   provider from "minimax-cn" to "vectide" on resume`。面板原来的 `CODEX_SESSION_PROVIDER`
 *   只是**内存里**的 Map —— DSH 一重启就空了，于是它以为「不知道通道」就直接 resume，
 *   codex 拒绝，整轮 exit 1。codex 自己的会话文件首行 `session_meta` 里就写着
 *   `model_provider`，所以这里以它为准（读不到才返回空串，退回旧行为）。
 */
const CODEX_ROLLOUT_PROVIDER = new Map()
export function codexSessionProvider(home, sessionId) {
  const id = String(sessionId ?? '').trim()
  if (!id || !home) return ''
  const cached = CODEX_ROLLOUT_PROVIDER.get(id)
  if (cached !== undefined) return cached
  let found = ''
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (walk(full)) return true; continue }
      if (!entry.name.startsWith('rollout-') || !entry.name.includes(id)) continue
      try {
        const head = fs.readFileSync(full, 'utf8').split('\n', 1)[0]
        const provider = JSON.parse(head)?.payload?.model_provider
        if (typeof provider === 'string' && provider) { found = provider; return true }
      } catch { /* unreadable rollout: keep looking */ }
    }
    return false
  }
  walk(path.join(home, 'sessions'))
  CODEX_ROLLOUT_PROVIDER.set(id, found)
  return found
}

/**
 * 这条 codex 会话最近一轮用的模型（rollout 里最后一条 turn_context.model）。
 * ★ 2026-12-18 实测报错：`This session was recorded with model `qwen-4-max` but is
 *   resuming with `deepseek-v4.1-flash-1214`` —— codex 同通道内也不让换模型 resume，
 *   所以同样按它判：模型变了就新开会话。
 */
const CODEX_ROLLOUT_MODEL = new Map()
export function codexSessionModel(home, sessionId) {
  const id = String(sessionId ?? '').trim()
  if (!id || !home) return ''
  const cached = CODEX_ROLLOUT_MODEL.get(id)
  if (cached !== undefined) return cached
  let found = ''
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (walk(full)) return true; continue }
      if (!entry.name.startsWith('rollout-') || !entry.name.includes(id)) continue
      try {
        const lines = fs.readFileSync(full, 'utf8').split('\n')
        for (let i = lines.length - 1; i >= 0; i--) {
          if (!lines[i].includes('turn_context')) continue
          const model = JSON.parse(lines[i])?.payload?.model
          if (typeof model === 'string' && model) { found = model; return true }
        }
      } catch { /* unreadable rollout: keep looking */ }
    }
    return false
  }
  walk(path.join(home, 'sessions'))
  CODEX_ROLLOUT_MODEL.set(id, found)
  return found
}

/**
 * 这条 codex 会话是否已被「resume 时重复 replay 历史」弄脏（2026-12-20，18 号事故）。
 *
 * 症状：派塔台在 `codex exec resume` 时仍然用 withHistory() 把面板历史包成
 * `User: … / Assistant: …` 塞进本轮的 user 消息，codex 自己又带着旧会话历史，
 * 于是每轮把上一轮的回放文本再套一层，最后模型满屏看到 `User: …` 嵌套文本，
 * 只会复读同一句。判据：最近一条 user 消息以 `User: ` 开头，或里面还嵌着
 * `\n\nUser: ` / `\n\nAssistant: `（正常一轮的真用户消息不会有这些前缀）。
 */
export function codexSessionPolluted(home, sessionId) {
  const id = String(sessionId ?? '').trim()
  if (!id || !home) return false
  let polluted = false
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (walk(full)) return true; continue }
      if (!entry.name.startsWith('rollout-') || !entry.name.includes(id)) continue
      try {
        const lines = fs.readFileSync(full, 'utf8').split('\n')
        let lastUser = ''
        for (let i = lines.length - 1; i >= 0; i--) {
          if (!lines[i].includes('"role":"user"')) continue
          let payload
          try { payload = JSON.parse(lines[i])?.payload } catch { continue }
          if (payload?.type !== 'message' || payload?.role !== 'user') continue
          lastUser = (Array.isArray(payload.content) ? payload.content : [])
            .map((part) => (typeof part?.text === 'string' ? part.text : ''))
            .join('\n')
          break
        }
        if (lastUser) {
          polluted = /^User: /.test(lastUser)
            || lastUser.includes('\n\nUser: ')
            || lastUser.includes('\n\nAssistant: ')
          return true
        }
      } catch { /* unreadable rollout: keep looking */ }
    }
    return false
  }
  walk(path.join(home, 'sessions'))
  return polluted
}

/** codex 当前的默认通道（`config.toml` 顶层 `model_provider`）。 */
function codexConfigProvider(home) {
  if (!home) return ''
  try {
    const text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
    return /^\s*model_provider\s*=\s*"([^"]*)"/m.exec(text)?.[1] ?? ''
  } catch { return '' }
}

/** codex 用户级 `config.toml` 顶层的当前模型（`model=`）。 */
function codexConfigModel(home) {
  if (!home) return ''
  try {
    const text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
    return /^\s*model\s*=\s*"([^"]*)"/m.exec(text)?.[1] ?? ''
  } catch { return '' }
}

/** Settings files Claude Code reads, highest priority first (project beats user). */
function claudeSettingsFiles(cwd) {
  const files = []
  const add = (file) => { if (file && !files.includes(file)) files.push(file) }
  if (cwd) {
    add(path.join(cwd, '.claude', 'settings.json'))
    add(path.join(cwd, '.claude', 'settings.local.json'))
  }
  add(path.join(os.homedir(), '.claude', 'settings.json'))
  return files
}

/** Every model name the CLI config mentions, in file-priority order. */
const CLAUDE_MODEL_KEYS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
]

/** Which model each CLI is actually configured to use, and what it could be set to. */
export function cliModels(cli, options = {}) {
  // 模型中心：除 mcode 外的六家，下拉只有同一份清单（见 model-hub.js）。
  // 各家自己的探测结果不再出现在下拉里 —— 那些免费通道 / 哈希命名正是「乱」的来源。
  if (HUB_CLIS.includes(cli)) {
    const config = options.config ?? {}
    const hub = hubOptions(config, cli)
    if (hub.length > 0) {
      const base = cliModelsLocal(cli, options)
      // 这一家自己记着的默认模型可能不在模型中心里（比如 hermes 还停在
      // `minimax-cn/MiniMax-M3.1-Flash-Preview`）。这时默认选清单第一项 ——
      // 面板会因此总是把 `--model` 传下去，避免「不选模型」时那家自己的默认
      // 已经失效（hermes 实测会报 Gateway starting: deadline）。
      const current = base.current && hub.includes(base.current)
        ? base.current
        : (base.current && hub.find((name) => name.startsWith(`${base.current}(`))) || hub[0]
      return { ...base, current, options: hub, hub: true }
    }
  }
  return cliModelsLocal(cli, options)
}

function cliModelsLocal(cli, options = {}) {
  if (cli === 'claude') {
    // Claude Code loads the project's .claude/settings.json on top of the user
    // one, so the project file is the truth. Reading only ~/.claude/settings.json
    // showed the old provider's model and hid the one actually in use.
    const layers = []
    for (const file of claudeSettingsFiles(options.cwd)) {
      try { layers.push({ file, env: JSON.parse(fs.readFileSync(file, 'utf8')).env ?? {} }) }
      catch { /* missing or unreadable: skip this layer */ }
    }
    const winner = layers.find((layer) => layer.env.ANTHROPIC_MODEL || layer.env.ANTHROPIC_DEFAULT_SONNET_MODEL)
    const current = winner ? (winner.env.ANTHROPIC_MODEL || winner.env.ANTHROPIC_DEFAULT_SONNET_MODEL) : null
    const names = []
    for (const layer of layers) {
      for (const key of CLAUDE_MODEL_KEYS) if (layer.env[key]) names.push(layer.env[key])
    }
    return {
      cli,
      current,
      source: winner ? winner.file : '（CLI 自身默认）',
      options: [...new Set(names)],
    }
  }
  const home = codexHome(options.codexPath)
  // pi / openclaw / hermes each keep their own model catalogue, in a different
  // shape. Reading them (instead of returning an empty picker) is what lets the
  // composer offer the models that actually exist on this machine.
  if (cli === 'pi') return piModels(options.config)
  if (cli === 'opencode') return opencodeModels(options.config)
  if (cli === 'kimi') return kimiModels(options.config)
  if (cli === 'mcode') return mcodeModels()
  const file = path.join(home, 'config.toml')
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { /* defaults */ }
  const match = text.match(/^\s*model\s*=\s*"([^"]+)"/m)
  const current = match ? match[1] : null
  let catalog = []
  try {
    const json = JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))
    catalog = (json.models ?? []).map((entry) => entry?.slug).filter(Boolean)
  } catch { /* no catalogue: fall back to the configured model */ }
  return {
    cli,
    current,
    source: file,
    options: [...new Set(catalog.length > 0 ? catalog : (current ? [current] : []))],
  }
}

/** `provider/model` patterns: exact (case-insensitive) or with `*` wildcards. */
function globMatch(pattern, name) {
  const wanted = String(pattern ?? '').trim()
  if (!wanted) return false
  if (!wanted.includes('*')) return wanted.toLowerCase() === String(name).toLowerCase()
  const rx = new RegExp(`^${wanted.split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i')
  return rx.test(String(name))
}

/**
 * pi: the catalogue lives in the agent dir (`models.json` for custom providers,
 * `models-store.json` for the providers it discovered itself), and the chosen
 * default is `defaultModel` in `settings.json`. Every entry is reported as
 * `provider/id`, the form `--model` accepts.
 */
function piModels(config) {
  // pi keeps everything under its agent directory, which defaults to
  // `~/.pi/agent` regardless of where the launcher (`pi.cmd`) lives.
  const agentDir = config?.piHome
    || path.join(os.homedir(), '.pi', 'agent')
  const names = []
  const read = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
  }
  const custom = read(path.join(agentDir, 'models.json'))
  for (const [provider, def] of Object.entries(custom?.providers ?? {})) {
    for (const model of def?.models ?? []) {
      if (model?.id) names.push(`${provider}/${model.id}`)
    }
  }
  const store = read(path.join(agentDir, 'models-store.json'))
  for (const [provider, def] of Object.entries(store ?? {})) {
    for (const model of def?.models ?? []) {
      if (model?.id) names.push(`${provider}/${model.id}`)
    }
  }
  const settings = read(path.join(agentDir, 'settings.json'))
  const rawCurrent = settings?.defaultModel ?? null
  // settings.json keeps provider and model apart; the hub list (and --model)
  // uses `provider/id`, so piece it back together when a provider is set.
  const current = rawCurrent && !String(rawCurrent).includes('/') && settings?.defaultProvider
    ? `${settings.defaultProvider}/${rawCurrent}`
    : rawCurrent
  // `enabledModels` is pi's own shortlist (the `--models` scope it cycles
  // through). When it is set, that is the list the user asked for — offering
  // every provider the machine happens to know buries those three under a dozen
  // near-duplicates. Patterns may contain `*`, exactly as pi accepts them.
  const wanted = Array.isArray(settings?.enabledModels)
    ? settings.enabledModels.filter((item) => typeof item === 'string' && item.trim())
    : []
  let options = [...new Set(names)]
  if (wanted.length > 0) {
    const matches = (name) => wanted.some((pattern) => globMatch(pattern, name))
    options = options.filter(matches)
  }
  return {
    cli: 'pi',
    current,
    source: path.join(agentDir, 'settings.json'),
    options,
  }
}

/**
 * opencode keeps everything in one config file (JSONC), with custom providers
 * declaring their own model list. The active model is the `model` field.
 */
function opencodeModels(config) {
  const root = config?.opencodeHome
    || path.join(os.homedir(), '.config', 'opencode')
  const candidates = ['opencode.jsonc', 'opencode.json', 'config.json']
    .map((name) => path.join(root, name))
  let source = candidates.find((file) => { try { return fs.existsSync(file) } catch { return false } }) ?? candidates[0]
  let data = {}
  try {
    // JSONC: strip // and /* */ comments (but not inside strings) before parsing.
    const raw = fs.readFileSync(source, 'utf8')
    data = JSON.parse(raw
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/("(?:[^"\\]|\\.)*")\s*\/\/.*$/gm, '$1'))
  } catch { /* no config yet */ }
  const names = []
  for (const [providerId, provider] of Object.entries(data?.provider ?? {})) {
    for (const id of Object.keys(provider?.models ?? {})) names.push(`${providerId}/${id}`)
  }
  return {
    cli: 'opencode',
    current: typeof data?.model === 'string' ? data.model : null,
    source,
    options: [...new Set(names)],
  }
}

/**
 * Kimi Code keeps everything in `~/.kimi-code/config.toml`: `default_model` is
 * the active alias and `[models.<alias>]` entries declare what can be chosen.
 */
function kimiModels(config) {
  const root = config?.kimiHome || path.join(os.homedir(), '.kimi-code')
  const file = path.join(root, 'config.toml')
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { /* defaults */ }
  const current = text.match(/^\s*default_model\s*=\s*"([^"]+)"/m)?.[1] ?? null
  const options = [...text.matchAll(/^\s*\[models\.("(?:[^"\\]|\\.)*"|[^\]]+)\]\s*$/gm)]
    .map((m) => m[1].replace(/^"|"$/g, '').replace(/\\"/g, '"'))
  return { cli: 'kimi', current, source: file, options: [...new Set(options)] }
}

/**
 * kimi 自己配置里的席位 key（~/.kimi-code/config.toml 里某个 provider 的 api_key）。
 * 面板用 KIMI_MODEL_* 环境变量做单次运行的模型/思考覆盖时必须带上席位自己的 key，
 * 不能拿 HUB_SEAT_TOKEN（那是 claude 席位的令牌），否则用量会记到别的席位头上。
 */
function kimiSeatKey(config) {
  const root = config?.kimiHome || path.join(os.homedir(), '.kimi-code')
  const file = path.join(root, 'config.toml')
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return '' }
  // 找 [providers.<name>] 块里的 api_key（优先 base_url 指向枢纽的那个）
  const blocks = [...text.matchAll(/^[ \t]*\[providers\.([^\]]+)\][ \t]*$([\s\S]*?)(?=^[ \t]*\[|(?![\s\S]))/gm)]
  let fallback = ''
  for (const m of blocks) {
    const body = m[2]
    const key = (body.match(/^\s*api_key\s*=\s*"([^"]+)"/m) || [])[1] || ''
    if (!key) continue
    if (!fallback) fallback = key
    const url = (body.match(/^\s*base_url\s*=\s*"([^"]+)"/m) || [])[1] || ''
    if (/3115|127\.0\.0\.1|hub/i.test(url)) return key
  }
  return fallback
}

/**
 * mcode: the panel reads **nothing** of mcode's own — its default model lives in
 * its own config file under its data directory, which the panel must neither
 * read nor write. So there is no `current` (the "默认" entry means "let mcode
 * decide", i.e. the panel passes no `--model`), and the list below is only a
 * convenience of per-run overrides: whatever is picked here reaches the CLI as
 * `--model minimax/<id>` for that one run and is never persisted anywhere.
 */
function mcodeModels() {
  return {
    cli: 'mcode',
    current: null,
    source: '默认用 mcode 自己的默认模型（面板不读也不写它的配置）；这里选的只对本次运行生效',
    options: ['minimax/MiniMax-M4', 'minimax/DeepSeek-Flash', 'minimax/MiniMax-M3.1-Flash', 'minimax/MiniMax-M3'],
  }
}

export function setCliModel(cli, model, options = {}) {
  // 2026-12-19 统帅令：所有 CLI 的配置归它自己所有，派塔台只做调用方，不改写
  // 任何一家的配置文件；模型选择只按本轮 --model 旗标生效。
  throw new Error(`${cli} 的配置归它自己所有：派塔台不改写任何 CLI 的配置文件。本次换模型请用 /model <名字>（只对本次对话生效）；默认模型请改它自己的配置`)
}

/** List stored Claude Code sessions for one working directory, newest first. */
export function listClaudeSessions(cwd, limit = 30) {
  const dir = path.join(os.homedir(), '.claude', 'projects', claudeProjectSlug(cwd))
  let names
  try { names = fs.readdirSync(dir) } catch { return [] }
  const entries = []
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue
    const file = path.join(dir, name)
    let stat
    try { stat = fs.statSync(file) } catch { continue }
    if (!stat.isFile()) continue
    const head = readHead(file)
    let title = ''
    for (const line of head.split('\n')) {
      let entry
      try { entry = JSON.parse(line) } catch { continue }
      if (entry.type !== 'user') continue
      const content = entry.message?.content
      const raw = typeof content === 'string'
        ? content
        : Array.isArray(content) ? content.find((block) => block?.type === 'text')?.text ?? '' : ''
      const clean = String(raw).replace(/\s+/g, ' ').trim()
      if (clean) { title = clean.slice(0, 80); break }
    }
    if (!title) continue
    entries.push({
      id: name.slice(0, -'.jsonl'.length),
      title,
      updatedAt: stat.mtimeMs,
      bytes: stat.size,
    })
  }
  entries.sort((a, b) => b.updatedAt - a.updatedAt)
  return entries.slice(0, limit)
}

const textOutput = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
}

const SETUP_PARAMETERS = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['check', 'apply'],
      description: 'check = 只检测并报告（默认）；apply = 把 paths / cwds 写进派塔台自己的配置。',
    },
    paths: {
      type: 'object',
      description: 'apply 用：agent → 可执行文件绝对路径，例如 {"claude": "C:\\\\Program Files\\\\nodejs\\\\claude.cmd"}；给空字符串表示清掉这一项，交给自动发现。',
      additionalProperties: { type: 'string' },
    },
    cwds: {
      type: 'object',
      description: 'apply 用：agent → 工作目录绝对路径；给空字符串表示用默认目录。',
      additionalProperties: { type: 'string' },
    },
  },
  additionalProperties: false,
}

/**
 * 随插件发一份技能（~/.dsh/skills/pi-tower/SKILL.md），让用户的 DSH 知道
 * 怎么装、装完怎么自检、面板怎么用。升级覆盖；停用插件时删掉——但只删我们
 * 自己写的那份，用户改过就留着。
 */
function installSkill() {
  const source = path.join(path.dirname(fileURLToPath(import.meta.url)), 'skills', 'pi-tower', 'SKILL.md')
  let content = ''
  try { content = fs.readFileSync(source, 'utf8') } catch { return () => {} }
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const dir = path.join(home, 'skills', 'pi-tower')
  const target = path.join(dir, 'SKILL.md')
  try {
    const previous = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
    if (previous !== content) {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(target, content, 'utf8')
    }
  } catch {
    return () => {}
  }
  return () => {
    try {
      if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === content) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    } catch { /* 留着也无害 */ }
  }
}

const CWD_SOURCE_TEXT = {
  agent: '按该 agent 的配置',
  shared: '按共享配置',
  process: '面板进程所在目录（默认）',
  home: '用户主目录（默认）',
}

/**
 * Reasoning levels `mcode exec --effort` accepts. The panel only ever passes one
 * of these (it never forwards an arbitrary string as a flag value), and the CLI
 * itself rejects a level the selected model does not support.
 */
const MCODE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

/** 给 DSH 看的一份人话自检：各家各自能不能用、实际跑哪个文件、目录是哪来的。 */
function renderSetupReport(discovery, config) {
  const lines = ['派塔台自检（只读探测：没有改动任何配置，也没有安装任何东西）', '']
  const fromText = { config: '按配置', discovered: '自动发现', default: '按内置默认路径', none: '没找到' }
  const resolved = (agent) => agent.path
  for (const agent of discovery.agents) {
    const file = resolved(agent)
    const ok = Boolean(file) && fs.existsSync(file)
    lines.push(`${ok ? '✔' : '✘'} ${agent.label}（${agent.cli}）`)
    lines.push(`  可执行文件：${file || '（无）'}　来源：${fromText[agent.source] ?? agent.source}`)
    if (agent.source === 'discovered' && agent.configured) {
      lines.push(`  配置里写的是 ${agent.configured}（这台机器上没有，已改用自动发现）`)
    }
    if (agent.shim) lines.push(`  它是 .cmd shim，实际运行：${agent.shim}`)
    lines.push(`  工作目录：${agent.cwd}（${CWD_SOURCE_TEXT[agent.cwdSource] ?? agent.cwdSource}）`)
    if (!ok) lines.push(`  安装：${agent.install}${agent.node ? `（需要 Node ${agent.node}）` : ''}`)
  }
  const missing = discovery.agents.filter((agent) => {
    const file = resolved(agent)
    return !(file && fs.existsSync(file))
  })
  lines.push('')
  lines.push(missing.length
    ? `还缺 ${missing.length} 个：${missing.map((agent) => agent.label).join('、')}。CLI 本体由用户自己装（用上面的安装命令），装完再跑一次 check。`
    : `${discovery.agents.length} 个 agent 都能用。`)
  lines.push('各家都是 CLI，不需要各自的账号：它们用用户自己的 API key（面板把 DSH 凭据 / 环境变量里的 key 传给 CLI），面板不写任何一家的内部配置。')
  lines.push(`搜索过的目录：${discovery.dirs.length} 个（PATH、npm 全局目录、常见安装位置）。`)
  return lines.join('\n')
}

/** `ai_panel_setup` 的实现：check 只报告；apply 走官方 configEditor 写面板自己的配置。 */
export async function runSetup(ctx, config, args) {
  const report = (cfg) => renderSetupReport(probeAgents(cfg, { raw: cfg.rawConfig ?? {} }), cfg)
  if (args.mode !== 'apply') return report(config)

  const updates = {}
  const unknown = []
  for (const [cli, value] of Object.entries(args.paths ?? {})) {
    const agent = AGENTS.find((item) => item.cli === cli)
    if (!agent) { unknown.push(cli); continue }
    const file = String(value ?? '').trim()
    if (file && !fs.existsSync(file)) throw new Error(`${agent.label}：路径不存在，没有写入：${file}`)
    updates[agent.pathKey] = file
  }
  for (const [cli, value] of Object.entries(args.cwds ?? {})) {
    const agent = AGENTS.find((item) => item.cli === cli)
    if (!agent) { unknown.push(cli); continue }
    const dir = String(value ?? '').trim()
    if (dir && !fs.existsSync(dir)) throw new Error(`${agent.label}：工作目录不存在，没有写入：${dir}`)
    updates[agent.cwdKey] = dir
  }
  if (unknown.length) throw new Error(`unknown agent: ${unknown.join(', ')}（可用：${AGENTS.map((agent) => agent.cli).join(' / ')}）`)
  if (!Object.keys(updates).length) throw new Error('apply 需要 paths 或 cwds；只想看现状请用 mode=check')

  const busy = [...BUSY_CLI.keys()].filter((cli) => busyChildren(cli).length > 0)
  if (busy.length) {
    throw new Error(`有 agent 正在跑（${busy.join(', ')}）：写配置会重启面板并打断它，等它答完或先点「停止」`)
  }

  const entry = ctx.fiber?.entry
  const editor = ctx.get('configEditor')
  const written = Object.entries(updates)
    .map(([key, value]) => `- ${key} = ${value || '（清空，交给自动发现）'}`)
    .join('\n')
  if (!entry || !editor) {
    // 这个 profile 存不了插件配置：退而写面板自己的本机配置文件（不进包、不进 git）。
    const file = LOCAL_CONFIG_FILE()
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify({ ...readLocalConfig(), ...updates }, null, 2)}\n`, 'utf8')
    } catch (error) {
      throw new Error(`这个 profile 不能保存插件配置，写 ${file} 也失败：${error?.message ?? error}`)
    }
    return `已写入派塔台本机配置（${file}）：\n${written}\n\n`
      + '面板**下次启动**时生效（重启 DSH，或在「插件」页把派塔台关一次再开）。\n\n'
      + `按新配置的自检预览：\n\n${report({ ...config, ...updates })}`
  }
  await editor.edit(entry, (current) => ({ ...current, ...updates }))
  return `已写入派塔台配置：\n${written}\n\n面板已按新配置重启，最新自检：\n\n${report({ ...config, ...updates })}`
}

export function apply(ctx, rawConfig = {}) {
  // 内置默认（空）< 本机配置 ~/.dsh/ai-panel-config.json < 面板配置页（rawConfig）。
  const localConfig = readLocalConfig()
  const config = { ...DEFAULTS, ...localConfig, ...(rawConfig ?? {}) }
  // 统一路由：只拉模型目录（读），不写任何 CLI 的静态模型表（2026-12-19 统帅令）。
  async function refreshRouter(cfg) {
    await refreshRouterCatalog(cfg)
  }
  // 启动即拉一次（router 未配置时是空操作）。
  refreshRouter(config)
  // An older patch file still says `timeoutMs: 180000`: read it as the idle
  // window, never as a cap on the run (that is what showed a false timeout).
  if (rawConfig?.idleTimeoutMs == null && Number(rawConfig?.timeoutMs) > 0) {
    config.idleTimeoutMs = Number(rawConfig.timeoutMs)
  }
  const log = (message) => ctx.logger?.info?.(`ai-panel: ${message}`)

  // 模型枢纽（apihub）管理面：派塔台「模型枢纽」页 → apihub 管理 API。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/hub',
    handler: async (req, res) => {
      const reply = (payload, code = 200) => {
        res.statusCode = code
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(payload))
      }
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const action = url.searchParams.get('action') || (req.method === 'GET' ? 'state' : '')
        if (req.method === 'GET' || action === 'state') {
          reply(await hubSnapshot({ ...config, codexHome: codexHome(config.codexPath) }))
          return
        }
        if (req.method !== 'POST') { reply({ ok: false, error: 'GET/POST only' }, 405); return }
        const body = await readBody(req, 1 << 20)
        switch (action) {
          case 'channel': reply({ ok: true, channel: await saveChannel(config, body) }); break
          case 'channel-delete': await deleteChannel(config, body.id); reply({ ok: true }); break
          case 'model': reply({ ok: true, model: await saveModel(config, body) }); break
          case 'model-delete': await deleteModel(config, body.id); reply({ ok: true }); break
          case 'assign': reply({ ok: true, seat: saveSeatAssignment(body) }); break
          case 'apply': reply({ ok: true, seats: await ensureHubSeats(config) }); break
          default: reply({ ok: false, error: `unknown action: ${action}` }, 400)
        }
      } catch (error) {
        reply({ ok: false, error: String(error?.message ?? error) }, 400)
      }
    },
  }), 'ai-panel: model hub admin')

  // ★ 自发现：配置里写的路径在这台机器上不存在时，自己去 PATH / npm 全局目录 /
  // 常见安装位置找。这里只改本进程内的 config —— 写进用户的配置文件是
  // `ai_panel_setup` 工具的事（走官方 configEditor），面板自己绝不碰。
  const raw = { ...localConfig, ...(rawConfig ?? {}) }
  const discovery = probeAgents(config, { raw })
  if (config.autoDiscover !== false) {
    for (const agent of discovery.agents) {
      if (agent.source !== 'none') config[agent.pathKey] = agent.path
    }
  }
  config.discovery = discovery
  config.rawConfig = raw
  config.localConfig = localConfig
  const found = discovery.agents.filter((agent) => agent.source === 'discovered').map((agent) => agent.cli)
  if (found.length) log(`auto-discovered: ${found.join(', ')}`)

  // 各席位升级提示（只读）：定期问上游最新版，和本机已装版本比一比；从不自动升级。
  // 左栏每个坐席行尾的小 ↑、面板「体检」列表里的 ↑ 都来自这里。
  const updateEntries = discovery.agents.map((item) => ({
    cli: item.cli,
    file: item.path,
  }))
  const updateChecker = createUpdateChecker({
    getInstalled: () => probeInstalledVersions(updateEntries, { resolveShim, killTree, timeoutMs: 8000 }),
  })
  // 启动即后台预热一次：不然页面第一次打开会被这 2~7 秒的探活堵一个连接槽
  try { void updateChecker.refresh() } catch { /* 忽略 */ }

  // What the bundle managed to give the user's DSH: a skill file on disk, a
  // setup tool, and a profile that can persist configuration. /health reports it.
  const setup = { tool: false, editor: Boolean(ctx.get('configEditor')), skill: false }

  // 随插件发一份技能：让用户的 DSH 知道怎么装、怎么自检、面板怎么用。
  ctx.effect(() => {
    const dispose = installSkill()
    setup.skill = fs.existsSync(path.join(
      process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'skills', 'pi-tower', 'SKILL.md',
    ))
    return dispose
  }, 'ai-panel: skill')

  // 给 DSH 一个配置工具：它自己就能把派塔台配好，不用用户去翻配置文件。
  ctx.effect(() => {
    const tools = ctx.get('tools')
    if (!tools?.register) {
      log('setup tool unavailable: no ctx.tools in this profile')
      return () => {}
    }
    const dispose = tools.register({
      name: 'ai_panel_setup',
      description: 'Check or configure the Linux PI TOWER (派塔台) panel\'s six CLI agents (Claude Code / Codex / Pi / OpenCode / Kimi Code / MiniMax Code). '
        + 'mode=check (default) reports, per agent, whether it is usable, which executable and working directory the panel will actually use, where that value came from (configured or auto-discovered), and the install command when it is missing. '
        + 'mode=apply writes paths / cwds into the panel\'s own configuration through the profile config editor; it never touches any CLI\'s own configuration files and never installs anything. '
        + 'Applying configuration restarts the panel, so it is refused while an agent turn is running.',
      parameters: SETUP_PARAMETERS,
      output: textOutput,
      execute: (args) => runSetup(ctx, config, args ?? {}),
    })
    setup.tool = true
    log('ai_panel_setup registered')
    return () => { try { dispose?.() } catch { /* already gone */ } }
  }, 'ai-panel: setup tool')
  config.setup = setup

  // Reloading or disabling this plugin tears down the routes, so nothing would
  // ever kill their children again: an openclaw turn from before the reload kept
  // running for 20 minutes holding its state database. Take the children down
  // with the plugin.
  ctx.effect(() => () => {
    if (LIVE_CHILDREN.size) log(`unload: killing ${LIVE_CHILDREN.size} in-flight CLI process(es)`)
    killAllChildren()
  }, 'ai-panel: in-flight CLI processes')

  // 同一个执行链同时服务：浏览器 POST（SSE）与飞书入站（无头调用，见下方 feishuIm）。
  const handleChat = async (req, res) => {
      // Remember the port we are served on: the bot scheduler calls this very
      // endpoint for its own scheduled turns.
      learnPort(req)
      // ★ v1.4 断线续传：这一轮的事件按序号进内存缓冲（TURN_STREAMS），浏览器
      //   断线后可以用 /chat-stream?turn=<id>&after=<seq> 补回来，输出不再丢。
      let turnRec = null
      // The browser may abort mid-stream (the panel's Stop button): writing to a
      // closed socket must never surface as an unhandled stream error.
      const send = (payload) => {
        if (turnRec) payload = recordTurnEvent(turnRec, payload)
        if (res.writableEnded || res.destroyed) return
        try { res.write(`data: ${JSON.stringify(payload)}\n\n`) } catch { /* client gone */ }
      }
      if (req.method !== 'POST') {
        res.statusCode = 405
        res.setHeader('allow', 'POST')
        res.end()
        return
      }
      let body
      try {
        // Images arrive as data URLs; a 4-image turn can pass the one-megabyte default.
        body = await readBody(req, 8 << 20)
      } catch (error) {
        res.statusCode = 400
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ ok: false, error: `bad body: ${error.message}` }))
        return
      }
      const cli = String(body.cli ?? '').trim()
      const prompt = String(body.prompt ?? '').trim()
      // 这一轮是从哪条面板会话发出的：/models 与 /steer、/stop 据此对号入座。
      const panelThreadKey = typeof body.threadKey === 'string' ? body.threadKey.trim().slice(0, 160) : ''
      // ★ 2026-12-31：本轮工具动过的文件（按顺序记，供「本轮产物」优先纳入）。
      const touchedFiles = new Set()
      const noteTouched = (p) => {
        if (typeof p !== 'string') return
        const value = p.trim()
        if (value && value.length < 500 && !value.includes('\n')) touchedFiles.add(value)
      }
      // `/openui 问题` ⇒ 带官方 openui-lang 系统提示，要求模型只回 OpenUI Lang（试点）。
      const openuiMode = body.openui === true
      // 各 CLI 的身份/设定归它自己的配置（CLAUDE.md / AGENTS.md 等），派塔台只
      // 转发用户消息，不往 prompt 里注入任何角色/设定块（2026-12-19 统帅令）。
      const outgoing = openuiMode ? withOpenUI(prompt) : prompt
      if (cli !== 'claude' && cli !== 'codex' && cli !== 'pi' && cli !== 'opencode' && cli !== 'kimi' && cli !== 'mcode') {
        res.statusCode = 400
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ ok: false, error: 'cli must be claude, codex, pi, opencode, kimi or mcode' }))
        return
      }
      if (!prompt) {
        res.statusCode = 400
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ ok: false, error: 'prompt is required' }))
        return
      }
      if (openuiMode && OPENUI_ARGV_LIMIT_CLIS.has(cli)) {
        res.statusCode = 400
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ ok: false, error: `${cli} 把提示词放命令行参数里，Windows 命令行装不下 OpenUI 的 47KB 系统提示；/openui 试点暂只支持 claude / codex / pi / opencode / mcode` }))
        return
      }
      // 统一路由：发车前现拉模型目录 —— 后台加删模型，这一轮就看得见。
      await refreshRouter(config)
      const exe = cli === 'claude' ? config.claudePath
          : cli === 'pi' ? config.piPath
            : cli === 'opencode' ? config.opencodePath
              : cli === 'kimi' ? config.kimiPath
              : cli === 'mcode' ? config.mcodePath
                : config.codexPath
      if (!fs.existsSync(exe)) {
        // A global package can lose its files (npm prune, AV quarantine); say how to fix it.
        const fix = cli === 'pi'
            ? '；重装：npm i -g --ignore-scripts @earendil-works/pi-coding-agent'
            : cli === 'mcode'
              ? `；重装：npm i -g ${AGENTS.find((item) => item.cli === 'mcode')?.npm ?? '@minimax-ai/code'}@latest`
              : ''
        res.statusCode = 500
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ ok: false, error: `${cli} CLI not found at ${exe}${fix}` }))
        return
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      // A dropped connection must not raise an unhandled 'error' on the response.
      res.on('error', () => { /* the client went away */ })
      // Node only flushes headers with the first body write, and openclaw's turn
      // can take a minute: without this the browser sees no headers at all until
      // the answer arrives, and aborts the request first.
      res.write(': open\n\n')
      // ★ 长任务期间是「静默」的：CLI 可能在一个工具调用里待上十几分钟。
      // 实测（2026-12-08）一条 SSE 连续 305 秒没有数据就被切断（客户端报
      // `network error` / `TypeError: terminated`），长任务因此必错。所以每 15 秒
      // 补一个注释帧（`:` 开头，客户端会跳过），连接永远不会「闲」到被掐。
      const ping = setInterval(() => {
        try { res.write(': ping\n\n') } catch { /* client gone */ }
      }, 15000)
      const stopPing = () => clearInterval(ping)
      res.on('close', stopPing)

      // ★ 2026-12-31：按会话线程分槽（见 BUSY_CLI 注释）。
      //   - 同一条会话正在跑 → 拒绝（同一个 CLI session 不能被两个进程同时 resume）；
      //   - 别的会话正在跑：claude / pi / opencode / kimi 放行（各跑各的），
      //     codex / mcode 仍整席串行（codex 的 thread store / state db 有写锁）。
      //   A killed child (taskkill, a crash, an unload that lost the handle) can
      //   leave exitCode === null behind; busyChildFor asks the OS instead of
      //   trusting the in-memory handle.
      const slotKey = panelThreadKey || ''
      const sameThread = busyChildFor(cli, slotKey)
      const seatBusy = !CONCURRENT_THREAD_CLIS.has(cli) ? (busyChildren(cli)[0] || null) : null
      const blocked = sameThread || seatBusy
      if (blocked) {
        const seconds = Math.round((blocked.panelStartedAt ? Date.now() - blocked.panelStartedAt : 0) / 1000)
        const what = blocked === sameThread ? '这条会话的上一轮' : `${cli} 上一轮`
        send({ kind: 'error', text: `${what}还在跑${seconds > 0 ? `（已 ${seconds} 秒）` : ''}——同一时间只能跑一个，先等它答完，或点「停止」再来。` })
        send({ kind: 'done', code: 0 })
        res.end()
        return
      }

      const cwd = resolveCwd(config, cli, body.cwd)
      // Approval bridge: claude asks through an MCP tool, so this turn needs an
      // id the tool call can be routed back to, and a teardown that never
      // leaves a tool call hanging if the browser goes away.
      // 客户端可以自带 turnId（这样即使第一次 POST 的响应还没读到，它也能用同一个 id 重连）
      const wantedTurnId = typeof body.turnId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(body.turnId) ? body.turnId : ''
      const turnId = wantedTurnId && !TURN_STREAMS.has(wantedTurnId) ? wantedTurnId : randomUUID()
      pruneTurnStreams()
      turnRec = {
        cli, threadKey: panelThreadKey || '', seq: 1, events: [], done: false, at: Date.now(), waiters: new Set(),
      }
      TURN_STREAMS.set(turnId, turnRec)
      // 先把 turn id 告诉客户端：断线后它拿这个 id 重连就能接上这一轮。
      send({ kind: 'turn', id: turnId })
      APPROVAL_TURNS.set(turnId, { cli, send })
      const approval = cli === 'claude' ? approvalMcpSetup(turnId, req) : null
      // ★ v1.4 断线续传：浏览器连接断了 ≠ 这一轮结束了。以前 res 一 close 就把
      //   APPROVAL_TURNS 删掉（断线后 Claude 再问「能不能改文件」会被直接拒绝）、
      //   把审批挂着的调用判死。现在只有「这一轮真的结束」（done / 进程退出 / 用户
      //   点停止）才 releaseTurn；连接断了只停掉这条连接的 ping。
      const releaseTurn = () => {
        APPROVAL_TURNS.delete(turnId)
        for (const [id, call] of APPROVAL_CALLS) {
          if (call.turnId !== turnId) continue
          APPROVAL_CALLS.delete(id)
          clearTimeout(call.timer)
          call.resolve(false)
        }
        if (approval) {
          try { fs.rmSync(approval.dir, { recursive: true, force: true }) } catch { /* best effort */ }
        }
      }
      const requestedSession = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined
      const sessionId = requestedSession
      // ★ pi：会话 id 由面板保证。pi 的 `--mode rpc` 事件流**不报 session id**
      // （官方 docs/json.md 的事件表里没有 session），而 `--session-id` 的语义是
      // 「有就续、没有就建」。所以这里没有 id 就自己生成一个并**立刻告诉前端**，
      // 前端把它存进线程 ⇒ 之后的对话轮次和终端页签都指向同一个 pi 会话（在此之前
      // 每一轮都是新会话，终端还另开一个空会话，两边各说各话）。
      let piSession = sessionId
      if (cli === 'pi' && !piSession) {
        piSession = randomUUID()
        send({ kind: 'session', id: piSession })
      }
      // mcode refuses to resume a session under a different `--cwd` and refuses
      // an archived one; both fail the turn at invocation, before any work. The
      // panel knows which directory each mcode session was born in, so when that
      // directory changed it starts a fresh session instead of dying.
      let mcodeSession = sessionId
      let mcodeFreshNote = ''
      if (cli === 'mcode' && sessionId) {
        const born = MCODE_SESSION_CWD.get(sessionId)
        if (born && !samePath(born, cwd)) {
          mcodeSession = undefined
          mcodeFreshNote = '工作目录换过了，MiniMax Code 那边接不上这条旧会话——已新开一条会话继续，并把这段对话带过去（之前的内容都还在面板里）。'
        }
      }
      // Optional per-send model override; empty keeps the CLI's own default.
      // claude documents only the long flag, codex documents -m/--model.
      let model = typeof body.model === 'string' ? body.model.trim().slice(0, 120) : ''
      // ★ kimi（2026-12-29）：kimi -p 没有逐轮模型/思考旗标（-m 只能指向 config.toml 里已声明的别名，
      //   且 [thinking] 是全局开关）。实测它支持用 KIMI_MODEL_* 环境变量覆盖「单次运行」的模型与思考档：
      //   KIMI_MODEL_NAME / KIMI_MODEL_PROVIDER_TYPE=kimi（走 thinking 对象）/ KIMI_MODEL_BASE_URL /
      //   KIMI_MODEL_API_KEY / KIMI_MODEL_CAPABILITIES=tool_use,always_thinking /
      //   KIMI_MODEL_THINKING_EFFORT=off|low|medium|high|xhigh|max / KIMI_MODEL_MAX_CONTEXT_SIZE /
      //   KIMI_MODEL_MAX_OUTPUT_SIZE（不设时默认 262144，有些模型上限更低会 400）。
      //   这样 UI 选模型 + 思考深度就能真正生效，且不用改写 kimi 自己的 config.toml。
      const kimiModel = cli === 'kimi' && model ? model.replace(/^hub\//, '') : ''
      // ★ codex 特例（2026-12-16 实测「exit 1 / recorded with deepseek but resuming with
      //   MiniMax-M3.1-Flash」）：codex 工作目录里可能有一份**项目级** `.codex/config.toml`
      //   钉着旧 `model`（如 MiniMax-M3.1-Flash），而 `model_provider` 只能在用户级设。
      //   若本轮不显式传 `-m`，codex 就用「项目 model + 用户 provider」——两者不同家
      //   （MiniMax 模型发到 vectide）直接 exit 1。所以 codex 没选模型时，回落到用户级
      //   config.toml 的当前 model，保证 `-m` 与 `-c model_provider` 始终同家、且压过项目级旧值。
      if (cli === 'codex' && !model) model = codexConfigModel(codexHome(config.codexPath))
      // pi only documents the long flag: `-m` makes it exit 1 with no output
      // (verified 2026-11-28), so it must not share codex's short form.
      const modelFlag = (cli === 'claude' || cli === 'pi' || cli === 'mcode') ? '--model' : '-m'
      // mcode addresses a model as `<provider>/<id>`, so a bare id typed into the
      // panel's custom box means the built-in MiniMax provider. This only shapes
      // the flag of THIS run — the panel never writes mcode's own config.
      const modelValue = cli === 'mcode' && model && !model.includes('/') ? `minimax/${model}` : model
      const modelArgs = model && cli !== 'kimi' ? [modelFlag, modelValue] : []
      // codex refuses to resume a thread under a different provider
      // ("Cannot change this thread's model provider from X to Y on resume"), so
      // remember which provider each codex thread was started with: when the user
      // picks a model from another channel, start a fresh thread instead of dying.
      //
      // ★ 2026-12-16：内存里那份 Map 一重启就空 ⇒ 之前只能「不知道就 resume」，
      //   于是重启后第一次发消息必然撞上面那句报错。现在内存里没有时，去 codex
      //   自己的 rollout 里读（`codexSessionProvider`），并把结果补写回 Map。
      let codexSession = sessionId
      let codexFreshNote = ''
      if (cli === 'codex' && codexSession) {
        const home = codexHome(config.codexPath)
        // 这一轮要用哪条通道：选了模型就跟模型走，没选就看 config.toml 现在写着谁。
        const wanted = model ? (hubProviderOf(config, model)?.key ?? '') : codexConfigProvider(home)
        const known = CODEX_SESSION_PROVIDER.get(codexSession)
          || codexSessionProvider(home, codexSession)
        if (known) CODEX_SESSION_PROVIDER.set(codexSession, known)
        if (known && wanted && known !== wanted) {
          CODEX_SESSION_PROVIDER.delete(codexSession)
          codexSession = undefined
          codexFreshNote = `这个对话原来走的是 ${known}，这轮要换到 ${wanted}；codex 不让在中途换通道，已新开一条会话继续（面板里的记录都在）。`
          send({ kind: 'session', id: '' })
        }
        // 同通道内换模型也不行：codex 报 "This session was recorded with model X but is
        // resuming with Y" → 一样新开会话（2026-12-18 18 号实测）
        if (codexSession) {
          const wantedModel = model || codexConfigModel(home)
          const recordedModel = codexSessionModel(home, codexSession)
          if (recordedModel && wantedModel && recordedModel !== wantedModel) {
            CODEX_ROLLOUT_MODEL.delete(codexSession)
            codexSession = undefined
            codexFreshNote = (codexFreshNote ? codexFreshNote + ' ' : '')
              + `这个对话原来用的是 ${recordedModel}，这轮要换到 ${wantedModel}；codex 不让中途换模型，已新开一条会话继续（面板里的记录都在）。`
            send({ kind: 'session', id: '' })
          }
        }
        // ★ 2026-12-20：旧会话被「resume 时重复 replay 历史」弄脏（每轮套娃
        //   User: … 导致模型复读同一句）。检测到就丢弃，新开干净会话。
        if (codexSession && codexSessionPolluted(home, codexSession)) {
          CODEX_ROLLOUT_MODEL.delete(codexSession)
          codexSession = undefined
          codexFreshNote = (codexFreshNote ? codexFreshNote + ' ' : '')
            + '这条旧会话的记录被重复拼接弄脏了（模型在复读同一句），已丢弃并新开一条干净会话继续（面板里的历史还在）。'
          send({ kind: 'session', id: '' })
        }
      }
      // ★ 2026-12-16：这里曾硬编码 `--model vectide/deepseek-v4.1-flash-1017`（当年 pi 同时
      //   配了国内外两家 MiniMax，怕它先挑到国际站的 key）。现在 pi 走统一路由、只启用
      //   `router/*`，它自己的 settings.json 里 defaultModel 就是唯一真源（D12）——
      //   没选模型时不传 --model，让 pi 用它自己的默认；硬编码只会把已作废的 1017 又带回来。
      // codex picks its provider globally in config.toml, so a model that lives
      // on another provider needs the provider named on the command line; the
      // catalogue says which, and whether that provider chokes on the built-in
      // web_search tool (TeleAI rejects the whole request when it is offered).
      if (cli === 'codex' && model) {
        // 模型中心优先：它知道每个模型属于哪条通道，也记得 TeleAI 不认 codex
        // 自带的 web_search 工具（整轮 400）；没有登记时才回落到面板自己的目录。
        const hubProvider = hubProviderOf(config, model)
        if (hubProvider) {
          modelArgs.push('-c', `model_provider="${hubProvider.key}"`)
          if (hubProvider.key === 'teleai') modelArgs.push('-c', 'web_search="disabled"')
        } else {
          const route = codexModelRoute(codexHome(config.codexPath), model)
          if (route) {
            modelArgs.push('-c', `model_provider="${route.provider}"`)
            if (route.webSearch) modelArgs.push('-c', `web_search="${route.webSearch}"`)
          }
        }
      }
      // How much the CLI may do without asking. For claude the default mode now
      // reaches the panel's approval card (see approvalMcpSetup): it asks, the
      // human clicks, the parked tool call resumes. The deny list still wins
      // outright — those paths are never offered to the human at all.
      const permission = typeof body.permission === 'string' ? body.permission.trim() : ''
      // Guardrails instead of approvals: the user grants full permission and does
      // not want to be asked, so what keeps the secrets safe is a deny list that
      // Claude honours even under --permission-mode bypassPermissions (verified:
      // a blocked Read is refused, not prompted). --settings merges our file with
      // the project's own settings rather than replacing them.
      const guardrails = cli === 'claude' ? claudeGuardrailsPath(config) : ''
      const guardrailArgs = guardrails ? ['--settings', guardrails] : []
      const permissionArgs = cli === 'claude'
        ? [...(permission ? ['--permission-mode', permission] : []), ...guardrailArgs, ...(approval?.args ?? [])]
          : cli === 'pi'
            // Pi has no per-call approval gate at all: every tool runs with the
            // OS permissions of the process, so there is nothing to "open".
            // Its one gate is project trust (does cwd/.pi load?), which a -p run
            // cannot answer interactively — -a answers it for us.
            ? (permission === 'trust' ? ['-a'] : [])
            : cli === 'opencode'
              // opencode asks before it edits/runs; --auto approves everything
              // that is not explicitly denied, which matches the panel's
              // "完全放行" setting.
              ? (permission === 'full' ? ['--auto'] : [])
              : cli === 'kimi'
                // `-p` is non-interactive: permissions are fixed to auto and
                // --yolo / --auto are rejected together with --prompt.
                ? []
                : cli === 'mcode'
                // mcode's own policy names: smart (its default, and what an
                // unattended run gets when the panel passes nothing), full =
                // the panel's "完全放行". `ask` needs a TUI/ACP host and `off` is
                // deliberately not offered: the panel never maps a permission
                // level it has not verified.
                ? (permission === 'full' ? ['--permission', 'full'] : [])
                : (permission === 'full' ? ['--dangerously-bypass-approvals-and-sandbox'] : [])
      // Thinking depth, per CLI — each one spells it differently:
      // claude `--effort <low…max>`, pi `--thinking <off…max>`,
      // openclaw `--thinking <off…high>`, hermes `--reasoning <none…ultra>`,
      // codex `-c model_reasoning_effort="<…>"`, opencode `--variant <…>`,
      // mcode `--effort <low…max>`.
      const thinking = typeof body.thinking === 'string' ? body.thinking.trim().slice(0, 12) : ''
      const thinkingArgs = !thinking || thinking === 'default'
        ? []
        : cli === 'claude' ? ['--effort', thinking]
          : cli === 'pi' ? ['--thinking', thinking]
              : cli === 'opencode' ? ['--variant', thinking]
                : cli === 'codex' ? ['-c', `model_reasoning_effort="${thinking}"`]
                  : cli === 'mcode' && MCODE_EFFORTS.includes(thinking) ? ['--effort', thinking]
                    : []

      // kimi：思考档走 env（KIMI_MODEL_THINKING_EFFORT），没选就不设（用 kimi 自己的默认）。
      // 选了模型或思考档时，必须同时给 provider 类型 + base_url + key + capabilities：
      // 只有 providerType=kimi 才会把 `thinking` 对象（enabled/effort）发出来；
      // capabilities 含 always_thinking 才允许在 `[thinking] enabled=false` 时按档位打开思考。
      const kimiThinking = cli === 'kimi' && thinking && thinking !== 'default'
        ? (['off', 'low', 'medium', 'high', 'xhigh', 'max'].includes(thinking) ? thinking : '')
        : ''
      // 只选了思考档没选模型时，拿 kimi 自己配置的默认模型来套 env 覆盖（否则 [thinking] enabled=false 不生效）
      const kimiTargetModel = cli === 'kimi'
        ? (kimiModel || (kimiThinking ? String(kimiModels(config).current || '').replace(/^hub\//, '') : ''))
        : ''
      const images = (Array.isArray(body.images) ? body.images.slice(0, 4) : [])
        .map(parseImageData)
      let imageDir
      let imageFiles = []
      if (images.length) {
        imageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ai-panel-'))
        imageFiles = images.map((image, index) => {
          const file = path.join(imageDir, `image-${index}.${IMAGE_EXT[image.mediaType] ?? 'png'}`)
          fs.writeFileSync(file, image.buffer)
          return file
        })
      }
      const cleanupImages = () => {
        if (!imageDir) return
        try { fs.rmSync(imageDir, { recursive: true, force: true }) } catch { /* best effort */ }
      }
      // `-i` takes a variadic list, so it would swallow the prompt; the attached
      // `--image=<file>` form binds exactly one value.
      const imageArgs = cli === 'codex' && imageFiles.length
        ? imageFiles.map((file) => `--image=${file}`)
        : []
      // Claude always reads stream-json on stdin: that is what makes a mid-turn
      // message possible (verified: a second user record lands after the current
      // assistant turn finishes). Images ride along in the same record.
      const claudeInput = cli === 'claude'

      // Both CLIs resume natively by id; replaying the transcript into a fresh
      // prompt is only the fallback when a panel thread has no id yet.
      // mcode attaches files with a repeatable `--file <path>` (0.8.2: up to 20
      // files, 100 MB in total; the extension picks the mime, so the panel's
      // png/jpg/webp/gif arrive as `type: "image"`). Without it the pictures were
      // written to a temp dir and then silently dropped while the bubble still
      // showed them.
      const mcodeFileArgs = cli === 'mcode' && imageFiles.length
        ? imageFiles.flatMap((file) => ['--file', file])
        : []
      // Pi: print mode with a JSON event stream; it resumes by its own session id.
      const piEntry = cli === 'pi'
        ? path.join(path.dirname(config.piPath), 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')
        : ''
      // rpc mode, not json: it reads JSONL commands from stdin, which is the only
      // shape that accepts a "steer" while a turn is running. The event stream on
      // stdout is the same session-event format the json parser already handles.
      const piArgs = ['--mode', 'rpc', ...modelArgs, ...thinkingArgs, ...permissionArgs, ...(piSession ? ['--session-id', piSession] : [])]
      // mcode exec: one JSON object per line on stdout (`--output-format
      // stream-json`), `--cwd` is the panel's working directory, and `--session
      // <id>` runs inside an existing active session (its own `mvs_…` id, which
      // the panel stores per thread). The prompt goes in on STDIN (`--input -`,
      // UTF-8) for the same reason as codex/opencode: argv reaches a Windows
      // child through the ANSI code page and mangles Chinese.
      // ★ Only `--input -` makes mcode read stdin; without it an unattended run
      //   never waits for input at all.
      // ★ Safety caps: `--timeout` / `--max-steps` come from the panel config
      //   (empty / 0 disables them) and are shape-checked here so a typo can
      //   never turn into another argv word.
      // ★ The unit set must match mcode's own parser (0.8.2): `^(\d+)(ms|s|m|h)?$`,
      //   where a missing unit counts as *milliseconds*. `1d` is rejected outright
      //   ("--timeout must be a positive duration such as 500ms, 30s, or 2m") and
      //   used to kill the whole turn, while `500ms` was dropped silently. A unit
      //   is required here so `30` can never become a 30 ms timeout.
      const mcodeTimeout = /^\d+(ms|[smh])$/i.test(String(config.mcodeTimeout ?? '').trim())
        ? String(config.mcodeTimeout).trim()
        : ''
      const mcodeMaxSteps = Number(config.mcodeMaxSteps ?? 0) > 0 ? String(Math.floor(Number(config.mcodeMaxSteps))) : ''
      const mcodeArgs = [
        'exec',
        '--output-format', 'stream-json',
        '--cwd', cwd,
        ...(mcodeSession ? ['--session', mcodeSession] : []),
        ...modelArgs,
        ...thinkingArgs,
        ...permissionArgs,
        ...(mcodeTimeout ? ['--timeout', mcodeTimeout] : []),
        ...(mcodeMaxSteps ? ['--max-steps', mcodeMaxSteps] : []),
        ...mcodeFileArgs,
        '--input', '-',
      ]
      const args = cli === 'pi'
          ? piArgs
          : cli === 'opencode'
          // opencode run + JSON events; the message goes on stdin (argv is handed
          // to a native exe through the ANSI code page, which mangles Chinese).
          ? ['run', '--format', 'json', '--thinking', ...modelArgs, ...thinkingArgs, ...permissionArgs, ...(sessionId ? ['--session', sessionId] : [])]
          : cli === 'kimi'
          // kimi -p: message on stdin (`--stdin`), JSONL events on stdout.
          ? ['-p', '--stdin', '--output-format', 'stream-json', ...modelArgs, ...(sessionId ? ['--session', sessionId] : [])]
          : cli === 'mcode'
            ? mcodeArgs
            : cli === 'claude'
          ? ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...modelArgs, ...thinkingArgs, ...permissionArgs, ...(sessionId ? ['--resume', sessionId] : [])]
          : codexSession
            ? ['exec', 'resume', '--skip-git-repo-check', '--json', ...modelArgs, ...thinkingArgs, ...permissionArgs, ...imageArgs, '--trust', codexSession, '-']
            // `--trust` is needed: without it codex refuses the project's own
            // config and every shell/MCP tool is blocked ("Untrusted project-local
            // configuration is disabled").
            // ★ The prompt goes in on STDIN (`-`), never as an argv word: Windows
            // hands argv to a native exe through the ANSI code page, so the child
            // received `??????????` instead of the Chinese text. Stdin is read as
            // UTF-8 and survives intact (verified with a round-trip echo).
            // ★ Do NOT put `--` before that `-`: with option parsing already
            // terminated, codex treats the lone `-` as a literal prompt word and
            // reads nothing from stdin (`exit null`, no output). `-` must be seen
            // as a value so the CLI turns it into "read stdin".
            : ['exec', '--skip-git-repo-check', '--json', ...modelArgs, ...thinkingArgs, ...permissionArgs, ...imageArgs, '--trust', '-']
      const env = { ...process.env }
      // codex reads its config from CODEX_HOME. The old launcher was a shim exe
      // that set it internally; now that the real binary is spawned directly, the
      // panel must pass it or codex falls back to ~/.codex and calls OpenAI
      // itself (403 "Country, region, or territory not supported").
      if (cli === 'codex') {
        const home = codexHome(config.codexPath)
        if (home) env.CODEX_HOME = home
      }
      if ((cli === 'codex' || cli === 'mcode') && !env.MINIMAX_API_KEY) {
        const key = minimaxKey(config)
        if (key) env.MINIMAX_API_KEY = key
      }
      // Pi picks its provider by credential: the CN key selects minimax-cn.
      if (cli === 'pi' && !env.MINIMAX_CN_API_KEY) {
        const key = minimaxKey(config)
        if (key) env.MINIMAX_CN_API_KEY = key
      }
      const vtKey = vectideKey()
      if (vtKey) {
        // Unconditionally, not "only when unset": this host's environment still
        // carries an older VECTIDE_API_KEY that vectide answers 401 to, and
        // "inherit unless present" silently kept passing that dead key on.
        // pi reads its provider key from the environment (`$VECTIDE_API_KEY`
        // interpolation in ~/.pi/agent/models.json); codex needs it for the
        // vectide provider block. Claude Code gets its key from settings.json.
        if (cli === 'codex' || cli === 'pi' || cli === 'opencode') env.VECTIDE_API_KEY = vtKey
      }
      // Same idea for TeleAI: four CLIs reference TELEAI_API_KEY by name in their
      // own config, so the panel only supplies the value.
      const tlKey = teleaiKey()
      if (tlKey
        && (cli === 'codex' || cli === 'pi' || cli === 'opencode')) {
        env.TELEAI_API_KEY = tlKey
      }
      // 模型中心：三条通道的 key 统一注入（值只存在 DSH 凭据库一处，这里只按
      // 配置里的名字去取），六家一视同仁 —— 换 key 只改凭据库，不必逐家动配置。
      if (HUB_CLIS.includes(cli)) {
        for (const provider of hubProviders(config)) {
          const value = credentialValue(provider.apiKeyEnv)
          if (value) env[provider.apiKeyEnv] = value
        }
      }
      // 各 CLI 的配置归它自己所有（2026-12-19 统帅令）：派塔台不再改写任何一家的
      // settings.json / config.toml 等；模型选择只通过本轮 --model 旗标传入。

      // mcode's private data root. Unset = its default (`~/.minimax`), which the
      // desktop app shares; when the user wants the two kept apart they point
      // this at a directory of their own and every panel run stays inside it.
      if (cli === 'mcode') {
        const dataDir = typeof config.mcodeDataDir === 'string' ? config.mcodeDataDir.trim() : ''
        if (dataDir) {
          env.MINIMAX_DATA_DIR = dataDir
          env.MAVIS_DATA_DIR = dataDir
        }
      }
      // ★ kimi 单次运行的模型/思考覆盖（KIMI_MODEL_* 环境变量，不改 kimi 的 config.toml）。
      //   只有本轮显式选了模型或思考档时才设，否则完全交给 kimi 自己的配置。
      if (cli === 'kimi' && (kimiTargetModel || kimiThinking)) {
        const provider = hubProviderOf(config, model) ?? hubProviders(config)[0] ?? null
        const baseRaw = provider?.openaiBaseUrl || 'http://127.0.0.1:3115/v1'
        const baseUrl = /\/v1\/?$/.test(baseRaw) ? baseRaw : `${baseRaw.replace(/\/+$/, '')}/v1`
        // 席位身份用 kimi 自己配置里的 key（agent kimi），不能借 HUB_SEAT_TOKEN（那是别的席位）
        const keyValue = kimiSeatKey(config) || (provider?.apiKeyEnv && credentialValue(provider.apiKeyEnv)) || ''
        if (kimiTargetModel) {
          env.KIMI_MODEL_NAME = kimiTargetModel
          env.KIMI_MODEL_BASE_URL = baseUrl
          if (keyValue) env.KIMI_MODEL_API_KEY = keyValue
          env.KIMI_MODEL_PROVIDER_TYPE = 'kimi'
          env.KIMI_MODEL_CAPABILITIES = 'tool_use,always_thinking'
          env.KIMI_MODEL_MAX_CONTEXT_SIZE = '500000'
          if (!env.KIMI_MODEL_MAX_OUTPUT_SIZE) env.KIMI_MODEL_MAX_OUTPUT_SIZE = '32768'
        }
        if (kimiThinking) env.KIMI_MODEL_THINKING_EFFORT = kimiThinking
      }

      log(`chat ${cli}${sessionId ? ' (resume)' : ''} in ${cwd}`)
      const startedAt = Date.now()
      // .cmd shims need cmd.exe, so run pi's real entry with the host's Node.
      const piRunnable = cli === 'pi' && Boolean(piEntry) && fs.existsSync(piEntry)
      // A discovered install is usually an npm `.cmd` shim, which modern Node
      // refuses to spawn; run whatever the shim itself runs (its .exe, or its
      // JavaScript entry under the host's Node — pipes are fine there).
      const shimTarget = piRunnable ? null : resolveShim(exe)
      const shimIsScript = Boolean(shimTarget) && !/\.exe$/i.test(shimTarget)
      const nodeRunnable = piRunnable || shimIsScript
      // ★ mcode is the one case where the host's Node is NOT enough: its package
      // carries a native module built against the Node that installed it, and
      // Electron-as-node refuses to load it ("compiled against a different
      // Node.js version … NODE_MODULE_VERSION"). Verified 2026-12-05: the same
      // `mcode exec` fails under Electron-as-node and succeeds under a real
      // node.exe. So its JavaScript entry runs under the real node.exe the
      // terminal tab already uses (PATH first, never a hard-coded machine path).
      // A configured `mcodePath` may point straight at the package's cli.js
      // instead of the npm shim — that is the only sensible value once the CLI
      // is installed into a private npm prefix, and there is no `.cmd` for
      // discover.js to unpack. Spawning a .js path directly makes Windows throw
      // and kills the SSE connection, so treat it exactly like a shim-unpacked
      // script: run it with the real node.exe.
      const directScript = cli === 'mcode' && /\.(c|m)?js$/i.test(exe) && fs.existsSync(exe)
      const mcodeEntry = cli === 'mcode'
        ? (shimIsScript ? shimTarget : (directScript ? exe : ''))
        : ''
      const mcodeRunnable = Boolean(mcodeEntry)
      const spawnExe = mcodeRunnable ? nodeForPty() : nodeRunnable ? process.execPath : (shimTarget || exe)
      const spawnArgs = piRunnable ? [piEntry, ...args]
          : mcodeRunnable ? [mcodeEntry, ...args]
            : shimIsScript ? [shimTarget, ...args]
              : args
      // ELECTRON_RUN_AS_NODE only means something to the Electron binary itself;
      // a real node.exe gets the environment untouched.
      const spawnEnv = nodeRunnable && !mcodeRunnable ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env
      // Pi must not see a global MiniMax key: it would win over the CN provider.
      if (cli === 'pi' && spawnEnv.MINIMAX_API_KEY) delete spawnEnv.MINIMAX_API_KEY
      const codexStdin = args.includes('-') && args[args.length - 1] === '-'
      const opencodeStdin = cli === 'opencode'
      const kimiStdin = cli === 'kimi'
      const mcodeStdin = cli === 'mcode'
      if (mcodeFreshNote) send({ kind: 'notice', text: mcodeFreshNote })
      // ★ 这条提示以前只赋值从未发送（2026-12-16 发现的存量 bug）：换通道自动新开
      //   会话时用户看不到原因，只觉得「怎么突然失忆了」。现在照 mcode 的样子发出去。
      if (codexFreshNote) send({ kind: 'notice', text: codexFreshNote })
      const child = spawn(spawnExe, spawnArgs, {
        cwd, env: spawnEnv, windowsHide: true,
        stdio: [claudeInput || codexStdin || opencodeStdin || kimiStdin || mcodeStdin || cli === 'pi' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      })
      child.panelStartedAt = Date.now()
      child.panelThreadKey = panelThreadKey || null
      child.panelTurnId = turnId
      LIVE_CHILDREN.add(child)
      setBusyChild(cli, slotKey, child)
      const startedStat = Date.now()
      const stat = botStat(cli)
      stat.turns += 1
      const release = () => {
        LIVE_CHILDREN.delete(child)
        const map = BUSY_CLI.get(cli)
        if (map && map.get(slotKey) === child) map.delete(slotKey)
        clearSteerable(cli, slotKey, child)
      }
      /**
       * Close this turn's stdin: claude and pi keep it open only so a mid-turn
       * message can be written to it, and the process will not exit until it is
       * closed. Called when the turn's terminal event arrives.
       */
      const endInput = () => {
        clearSteerable(cli, slotKey, child)
        try { child.stdin?.end() } catch { /* already gone */ }
      }

      // stdin stays open on purpose: it is the channel a mid-turn message uses.
      if (cli === 'claude' || cli === 'pi') setSteerable(cli, slotKey, child)
      if (claudeInput) {
        const content = [{ type: 'text', text: outgoing }]
        for (const image of images) {
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: image.mediaType, data: image.buffer.toString('base64') },
          })
        }
        try {
          child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`)
        } catch { /* the CLI may have exited already */ }
      } else if (cli === 'pi') {
        try {
          child.stdin.write(`${JSON.stringify({ type: 'prompt', message: outgoing })}\n`)
        } catch { /* the CLI may have exited already */ }
      } else if (codexStdin) {
        // See the argv comment above: a native exe on Windows receives argv
        // through the ANSI code page, which destroys CJK. Stdin is UTF-8.
        // ★ 2026-12-20：resume 时只发本轮消息 —— codex 自己带着会话历史，再
        //   replay 一遍就会每轮套娃「User: … / Assistant: …」（18 号事故）。
        try {
          child.stdin.write(codexSession ? outgoing : withHistory(outgoing, body.history, config.maxHistoryChars), 'utf8')
          child.stdin.end()
        } catch { /* the CLI may have exited already */ }
      } else if (opencodeStdin) {
        // Same reason as codex: the prompt goes over stdin as UTF-8, never argv.
        try {
          child.stdin.write(sessionId ? outgoing : withHistory(outgoing, body.history, config.maxHistoryChars), 'utf8')
          child.stdin.end()
        } catch { /* the CLI may have exited already */ }
      } else if (kimiStdin) {
        // kimi reads `-p --stdin` as UTF-8; resumes natively by session id.
        try {
          child.stdin.write(sessionId ? outgoing : withHistory(outgoing, body.history, config.maxHistoryChars), 'utf8')
          child.stdin.end()
        } catch { /* the CLI may have exited already */ }
      } else if (mcodeStdin) {
        // mcode resumes natively by session id, so the prompt is the bare
        // message — replaying the transcript would duplicate what it already has.
        // Only when the panel had to drop a stale session id does it replay, so
        // the thread keeps its context inside the fresh session.
        const text = mcodeSession ? outgoing : withHistory(outgoing, body.history, config.maxHistoryChars)
        try {
          child.stdin.write(text, 'utf8')
          child.stdin.end()
        } catch { /* the CLI may have exited already */ }
      }

      let buffer = ''
      // mcode reports an invocation refusal on one stream or the other depending
      // on where it failed; keep a tail of stdout too so the reason is never lost.
      let mcodeRaw = ''
      let sawResult = false
      // 本轮是否已经送出过可见正文（2026-12-19：空输出不能静默显示「完成」）
      let sawText = false
      // 最近一段被归入思考区的「口播正文」（用于跳过 result 里的重复回声）
      let claudeNarration = ''
      // claude 的 API 错误文本（isApiErrorMessage 合成消息）：以前被当占位话丢掉，
      // 若这一轮 CLI 没再发 result 事件，面板就只剩半截话、看不到任何报错。
      let claudeApiError = ''
      // ★ 2026-12-31：本轮实际用的模型（CLI 在 assistant 事件里自报的 model 字段）。
      //   状态栏以前只显示 CLI 配置文件里的模型，选了别的模型后就对不上。
      let claudeModel = ''
      // ★ 2027-01-01 状态栏实时化：claude 走 --include-partial-messages 后，每个模型调用
      //   都会发出 stream_event / message_delta（带本次调用的 usage 增量）；累加它就能
      //   在回合进行中实时更新「轮 · 步 · tok/s · token · 缓存%」，不用等 result。
      //   轮数：claude 的 message_start 每发起一次模型调用算一轮；步数：tool 调用次数。
      let claudeTurns = 0
      let claudeLive = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      let claudeToolCount = 0
      let claudeLiveAt = 0
      let stderrTail = ''

      // Long tasks go quiet for minutes (a build, a slow tool), and the CLI is
      // still working. What means "stuck" is *no output at all*, so the watchdog
      // is re-armed on every chunk instead of capping the whole run: the panel
      // used to report "timeout after 180000ms" while the CLI was still working.
      const idleMs = Number(config.idleTimeoutMs ?? config.timeoutMs ?? 0)
      // A CLI repeats its session id on every message; the panel only needs it
      // once, and re-sending hundreds of identical events bloated the stream.
      let lastSession
      const sendSession = (id) => {
        const value = String(id ?? '').trim()
        if (!value || value === lastSession) return
        lastSession = value
        if (cli === 'mcode') rememberMcodeSession(value, cwd)
        // 记住 codex 这条会话开在哪条通道上（换通道时不能 resume）。
        if (cli === 'codex') CODEX_SESSION_PROVIDER.set(value, hubProviderOf(config, model)?.key ?? '')
        send({ kind: 'session', id: value })
      }
      let idleTimer
      const armIdle = () => {
        if (!Number.isFinite(idleMs) || idleMs <= 0) return
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          send({ kind: 'error', text: `已经 ${Math.round(idleMs / 1000)} 秒没有任何输出，判定卡住，已停止这一轮` })
          killTree(child)
        }, idleMs)
      }
      const disarmIdle = () => clearTimeout(idleTimer)
      armIdle()

      // mcode's stream-json is dispatched on `type` only (unknown types are
      // ignored), so it lives in its own parser instead of the shared branch
      // chain below — see createMcodeParser.
      const mcodeParser = cli === 'mcode' ? createMcodeParser(send, sendSession, noteTouched) : null

      /** Turn one JSON line into panel events. */
      const handleLine = (line) => {
        if (mcodeParser) {
          // `exec.completed` is the run's own verdict: from then on the panel
          // treats the turn as "the CLI reported a result" (the exit code is
          // still checked on close). The parser does its own JSON parsing, so
          // it sees every line — including ones that are not JSON at all.
          if (mcodeParser.line(line)) sawResult = true
          return
        }
        const text = line.trim()
        if (!text.startsWith('{')) return
        let event
        try { event = JSON.parse(text) } catch { return }

        if (cli === 'opencode') {
          // opencode run --format json: one JSON object per event, each carrying
          // sessionID; text/reasoning arrive as whole parts, tool calls as
          // tool_use with a completed state object.
          if (event.sessionID) sendSession(String(event.sessionID))
          const part = event.part ?? {}
          if (event.type === 'text' && part.text) send({ kind: 'text', text: String(part.text) })
          if (event.type === 'reasoning' && part.text) send({ kind: 'thinking', text: String(part.text).slice(0, 4000) })
          if (event.type === 'tool_use') {
            const input = part.state?.input ?? {}
            const file = input.filePath || input.path || ''
            noteTouched(file)
            const detail = file || input.command || input.pattern || part.state?.title || ''
            send({ kind: 'tool', name: String(part.tool ?? 'tool'), detail: String(detail).slice(0, 200), args: (() => { try { return JSON.stringify(input).slice(0, 6000) } catch { return '' } })() })
            const patch = input.patch || part.state?.metadata?.diff
            if (typeof patch === 'string' && patch.trim() && file) send({ kind: 'diff', path: file, patch: clipText(patch) })
          }
          if (event.type === 'step_finish') {
            const tokens = part.tokens ?? {}
            send({
              kind: 'usage',
              usage: {
                input: tokens.input ?? null,
                output: tokens.output ?? null,
                cacheRead: tokens.cache?.read ?? null,
                cacheWrite: tokens.cache?.write ?? null,
                durationMs: null,
              },
            })
            if (part.cost) send({ kind: 'result', cost: part.cost })
          }
          if (event.type === 'error') {
            const message = event.error?.data?.message || event.error?.name || 'opencode 报错'
            send({ kind: 'error', text: String(message).slice(0, 400) })
          }
          return
        }

        if (cli === 'kimi') {
          // kimi -p --output-format stream-json: JSONL with role/type.
          // session.resume_hint carries the session id; assistant lines carry
          // either tool_calls or the final content; tool results are role=tool.
          if (event.role === 'meta' && event.type === 'session.resume_hint' && event.session_id) {
            sendSession(String(event.session_id))
            return
          }
          if (event.role === 'assistant') {
            const calls = Array.isArray(event.tool_calls) ? event.tool_calls : []
            if (calls.length) {
              for (const call of calls) {
                const fn = call?.function ?? {}
                let parsedArgs = {}
                try { parsedArgs = JSON.parse(String(fn.arguments ?? '{}')) } catch { parsedArgs = {} }
                noteTouched(parsedArgs.file_path ?? parsedArgs.path ?? parsedArgs.filePath)
                const detail = parsedArgs.command || parsedArgs.file_path || parsedArgs.path || parsedArgs.pattern || parsedArgs.description || ''
                send({
                  kind: 'tool',
                  name: String(fn.name ?? 'tool'),
                  detail: String(detail).slice(0, 200),
                  args: (() => { try { return JSON.stringify(parsedArgs).slice(0, 6000) } catch { return '' } })(),
                })
              }
              return
            }
            const content = typeof event.content === 'string' ? event.content : ''
            if (content.trim()) {
              sawText = true
              send({ kind: 'text', text: content })
            }
          }
          return
        }

        if (cli === 'pi') {
          // Pi's --mode json stream: session ids, assistant message_end, tool starts.
          if (event.type === 'session' && event.id) sendSession(event.id)
          if (event.type === 'message_end' && event.message?.role === 'assistant') {
            const parts = Array.isArray(event.message.content) ? event.message.content : []
            const text = parts.filter((part) => part?.type === 'text' && part.text).map((part) => part.text).join('')
            if (text) send({ kind: 'text', text })
            // Reasoning blocks (pi keeps them in the same content array): folded
            // in the panel, never mixed into the answer.
            const think = parts
              .filter((part) => part && (part.type === 'thinking' || part.type === 'reasoning'))
              .map((part) => String(part.thinking ?? part.text ?? ''))
              .filter(Boolean)
              .join('\n\n')
            if (think) send({ kind: 'thinking', text: think.slice(0, 4000) })
            if (event.message.errorMessage) send({ kind: 'error', text: String(event.message.errorMessage).slice(0, 400) })
            const usage = event.message.usage
            if (usage) {
              send({
                kind: 'usage',
                usage: {
                  input: usage.input ?? null,
                  output: usage.output ?? null,
                  cacheRead: usage.cacheRead ?? null,
                  cacheWrite: usage.cacheWrite ?? null,
                  durationMs: event.message.durationMs ?? null,
                },
              })
            }
          }
          if (event.type === 'agent_settled') {
            endInput()
            return
          }
          if (/^compaction/.test(String(event.type ?? ''))) {
            send({ kind: 'notice', text: '上下文已压缩（pi 自己的上下文被裁剪，气泡里的历史仍完整）' })
            return
          }
          if (event.type === 'tool_execution_start' || event.type === 'tool_start') {
            const detail = event.args?.command ?? event.args?.path ?? ''
            send({ kind: 'tool', name: event.toolName ?? event.name ?? 'tool', detail: String(detail).slice(0, 200) })
          }
          return
        }

        if (cli === 'claude') {
          if (event.type === 'system' && event.session_id) sendSession(event.session_id)
          // Compaction boundary: the CLI trimmed its own context. Say so instead
          // of letting the transcript silently drift from what the model sees.
          if (event.type === 'system' && /compact/i.test(String(event.subtype ?? ''))) {
            send({ kind: 'notice', text: '上下文已压缩（CLI 自己的上下文被裁剪，气泡里的历史仍完整）' })
          }
          if (event.type === 'result') endInput()
          if (event.type === 'stream_event') {
            const sub = event.event && typeof event.event === 'object' ? event.event : {};
            if (sub.type === 'message_start' && sub.message) {
              // 每发起一次模型调用算一轮（num_turns 同口径）；只取模型名。
              // 注意不要用 message_start 的 usage 累加：它报的是上下文侧估算，
              // message_delta 才是本次调用的最终用量（与 result.usage 对得上）。
              claudeTurns += 1;
              if (typeof sub.message.model === 'string' && sub.message.model && sub.message.model !== '<synthetic>') claudeModel = sub.message.model;
            } else if (sub.type === 'message_delta' && sub.usage) {
              const du = sub.usage || {};
              claudeLive = {
                ...claudeLive,
                input: (claudeLive.input || 0) + (Number(du.input_tokens) || 0),
                cacheRead: (claudeLive.cacheRead || 0) + (Number(du.cache_read_input_tokens) || 0),
                cacheWrite: (claudeLive.cacheWrite || 0) + (Number(du.cache_creation_input_tokens) || 0),
                output: (claudeLive.output || 0) + (Number(du.output_tokens) || 0),
              };
            } else if (sub.type !== 'message_start') {
              return;
            }
            // 每秒最多推一次实时 usage（避免刷屏），并带上本轮轮数/步数/时长
            const elapsedNow = Date.now() - startedStat;
            const liveTotal = (claudeLive.input || 0) + (claudeLive.cacheRead || 0) + (claudeLive.cacheWrite || 0) + (claudeLive.output || 0);
            if ((sub.type === 'message_start' || liveTotal > 0) && (!claudeLiveAt || Date.now() - claudeLiveAt >= 800)) {
              claudeLiveAt = Date.now();
              send({
                kind: 'usage',
                live: true,
                usage: { ...claudeLive, durationMs: elapsedNow },
                turns: claudeTurns,
                steps: claudeToolCount,
                model: claudeModel || null,
              });
            }
            return;
          }
          if (event.type === 'assistant') {
            const blocks = event.message?.content ?? []
            // ★ 2026-12-20 统帅反馈「WebUI 把占位话当回答发出来」：Claude Code 在
            //   --resume 续接时，如果上一轮最后一条是 user（assistant 记录缺失），
            //   conversationRecovery 会补一条合成 assistant 占位：model="<synthetic>"，
            //   正文 "No response requested."。它不是模型说的话 —— 绝不能当正文
            //   发给用户，也不能算 sawText。API 错误提示同理（由 result 的 is_error
            //   统一报错，避免正文里出现一段看似模型回答的错误文本）。
            const synthetic = String(event.message?.model ?? '') === '<synthetic>'
              || event.isApiErrorMessage === true
            if (!synthetic && typeof event.message?.model === 'string' && event.message.model && event.message.model !== '<synthetic>') {
              claudeModel = event.message.model
            }
            if (event.isApiErrorMessage === true) {
              const apiErrText = blocks
                .map((block) => (block?.type === 'text' ? String(block.text || '') : ''))
                .join('\n')
                .trim()
              if (apiErrText) claudeApiError = apiErrText.slice(0, 800)
            }
            // ★ 2026-12-20 统帅反馈「UI 把思维/过程也当正文显示」：CLI 在调用工具前
            //   会先输出一段“我先查一下…”的口播正文，其 stop_reason 是 tool_use
            //   （或同一条消息里带 tool_use 块）；真正给用户的答复是 stop_reason
            //   end_turn 的最后一段。口播不是答复 → 归入折叠区（thinking），正文
            //   只留最终答复。
            //   实测 stream-json 事件里 stop_reason 常为 null，所以前端 client.js 另有一条
            //   兜底：收到 tool 事件时把已流出的正文搬进 thinking。
            const stopReason = String(event.message?.stop_reason ?? '')
            const hasToolUse = blocks.some((block) => block?.type === 'tool_use')
            const isNarration = stopReason === 'tool_use' || hasToolUse
            for (const block of blocks) {
              if (block.type === 'text' && block.text) {
                if (synthetic || /^No response requested\.?$/i.test(String(block.text).trim())) continue
                if (isNarration) {
                  claudeNarration = String(block.text).trim()
                  send({ kind: 'thinking', text: String(block.text).slice(0, 4000) })
                } else {
                  sawText = true
                  send({ kind: 'text', text: block.text })
                }
              }
              // Extended thinking: show it as a foldable "思考" block, never as the answer.
              if (block.type === 'thinking' && (block.thinking || block.text)) {
                send({ kind: 'thinking', text: String(block.thinking ?? block.text).slice(0, 4000) })
              }
              if (block.type === 'tool_use') {
                const input = block.input ?? {}
                noteTouched(input.file_path ?? input.notebook_path ?? input.path)
                const detail = input.command ?? input.file_path ?? input.pattern ?? input.description ?? ''
                // `args` carries the whole input (clipped): the panel needs it to
                // draw native-looking cards — TodoWrite checklists, plan steps,
                // and the "which file / which command" line each tool shows.
                let args = ''
                try { args = JSON.stringify(input) } catch { args = '' }
                claudeToolCount += 1;
                send({
                  kind: 'tool',
                  name: block.name ?? 'tool',
                  detail: String(detail).slice(0, 200),
                  args: args.slice(0, 6000),
                })
                // Edits carry the change itself: send it so the panel can draw a diff.
                const path = typeof input.file_path === 'string' ? input.file_path : ''
                const before = typeof input.old_string === 'string' ? input.old_string : undefined
                const after = typeof input.new_string === 'string' ? input.new_string
                  : typeof input.content === 'string' ? input.content : undefined
                if (path && after !== undefined) {
                  send({
                    kind: 'diff',
                    path,
                    before: clipText(before ?? ''),
                    after: clipText(after),
                  })
                }
              }
            }
          }
          if (event.type === 'result') {
            sawResult = true
            if (event.session_id) sendSession(event.session_id)
            // Usage rides along so the panel can show the same stats line the
            // host UI has: turns, tokens, cache hit rate, speed, cost.
            // ★ 2026-12-31：实测（claude 2.1.358，--resume 连跑两轮）：
            //   - `usage` 是本次调用（= 面板这一轮）的量，逐轮可用；
            //   - `total_cost_usd` / `modelUsage` 是**整场会话累计**（--resume 后会带上之前的钱）；
            //   - `model_usage_since_last_result` 才是「上次 result 以来」的增量（带 costUSD）。
            //   以前把 total_cost_usd 直接当本轮成本发给前端，状态栏和气泡显示的其实是
            //   整场会话的钱，/cost 再把每条相加就翻了几倍。现在逐轮发本轮增量，
            //   没有增量字段时才退回累计值并标 cumulative（前端只显示、不再相加）。
            const usage = event.usage ?? {}
            const since = event.model_usage_since_last_result && typeof event.model_usage_since_last_result === 'object'
              ? Object.entries(event.model_usage_since_last_result)
              : []
            let roundUsage = null
            let roundCost = null
            let roundModel = claudeModel || ''
            if (since.length) {
              const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }
              for (const [name, item] of since) {
                if (!item || typeof item !== 'object') continue
                sum.input += Number(item.inputTokens) || 0
                sum.output += Number(item.outputTokens) || 0
                sum.cacheRead += Number(item.cacheReadInputTokens) || 0
                sum.cacheWrite += Number(item.cacheCreationInputTokens) || 0
                sum.cost += Number(item.costUSD) || 0
                if (!roundModel) roundModel = String(name)
              }
              roundUsage = { input: sum.input, output: sum.output, cacheRead: sum.cacheRead, cacheWrite: sum.cacheWrite }
              roundCost = sum.cost
            } else if (event.total_cost_usd != null) {
              roundCost = Number(event.total_cost_usd)
            }
            // modelUsage 的键也是「这轮用过的模型」（可能多个，如主模型 + 子 agent）
            if (!roundModel && event.modelUsage && typeof event.modelUsage === 'object') {
              const names = Object.keys(event.modelUsage).filter(Boolean)
              if (names.length) roundModel = names.join(', ')
            }
            send({
              kind: 'result',
              ok: event.is_error !== true,
              cost: roundCost,
              sessionCost: event.total_cost_usd ?? null,
              cumulative: since.length ? false : true,
              turns: event.num_turns ?? (claudeTurns || null),
              steps: claudeToolCount || null,
              model: roundModel || null,
              usage: roundUsage
                ? { ...roundUsage, durationMs: event.duration_ms ?? null }
                : {
                  input: usage.input_tokens ?? null,
                  output: usage.output_tokens ?? null,
                  cacheRead: usage.cache_read_input_tokens ?? null,
                  cacheWrite: usage.cache_creation_input_tokens ?? null,
                  durationMs: event.duration_ms ?? null,
                },
            })
            // ★ 本轮结果已出 = 这一轮结束：立刻收尾并通知前端，不再等子进程
            // 退出。以前 done 只在 child.on('close') 发，CLI 收尾期间界面一直
            // 显示「运行中」（/health 也按 process alive 算），用户以为卡死。
            // 2026-12-19 统帅反馈「无任务输出却显示完成任务」：
            // ① 出错轮 result.ok=false 前端不读 → 明确发 error 事件；
            // ② result 里带正文但 assistant 事件没送过时补发；
            // ③ 整轮一个字都没有 → 发 notice 明示，不静默「完成」。
            const isErr = event.is_error === true
            const rawResult = typeof event.result === 'string' ? event.result.trim() : ''
            // "No response requested." 是 CLI 在空回合时的合成占位，不当正文转发
            // （harness 注入的占位文本同样不进正文，与磁盘历史解析 isHarnessNoise 同规则）
            const plainResult = /^no response requested\.?$/i.test(rawResult) || isHarnessNoise(rawResult) ? '' : rawResult
            // 整轮只有工具调用前的口播时，CLI 的 result 可能把那段口播重复带回来：
            // 已经归入思考区的内容不再当正文发一遍。
            const resultText = claudeNarration && plainResult === claudeNarration ? '' : plainResult
            if (isErr) {
              send({ kind: 'error', text: (resultText || claudeApiError || '本轮执行出错（CLI 未返回错误详情）').slice(0, 800) })
            } else if (!sawText && resultText) {
              sawText = true
              send({ kind: 'text', text: resultText })
            } else if (!sawText && claudeNarration) {
              // ★ 2026-12-20 统帅反馈「有一轮没有输出就结束了」：本轮只有工具调用前的
              //   口播（已归入思考区），工具跑完没有最终答复、result 又是同一段回声被
              //   抑制 → 正文空白、前端只看到一句 notice。这里把最后一段口播从思考区
              //   提升回可见正文（前端收到 fromNarration 会把思考区里那段去掉，不重复）。
              sawText = true
              send({ kind: 'text', text: claudeNarration, fromNarration: true })
            } else if (!sawText && !resultText) {
              send({ kind: 'notice', text: '本轮已结束，但没有可见正文输出（CLI 只执行了工具或空回合）' })
            }
            child.turnSettled = true
            try {
              const made = readableArtifacts(collectTurnArtifacts(cwd, startedAt, 10, [...touchedFiles]))
              if (made.length) send({ kind: 'artifacts', items: made })
            } catch { /* best effort: never fail the turn for this */ }
            stat.lastAt = Date.now()
            stat.lastMs = Date.now() - startedStat
            send({ kind: 'done', code: 0 })
            res.end()
            releaseTurn()
          }
          return
        }

        // codex --json
        if (event.type === 'thread.started' && event.thread_id) sendSession(event.thread_id)
        if (event.type === 'item.completed') {
          const item = event.item ?? {}
          if (item.type === 'agent_message' && item.text) {
            sawText = true
            send({ kind: 'text', text: item.text })
          }
          else if (item.type === 'reasoning') {
            const raw = item.text ?? (Array.isArray(item.summary)
              ? item.summary.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('\n')
              : '')
            if (raw) send({ kind: 'thinking', text: String(raw).slice(0, 4000) })
          }
          else if (item.type === 'command_execution' && item.command) send({ kind: 'tool', name: 'shell', detail: String(item.command).slice(0, 200) })
          else if (item.type === 'file_change') {
            const changeList = Array.isArray(item.changes) ? item.changes : []
            const listed = changeList
              .map((change) => String(change?.path ?? change?.file_path ?? ''))
              .filter(Boolean)
            for (const change of changeList) noteTouched(change?.path ?? change?.file_path)
            noteTouched(item.path ?? item.file_path)
            const file = String(item.path ?? item.file_path ?? listed.join(', '))
            send({ kind: 'tool', name: 'edit', detail: file.slice(0, 200) })
            // codex reports the applied change as a unified diff when it has one
            const patch = item.patch ?? item.diff ?? item.unified_diff ?? item.unifiedDiff
            if (typeof patch === 'string' && patch.trim()) send({ kind: 'diff', path: file, patch: clipText(patch) })
          }
          else if (item.type === 'error' && item.message && !/unrecognized configuration/.test(String(item.message))
            && !/Model metadata for .* not found/i.test(String(item.message))) {
            send({ kind: 'notice', text: String(item.message).slice(0, 300) })
          }
        }
        if (event.type === 'turn.completed') {
          const usage = event.usage ?? {}
          sawResult = true
          // ★ 2026-12-20 18号事故：上游偶尔回 200 空壳（prompt/output 都是 0），
          //   codex 会正常结束这一轮但不给任何正文。不能静默显示「已完成」。
          if (!sawText) {
            send({ kind: 'notice', text: '本轮已结束，但没有可见正文输出（上游返回了空响应，或只执行了工具）' })
          }
          send({
            kind: 'usage',
            usage: {
              input: usage.input_tokens ?? null,
              output: usage.output_tokens ?? null,
              cacheRead: usage.cached_input_tokens ?? null,
              cacheWrite: usage.cache_write_input_tokens ?? null,
              reasoning: usage.reasoning_output_tokens ?? null,
              durationMs: null,
            },
          })
        }
        if (event.type === 'turn.failed' || event.type === 'error') {
          const message = event.error?.message ?? event.message ?? 'codex failed'
          send({ kind: 'error', text: String(message).slice(0, 400) })
        }
      }

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        armIdle()
        if (cli === 'mcode') mcodeRaw = (mcodeRaw + chunk).slice(-4_000)
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index)
          buffer = buffer.slice(index + 1)
          handleLine(line)
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        armIdle()
        stderrTail = (stderrTail + chunk).slice(-2_000)
      })

      child.on('error', (error) => {
        disarmIdle()
        cleanupImages()
        release()
        send({ kind: 'error', text: error.message })
        send({ kind: 'done' })
        res.end()
        releaseTurn()
      })
      child.on('close', (code) => {
        disarmIdle()
        cleanupImages()
        release()
        if (buffer.trim()) handleLine(buffer)
        // A message that only ever streamed deltas (the run was cut off before
        // its `item.completed`) still has to reach the bubble.
        mcodeParser?.flush()
        // Codex reports no structured patch; ask git what this round touched.
        if (cli === 'codex') {
          for (const change of collectWorkspaceChanges(cwd, startedAt)) {
            send({ kind: 'diff', path: change.path, patch: change.patch })
          }
        }
        const failureText = cli === 'mcode' ? `${stderrTail}\n${mcodeRaw}` : stderrTail
        // A session mcode can no longer resume must not stay in the thread: the
        // next send would fail exactly the same way.
        if (cli === 'mcode' && sessionId && MCODE_STALE_SESSION.test(failureText)) {
          MCODE_SESSION_CWD.delete(sessionId)
          // An empty id tells the client to forget this thread's session id.
          send({ kind: 'session', id: '' })
        }
        // ★ 2026-12-20 18号事故：会话被另一个 codex 进程占着写锁时，这条 session
        //   已经接不上。★ 2026-12-21：终端页签现在会 resume 聊天会话，占锁多半
        //   只是终端页签还开着 —— 不再丢弃会话 id（丢掉会显得聊天失忆），
        //   保留它并提示用户切回对话（关闭终端页签）后重发即可。
        const codexLocked = cli === 'codex' && /already has an active writer|thread-store conflict/i.test(failureText)
        if (codexLocked && sessionId) {
          send({ kind: 'notice', text: '这条会话正被终端页签占着写锁：先切回对话（关闭终端页签）再发一次即可，会话和历史都还在。' })
        }
        if (cli === 'codex' && code === 0 && !sawText && !sawResult) {
          send({ kind: 'notice', text: '本轮已结束，但没有可见正文输出（上游返回了空响应，或只执行了工具）' })
        }
        const noisy = failureText
          .split(/\r?\n/)
          .filter((line) => line.trim() && !/unrecognized_model|preferred_auth_method/.test(line))
          .slice(-5)
          .map((line) => (cli === 'mcode' ? line.slice(0, 300) : line))
          .join('\n')
        if (code !== 0 && !sawResult) {
          const friendly = friendlyCliFailure(failureText) || claudeApiError
          stat.lastError = String(friendly || `exit ${code}`).slice(0, 160)
          // A bare "exit 1" with no stderr is almost never the CLI's own verdict:
          // it is what a killed child looks like (plugin reload, Stop, taskkill).
          // Say that, instead of leaving the user thinking pi is broken.
          const bare = !friendly && !noisy
          send({
            kind: 'error',
            text: friendly
              || `exit ${code}${noisy ? `: ${noisy}` : ''}${bare ? '（CLI 没有任何输出，多半是被中断了：插件重载、点了停止，或同一会话被另一个进程占用。重发一次通常就好）' : ''}`,
          })
        } else if (claudeApiError && !sawResult) {
          // CLI 退出了（code 0）但这一轮只收到了 API 错误提示、没发 result：
          // 把错误亮到面板，别让用户以为派塔台无声卡死。
          stat.lastError = claudeApiError.slice(0, 160)
          send({ kind: 'error', text: claudeApiError.slice(0, 800) })
        } else {
          stat.lastError = null
        }
        // 本轮产物（2026-12-16）：「交付物点开就能看」——这一轮在 agent 工作目录里新写/改过的文件
        // 自动作为卡片发给客户端（不必等 agent 在回答里写出绝对路径）。
        try {
          const made = readableArtifacts(collectTurnArtifacts(cwd, startedAt, 10, [...touchedFiles]))
          if (made.length) send({ kind: 'artifacts', items: made })
        } catch { /* best effort: never fail the turn for this */ }
        stat.lastAt = Date.now()
        stat.lastMs = Date.now() - startedStat
        if (!res.writableEnded) {
          send({ kind: 'done', code })
          res.end()
        }
        releaseTurn()
      })
      // ★ 2026-12-21：以前监听 req.on('close') —— 对 POST 请求，body 一读完 req 的
      //   close 就会触发（Node 语义：IncomingMessage 读完即 close），而且它注册在
      //   几个 await 之后，绝大多数时候根本等不到。改成 res.on('close') 且只在
      //   「响应没写完就被关了」时认定浏览器走了（真正的断开）。
      res.on('close', () => {
        if (res.writableEnded) return
        // ★ 浏览器走了 ≠ 这一轮失败了。CLI 只要还活着就说明它还在工作（可能正
        // 跑一条半小时的命令），这时把它杀掉等于把这一轮白干。所以这里**不杀**：
        // 让它干完，输出没人接就是了 —— 它的文件改动、它自己的会话记录都会落地。
        // 真正的「停止」有两条明确的路：面板的停止按钮（POST /stop）和插件卸载。
        // 这里只留一个只针对「没人看」的兜底上限，防止永久僵尸。
        if (child.exitCode === null && !child.killed) {
          const capMs = Number(config.orphanCapMs) > 0 ? Number(config.orphanCapMs) : 2 * 60 * 60_000
          const capTimer = setTimeout(() => {
            try { killTree(child) } catch { /* gone */ }
          }, capMs)
          if (typeof capTimer.unref === 'function') capTimer.unref()
          log(`chat ${cli}: 浏览器断开但 CLI 还在跑，让它跑完（上限 ${Math.round(capMs / 60000)} 分钟）`)
          return
        }
        disarmIdle()
        cleanupImages()
        release()
      })
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/chat',
    handler: handleChat,
  }), 'ai-panel: chat route')

  /**
   * ★ v1.4 GET /dsh-ai-panel/chat-stream?turn=<id>&after=<seq>
   * 断线续传：补发 after 之后的事件，没结束就继续挂在这条 SSE 上收（与 /chat 同样
   * 每 15 秒发注释心跳）。客户端浏览器刷新 / 网络抖动后重连到同一轮，输出一条不丢。
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/chat-stream',
    handler: async (req, res) => {
      if (req.method !== 'GET') {
        res.statusCode = 405
        res.setHeader('allow', 'GET')
        res.end()
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const turnId = String(url.searchParams.get('turn') ?? '').trim()
      const turn = turnId ? TURN_STREAMS.get(turnId) : null
      if (!turn) {
        res.statusCode = 404
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ ok: false, error: '这一轮已经结束太久，或者服务重启过；结果请看会话记录。' }))
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.on('error', () => { /* client gone */ })
      res.write(': open\n\n')
      let closed = false
      let wroteAny = false
      // after=<seq>：从这条 seq 起补发（断线重连）；after=tail 或不带：只收后续事件
      // （页面刷新后挂回来，之前的正文已经在本地气泡里）。
      const afterParam = url.searchParams.get('after')
      let cursor = afterParam === null || afterParam === 'tail' || afterParam === ''
        ? turn.seq
        : Math.max(1, Math.floor(Number(afterParam) || 1))
      const writeEvent = (payload) => {
        if (closed || res.writableEnded || res.destroyed) return
        try { res.write(`data: ${JSON.stringify(payload)}\n\n`); wroteAny = true } catch { /* client gone */ }
      }
      const ping = setInterval(() => {
        if (closed || res.writableEnded || res.destroyed) return
        try { res.write(': ping\n\n') } catch { /* client gone */ }
      }, 15000)
      const cleanup = () => {
        closed = true
        clearInterval(ping)
        turn.waiters.delete(wake)
      }
      const wake = () => {
        if (closed) return
        for (const entry of turn.events) {
          if (entry.seq < cursor) continue
          writeEvent(entry.payload)
          cursor = entry.seq + 1
        }
        if (turn.done === true) {
          // 这一轮已经收尾：如果重连者还一条都没收到（after 已经过了最后一条），
          // 补发最后那条 done，让流能正常结束。
          if (!wroteAny) {
            const last = [...turn.events].reverse().find((entry) => entry.payload && entry.payload.kind === 'done')
            if (last) writeEvent(last.payload)
          }
          cleanup()
          try { res.end() } catch { /* already closed */ }
        }
      }
      res.on('close', cleanup)
      turn.waiters.add(wake)
      wake()
    },
  }), 'ai-panel: chat stream resume route')

  /**
   * 飞书入站与浏览器走同一条 handleChat 执行链：这里把真实请求/响应伪装成一次
   * POST /dsh-ai-panel/chat，收集它发出来的 SSE 事件，供服务端 IM 桥使用。
   * 不做任何额外安装，也不经过网络回环（不需要浏览器凭据）。
   */
  function parseChatEvents(raw) {
    const events = []
    for (const frame of String(raw || '').split(/\r?\n\r?\n/)) {
      const trimmed = frame.trim()
      if (!trimmed.startsWith('data:')) continue
      try { events.push(JSON.parse(trimmed.slice(5).trim())) } catch { /* 非 JSON 注释帧 */ }
    }
    return events
  }

  async function runHeadlessChat(cli, payload = {}) {
    // 飞书里没人盯审批卡片，与自动任务同规矩：按各 CLI 的「完全放行」档跑
    // （claude 仍有 deny-list 守门；各 CLI 自己的配置一字不改）。
    const body = { permission: botPermission(cli), ...payload, cli }
    const request = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')])
    request.method = 'POST'
    request.url = '/dsh-ai-panel/chat'
    request.headers = { host: `127.0.0.1:${SELF_PORT || process.env.PI_TOWER_PORT || 3111}`, 'content-type': 'application/json' }
    let raw = ''
    const response = new Writable({
      write(chunk, _encoding, callback) { raw += chunk.toString('utf8'); callback() },
    })
    response.statusCode = 200
    response.headers = {}
    response.setHeader = (name, value) => { response.headers[String(name).toLowerCase()] = value; return response }
    response.getHeader = (name) => response.headers[String(name).toLowerCase()]
    response.removeHeader = (name) => { delete response.headers[String(name).toLowerCase()] }
    response.writeHead = (code, headers = {}) => { response.statusCode = code; for (const [key, value] of Object.entries(headers || {})) response.headers[String(key).toLowerCase()] = value; return response }
    response.flushHeaders = () => {}
    const settled = new Promise((resolve) => {
      response.on('finish', resolve)
      response.on('close', resolve)
      response.on('error', resolve)
    })
    let thrown = null
    try { await handleChat(request, response) } catch (error) { thrown = error }
    if (!response.writableEnded) {
      await Promise.race([settled, new Promise((resolve) => { const timer = setTimeout(resolve, 4 * 60 * 60 * 1000); if (typeof timer.unref === 'function') timer.unref() })])
    }
    const events = parseChatEvents(raw)
    let text = ''
    let thinking = ''
    let sessionId = null
    const errors = []
    const tools = []
    const diffs = []
    const notices = []
    const artifacts = []
    let usage = null
    let cost = null
    let turns = null
    let doneCode = null
    for (const event of events) {
      if (event.kind === 'session') sessionId = event.id || null
      else if (event.kind === 'text' && event.text) text = text ? `${text}\n\n${event.text}` : event.text
      else if (event.kind === 'thinking' && event.text) thinking = thinking ? `${thinking}\n\n${event.text}` : event.text
      else if (event.kind === 'tool') tools.push({ name: event.name, detail: event.detail, ...(event.args ? { args: event.args } : {}) })
      else if (event.kind === 'diff' && event.path) diffs.push({ path: event.path, patch: event.patch, ...(event.before != null ? { before: event.before } : {}), ...(event.after != null ? { after: event.after } : {}) })
      else if (event.kind === 'notice' && event.text) notices.push(String(event.text))
      else if (event.kind === 'artifacts' && Array.isArray(event.items)) artifacts.push(...event.items)
      else if (event.kind === 'result') {
        if (event.cost != null) cost = event.cost
        if (event.turns != null) turns = event.turns
        if (event.usage) usage = event.usage
      }
      else if (event.kind === 'error') errors.push(String(event.text || ''))
      else if (event.kind === 'usage') usage = event.usage || null
      else if (event.kind === 'done') doneCode = event.code ?? 0
    }
    if (thrown) errors.push(String(thrown?.message ?? thrown))
    if (!events.length && !thrown && response.statusCode >= 400) {
      // 路由在开 SSE 之前就用 JSON 报错（CLI 没装、prompt 为空…）：照样算本轮失败
      let detail = ''
      try { detail = String(JSON.parse(raw || '{}')?.error || '') } catch { detail = '' }
      errors.push(detail || `HTTP ${response.statusCode}`)
    }
    return { text, thinking, errors, sessionId, tools, usage, diffs, notices, artifacts, cost, turns, doneCode: doneCode ?? (thrown ? 1 : 0), events }
  }

  // 桌面会话与每席设置（模型 / 权限 / 思考）的服务端镜像（v101）
  const desktopState = createDesktopStateStore({
    filePath: path.join(
      config.feishuHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
      'ai-panel-desktop.json',
    ),
    log: (message) => log(`desktop-state: ${message}`),
  })

  // 内置飞书桥：只对飞书入站回合回发飞书；电脑端消息只通过 shared-threads 同步到本机 UI。
  const feishuIm = createFeishuIm({
    log: (message) => log(`feishu: ${message}`),
    ...(config.feishuHome ? { homeDir: config.feishuHome } : {}),
    // 飞书跟随面板当前会话：入站消息落到 desktop-state 里 activeKey 指向的那条线程。
    desktop: desktopState,
    runTurn: runHeadlessChat,
    // ★ 2026-12-31：按线程判断忙不忙 —— 飞书消息落在哪条线程，就只等那条线程；
    //   别的会话在跑不影响（不再 15 分钟放弃：见 feishu-im waitForIdle）。
    isBusy: (cli, threadKey) => {
      if (threadKey === undefined || threadKey === null || threadKey === '') return busyChildren(cli).length > 0
      return Boolean(busyChildFor(cli, threadKey))
    },
  })
  ctx.effect(() => {
    feishuIm.startAll()
    return () => feishuIm.close()
  }, 'ai-panel: built-in feishu im')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/im',
    handler: async (req, res) => {
      const reply = (payload, code = 200) => {
        res.statusCode = code
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(payload))
      }
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (req.method === 'GET') { reply(feishuIm.status()); return }
        if (req.method !== 'POST') { reply({ ok: false, error: 'GET/POST only' }, 405); return }
        const body = await readBody(req, 256 * 1024)
        const action = String(body.action || 'save')
        if (action === 'status') { reply(feishuIm.status()); return }
        const cli = String(body.cli || '').trim()
        if (!FEISHU_SEATS.includes(cli)) { reply({ ok: false, error: '这个席位不接入内置飞书' }, 400); return }
        if (action === 'qr-start') { reply(feishuIm.beginProvisioning(cli)); return }
        if (action === 'qr-repair-typing') { reply(feishuIm.beginPermissionRepair(cli)); return }
        if (action === 'qr-cancel') { reply(feishuIm.cancelProvisioning(cli)); return }
        if (action === 'save') { reply(await feishuIm.saveSeat(cli, body)); return }
        if (action === 'disable') { reply(await feishuIm.saveSeat(cli, { enabled: false })); return }
        if (action === 'clear') { reply(await feishuIm.saveSeat(cli, { enabled: false, clearSecret: true, appId: '', allowedOpenIds: [] })); return }
        reply({ ok: false, error: `unknown action: ${action}` }, 400)
      } catch (error) {
        reply({ ok: false, error: String(error?.message ?? error) }, 400)
      }
    },
  }), 'ai-panel: feishu im config')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/shared-threads',
    handler: async (req, res) => {
      const reply = (payload, code = 200) => {
        res.statusCode = code
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(payload))
      }
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (req.method === 'GET') {
          const cli = String(url.searchParams.get('cli') || '').trim()
          if (cli) {
            sendJson(req, res, { ok: true, cli, threads: feishuIm.listThreads(cli) }, { cache: true })
            return
          }
          // v104：不带 cli 时一次返回全部席位的共享线程（前端从 5 个并发请求合并成 1 个）。
          const seats = {}
          for (const seat of FEISHU_SEATS) seats[seat] = feishuIm.listThreads(seat)
          sendJson(req, res, { ok: true, seats }, { cache: true })
          return
        }
        if (req.method !== 'POST') { reply({ ok: false, error: 'GET/POST only' }, 405); return }
        const body = await readBody(req, 8 << 20)
        const cli = String(body.cli || '').trim()
        if (!FEISHU_SEATS.includes(cli)) { reply({ ok: false, error: '这个席位不接入内置飞书' }, 400); return }
        reply({ ok: true, threads: feishuIm.syncThreads(cli, body.threads) })
      } catch (error) {
        reply({ ok: false, error: String(error?.message ?? error) }, 400)
      }
    },
  }), 'ai-panel: shared threads')

  /**
   * 桌面会话与每席设置的服务端镜像（v101）：
   * localStorage 只属于单个浏览器 / 单个 origin（换浏览器、清站点数据、127.0.0.1 ↔
   * 局域网 IP 都会丢），20/21/22 号又没有飞书共享线程兜底，会话和模型选择一关页面
   * 就没了。这里把桌面线程（非 im: 共享线程）与 model / permission / thinking 存进
   * data/ai-panel-desktop.json，页面打开时由前端「本地优先、服务端补齐」合并恢复。
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/desktop-state',
    handler: async (req, res) => {
      const reply = (payload, code = 200) => {
        res.statusCode = code
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(payload))
      }
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (req.method === 'GET') {
          const cli = String(url.searchParams.get('cli') || '').trim()
          // v1.3：一次拉全部席位（前端每 5 秒轮询飞书写入，6 个并发请求合成 1 个）。
          if (cli === 'all') {
            const seats = {}
            for (const seat of DESKTOP_SEATS) seats[seat] = desktopState.list(seat)
            sendJson(req, res, { ok: true, seats }, { cache: true })
            return
          }
          if (!DESKTOP_SEATS.includes(cli)) { reply({ ok: false, error: `unknown seat: ${cli}` }, 400); return }
          sendJson(req, res, { ok: true, cli, state: desktopState.list(cli) }, { cache: true })
          return
        }
        if (req.method !== 'POST') { reply({ ok: false, error: 'GET/POST only' }, 405); return }
        const body = await readBody(req, 16 << 20)
        const cli = String(body.cli || '').trim()
        if (!DESKTOP_SEATS.includes(cli)) { reply({ ok: false, error: `unknown seat: ${cli}` }, 400); return }
        const saved = desktopState.save(cli, body)
        // 客户端只检查 response.ok，不回读状态；避免每存一次就再传 4.7MB 回去
        reply({ ok: true, saved: true, updatedAt: saved?.updatedAt ?? null })
      } catch (error) {
        reply({ ok: false, error: String(error?.message ?? error) }, 400)
      }
    },
  }), 'ai-panel: desktop state')

  /**
   * POST /dsh-ai-panel/mcp?turn=<id> — this plugin IS claude's permission host.
   * `claude -p` never prints "may I?" on stdout; it calls the tool named by
   * --permission-prompt-tool instead. So the panel exposes that tool as a tiny
   * MCP server, parks the call, and answers it with the human's click.
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/mcp',
    handler: async (req, res) => {
      const reply = (id, result) => {
        const body = JSON.stringify({ jsonrpc: '2.0', id, result })
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        })
        res.end(body)
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' }).end()
        return
      }
      let payload
      try {
        payload = await readBody(req, 1 << 20)
      } catch {
        res.writeHead(400).end()
        return
      }
      const turnId = String(new URL(req.url ?? '/', 'http://localhost').searchParams.get('turn') ?? '')
      const turn = APPROVAL_TURNS.get(turnId)
      const messages = Array.isArray(payload) ? payload : [payload]
      for (const message of messages) {
        const method = String(message?.method ?? '')
        if (method === 'initialize') {
          reply(message.id, {
            protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'linux-pi-tower', version: panelVersion() },
          })
          return
        }
        if (method === 'tools/list') {
          reply(message.id, {
            tools: [{
              name: 'approval_prompt',
              description: 'Ask the human in the DeepSeek Harness panel to allow or deny a tool call.',
              inputSchema: {
                type: 'object',
                properties: {
                  tool_name: { type: 'string' },
                  input: { type: 'object' },
                  tool_use_id: { type: 'string' },
                },
              },
            }],
          })
          return
        }
        if (method === 'tools/call') {
          const args = message.params?.arguments ?? {}
          const input = args.input && typeof args.input === 'object' ? args.input : {}
          if (!turn) {
            // The turn that asked is gone (browser closed, thread switched):
            // nobody can approve, so say no instead of hanging the CLI.
            reply(message.id, {
              content: [{ type: 'text', text: JSON.stringify({ behavior: 'deny', message: '面板里这一轮已经结束，没有人能批准这次操作。' }) }],
            })
            return
          }
          const id = randomUUID()
          let argsJson = ''
          try { argsJson = JSON.stringify(input).slice(0, 4000) } catch { argsJson = '' }
          turn.send({
            kind: 'approval',
            id,
            tool: String(args.tool_name ?? 'tool'),
            detail: describeApproval(args.tool_name, input),
            args: argsJson,
          })
          let timedOut = false
          // If this HTTP exchange dies while we are parked, claude would wait
          // for a reply that can never come: say no immediately instead.
          res.on('close', () => {
            if (!res.writableEnded) resolveApproval(id, false)
          })
          const allow = await new Promise((resolve) => {
            const timer = setTimeout(() => {
              APPROVAL_CALLS.delete(id)
              timedOut = true
              resolve(false)
            }, APPROVAL_TIMEOUT_MS)
            APPROVAL_CALLS.set(id, { resolve, timer, turnId, tool: String(args.tool_name ?? 'tool') })
          })
          turn.send({ kind: 'approval-end', id, allow, timedOut })
          if (timedOut) {
            turn.send({
              kind: 'notice',
              text: `审批 2 分钟没人点，已按「拒绝」处理（${describeApproval(args.tool_name, input)}）。想不再被问，把权限档位切到「完全放行」。`,
            })
          }
          reply(message.id, {
            content: [{
              type: 'text',
              text: JSON.stringify(allow
                ? { behavior: 'allow', updatedInput: input }
                : {
                  behavior: 'deny',
                  message: timedOut ? '五分钟内没有人回应，已按拒绝处理。' : '你在面板里点了拒绝。',
                }),
            }],
          })
          return
        }
        if (!message?.id) {
          // notifications/initialized and friends carry no id: nothing to answer.
          res.writeHead(202).end()
          return
        }
        reply(message.id, {})
        return
      }
      if (!res.writableEnded) res.writeHead(202).end()
    },
  }), 'ai-panel: approval mcp')

/** Last geometry the terminal pane reported (see client's term-geom POST). */
const TERM_GEOM = { value: null, recent: [] }

  /**
   * GET/POST /dsh-ai-panel/term-geom — the terminal tab measures itself in the
   * browser and posts the numbers here, so "it only fills half the pane" can be
   * answered with real pixels instead of a screenshot.
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/term-geom',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.method === 'POST') {
        try {
          TERM_GEOM.value = { ...(await readBody(req)), at: new Date().toISOString() }
          // 保留最近 20 条：诊断时事件顺序（icon-mount/unmount、opened、streaming）比单条更有用
          TERM_GEOM.recent = [...(TERM_GEOM.recent ?? []), TERM_GEOM.value].slice(-20)
        } catch (error) {
          res.end(JSON.stringify({ ok: false, error: error.message }))
          return
        }
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.end(JSON.stringify({ ok: true, geom: TERM_GEOM.value, recent: TERM_GEOM.recent ?? [] }))
    },
  }), 'ai-panel: term geometry')

  /** POST /dsh-ai-panel/approve { id, allow } — the card's two buttons. */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/approve',
    handler: async (req, res) => {
      const reply = (payload, code = 200) => {
        res.statusCode = code
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(payload))
      }
      if (req.method !== 'POST') { reply({ ok: false, error: 'POST only' }, 405); return }
      let body
      try { body = await readBody(req) } catch (error) { reply({ ok: false, error: error.message }, 400); return }
      const id = String(body.id ?? '')
      const ok = resolveApproval(id, Boolean(body.allow))
      reply({ ok, id })
    },
  }), 'ai-panel: approval decision')

  /**
   * GET /dsh-ai-panel/diag — what the turn bookkeeping currently holds. A CLI
   * that "says nothing" is usually parked on an approval or still marked busy
   * from a kill that lost the handle; this says which, without guessing.
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/diag',
    handler: (req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        ok: true,
        busy: [...BUSY_CLI.entries()].flatMap(([cli, map]) => [...(map || new Map()).entries()].map(([slot, child]) => ({
          cli,
          slot: slot || null,
          pid: child?.pid ?? null,
          threadKey: child?.panelThreadKey || null,
          turnId: child?.panelTurnId || null,
          running: childRunning(child),
        }))),
        turns: [...APPROVAL_TURNS.keys()],
        parked: [...APPROVAL_CALLS.entries()].map(([id, call]) => ({ id, turnId: call.turnId, tool: call.tool })),
        steerable: [...STEERABLE.entries()].flatMap(([cli, map]) => [...(map || new Map()).keys()].map((slot) => ({ cli, threadKey: slot || null }))),
        liveChildren: LIVE_CHILDREN.size,
        // Terminal panes: which CLI each open pty belongs to, plus whatever the
        // browser last reported about itself (stage / rows / frames).
        ptys: [...PTY_SESSIONS.entries()].map(([id, entry]) => ({ id, cli: entry.cli ?? null, startedAt: entry.startedAt ?? null })),
        termGeom: TERM_GEOM.value,
      }))
    },
  }), 'ai-panel: diag')

  /**
   * GET /dsh-ai-panel/updates[?refresh=1] — 每个坐席有没有新版本（只读检查，不安装）。
   * 结果在服务端缓存；?refresh=1 强制立即重查。网络失败只让对应坐席没有最新版号，
   * 不影响面板其它功能，也不会把旧缓存清掉。
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/updates',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const force = url.searchParams.get('refresh') === '1'
      let payload
      try {
        // 首次探活（逐个 CLI --version + 查 npm 源）要好几秒：最多等 2 秒，
        // 超了先回「检查中」占位，后台继续算，下次请求拿到真结果。别让一个慢请求堵住浏览器连接。
        const timer = new Promise((resolve) => {
          const t = setTimeout(() => resolve(null), 2000)
          if (typeof t.unref === 'function') t.unref()
        })
        const result = await Promise.race([updateChecker.get({ force }), timer])
        payload = result ?? { ok: true, checking: true, checkedAt: null, agents: {}, updatable: [] }
      } catch (error) {
        payload = { ok: false, checkedAt: new Date().toISOString(), agents: {}, updatable: [], error: String(error?.message ?? error) }
      }
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(payload))
    },
  }), 'ai-panel: updates')

  // GET /dsh-ai-panel/version — 面板版本号唯一出口（读 package.json）。
  // 顶栏、左下角、静态资源缓存参数都从这里取，改版本只改 package.json 一处。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/version',
    handler: (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify({ ok: true, version: panelVersion(), edition: PANEL_EDITION }))
    },
  }), 'ai-panel: version')

  /**
   * 内置技能集合（Linux PI TOWER）：让面板里的 agent 自己帮用户装 CLI、对接模型枢纽。
   *   GET  /dsh-ai-panel/cli-setup                       → 六席自检 + 技能目录
   *   GET  /dsh-ai-panel/cli-setup?cli=claude            → 该席位的手册全文（SKILL.md + references/cli.md）
   *   GET  /dsh-ai-panel/cli-setup?cli=claude&prompt=1   → 直接可发给 agent 的对接提示词
   *   POST /dsh-ai-panel/cli-setup {action:'apply', paths:{…}, cwds:{…}}
   *        → 写派塔台自己的本机配置（~/.dsh/ai-panel-config.json），运行中立即生效，不重启
   * 只读写派塔台自己的配置与技能文档，不碰任何 CLI 的配置文件。
   */
  const skillRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'skills', 'pi-tower')
  const readSkillDoc = (cli) => {
    const parts = []
    try { parts.push(fs.readFileSync(path.join(skillRoot, 'SKILL.md'), 'utf8')) } catch { /* 技能缺失 */ }
    const refFile = path.join(skillRoot, 'references', `${cli}.md`)
    try {
      if (cli && fs.existsSync(refFile)) parts.push('\n\n---\n\n' + fs.readFileSync(refFile, 'utf8'))
    } catch { /* 忽略 */ }
    return parts.join('')
  }
  const setupSummary = () => {
    const report = config.discovery ?? probeAgents(config, { raw: config.rawConfig ?? {} })
    return {
      agents: report.agents.map((a) => ({
        cli: a.cli, label: a.label, path: a.path, exists: a.exists, source: a.source,
        cwd: a.cwd, cwdSource: a.cwdSource, install: a.install, node: a.node ?? null,
        configured: a.configured, candidates: a.candidates,
      })),
      skillRoot,
      version: panelVersion(),
    }
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/cli-setup',
    handler: async (req, res) => {
      const reply = (payload, code = 200) => {
        res.statusCode = code
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(payload))
      }
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (req.method === 'GET') {
          const cli = String(url.searchParams.get('cli') ?? '').trim()
          const summary = setupSummary()
          const agent = cli ? summary.agents.find((a) => a.cli === cli) : null
          if (cli && !agent) { reply({ ok: false, error: `unknown cli: ${cli}` }, 400); return }
          if (!cli) { reply({ ok: true, ...summary }); return }
          const doc = readSkillDoc(cli)
          if (url.searchParams.get('prompt') === '1') {
            const lines = []
            lines.push(`请作为 Linux PI TOWER（派塔台）的「CLI 对接助手」，按下面的内置技能手册帮我把 **${agent.label}（${cli}）** 席位接通。`)
            lines.push('')
            lines.push('【当前面板自检（只读探测结果）】')
            for (const a of summary.agents) {
              lines.push(`- ${a.label}（${a.cli}）：${a.exists ? `已就绪 ${a.path}` : '未安装'}（来源 ${a.source}；工作目录 ${a.cwd}）`)
            }
            lines.push('')
            lines.push(`【目标席位：${agent.label}】`)
            lines.push(`- 可执行文件：${agent.path || '（未找到）'}`)
            lines.push(`- 是否存在：${agent.exists ? '是' : '否'}`)
            lines.push(`- 工作目录：${agent.cwd}（来源 ${agent.cwdSource}）`)
            lines.push(`- 建议安装命令：${agent.install}${agent.node ? `（需要 Node ${agent.node}）` : ''}`)
            lines.push(`- 面板内置技能目录：${summary.skillRoot}`)
            lines.push('')
            lines.push('要求：① 只动派塔台自己的配置 / 安装 CLI 本体 / 按手册配该席位自己的模型入口，不改任何 CLI 的人格与记忆；② 安装命令先得到我确认再跑（我在这条消息里同意你按手册执行）；③ 装完用 --version 和一次真实问答验证，最后用三句话汇报结果；④ key / 令牌不要回显。')
            lines.push('')
            lines.push('===== 内置技能手册（START）=====')
            lines.push(doc)
            lines.push('===== 内置技能手册（END）=====')
            reply({ ok: true, cli, prompt: lines.join('\n'), skillRoot: summary.skillRoot })
            return
          }
          reply({ ok: true, cli, doc, skillRoot: summary.skillRoot })
          return
        }
        if (req.method !== 'POST') { reply({ ok: false, error: 'GET/POST only' }, 405); return }
        const body = await readBody(req, 256 * 1024)
        const action = String(body?.action ?? 'apply')
        if (action !== 'apply') { reply({ ok: false, error: `unknown action: ${action}` }, 400); return }
        const updates = {}
        for (const cli of Object.keys(body.paths ?? {})) {
          const agent = AGENTS.find((item) => item.cli === cli)
          if (!agent) { reply({ ok: false, error: `unknown agent: ${cli}` }, 400); return }
          const file = String(body.paths[cli] ?? '').trim()
          if (file && !fs.existsSync(file)) { reply({ ok: false, error: `${agent.label}：路径不存在，没有写入：${file}` }, 400); return }
          updates[agent.pathKey] = file
        }
        for (const cli of Object.keys(body.cwds ?? {})) {
          const agent = AGENTS.find((item) => item.cli === cli)
          if (!agent) { reply({ ok: false, error: `unknown agent: ${cli}` }, 400); return }
          const dir = String(body.cwds[cli] ?? '').trim()
          if (dir && !fs.existsSync(dir)) { reply({ ok: false, error: `${agent.label}：工作目录不存在，没有写入：${dir}` }, 400); return }
          updates[agent.cwdKey] = dir
        }
        if (!Object.keys(updates).length) { reply({ ok: false, error: '没有要写入的 paths / cwds' }, 400); return }
        const file = LOCAL_CONFIG_FILE()
        const next = { ...readLocalConfig(), ...updates }
        fs.mkdirSync(path.dirname(file), { recursive: true })
        const tmp = `${file}.tmp-${process.pid}`
        fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
        fs.renameSync(tmp, file)
        // 运行中立即生效：更新本进程 config 并重算自发现
        Object.assign(config, updates)
        config.localConfig = next
        config.rawConfig = { ...(config.rawConfig ?? {}), ...updates }
        // 先按新配置探测（此时 config[pathKey] 还是旧值），再让自动发现结果覆盖
        const fresh = probeAgents({ ...config, ...DEFAULTS }, { raw: config.rawConfig })
        config.discovery = fresh
        for (const agent of fresh.agents) {
          if (config.autoDiscover !== false && agent.source !== 'none') config[agent.pathKey] = agent.path
        }
        reply({ ok: true, applied: updates, file, ...setupSummary() })
      } catch (error) {
        reply({ ok: false, error: String(error?.message ?? error) }, 400)
      }
    },
  }), 'ai-panel: cli setup (skill set)')

  /**
   * GET /dsh-ai-panel/health[?probe=1] — is each agent actually usable here?
   * A released plugin must answer "why can't I use this one" without the user
   * reading a stack trace: path exists? workdir exists? its config file found?
   * With ?probe=1 it also runs `<cli> --version` for the agents that expose it.
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/health',
    handler: async (req, res) => {
      learnPort(req)
      const url = new URL(req.url ?? '/', 'http://localhost')
      const probe = url.searchParams.get('probe') === '1'
      // The discovery report already knows which file each agent will really run
      // and which directory it will really work in (configured value first, then
      // PATH / npm global / the usual install locations).
      const report = config.discovery ?? probeAgents(config)
      const agents = []
      for (const item of report.agents) {
        const file = item.path
        const exists = Boolean(file) && fs.existsSync(file)
        const cwdOk = item.cwdOk
        let version = null
        if (probe && exists) {
          // A `.cmd` shim cannot be spawned directly; ask what it runs.
          const target = resolveShim(file) ?? file
          const viaNode = /\.(js|mjs|cjs)$/i.test(target)
          version = await new Promise((resolve) => {
            try {
              const child = spawn(viaNode ? process.execPath : target, viaNode ? [target, '--version'] : ['--version'], {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'ignore'],
                env: viaNode ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env,
              })
              let out = ''
              const timer = setTimeout(() => { try { killTree(child) } catch { /* gone */ } resolve(null) }, 8000)
              child.stdout.on('data', (chunk) => { out += chunk.toString() })
              child.on('exit', () => { clearTimeout(timer); resolve(out.trim().split('\n')[0].slice(0, 60) || null) })
              child.on('error', () => { clearTimeout(timer); resolve(null) })
            } catch { resolve(null) }
          })
        }
        const hint = !exists
          ? `没装或路径不对（${file || '未配置'}）。安装：${item.install}${item.node ? `（需要 Node ${item.node}）` : ''}`
          : item.source === 'discovered'
            ? `已自动找到：${file}`
            : item.cwdSource === 'agent' || item.cwdSource === 'shared'
              ? ''
              : `工作目录用默认的 ${item.cwd}`
        agents.push({
          cli: item.cli,
          label: item.label,
          path: file,
          cwd: item.cwd,
          install: item.install,
          // Some CLIs only start under a matching Node (mcode's own engines
          // field): reported as-is, the panel never installs or changes Node.
          node: item.node ?? null,
          configured: item.configured,
          source: item.source,
          cwdSource: item.cwdSource,
          exists,
          cwdOk,
          version,
          state: !exists ? 'missing' : (cwdOk ? 'ok' : 'cwd-missing'),
          hint,
          // Bot view: works, has worked today, and how the last turn ended.
          bot: (() => {
            const stat = botStat(item.cli)
            const running = busyChildren(item.cli).length > 0
            return {
              turnsToday: stat.turns,
              lastAt: stat.lastAt,
              lastMs: stat.lastMs,
              lastError: stat.lastError,
              state: running ? 'working' : (exists ? (stat.lastError ? 'error' : 'idle') : 'offline'),
            }
          })(),
          // 它自带哪些记忆能力（面板不新建记忆，只如实报告）
          memory: memorySources(item.cli, config),
        })
      }
      // 本地壳：只报指定席位（config.healthAgents 白名单；不配则全部）
      const onlyAgents = Array.isArray(config.healthAgents) ? config.healthAgents : null
      const shownAgents = onlyAgents ? agents.filter((a) => onlyAgents.includes(a.cli)) : agents
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, probe, agents: shownAgents, setup: config.setup ?? null }))
    },
  }), 'ai-panel: health')

  /**
   * L2「bot 能主动」: scheduled turns an agent runs on its own, plus the inbox of
   * what it said while you were looking elsewhere.
   *   GET  /dsh-ai-panel/bots          -> {jobs, inbox}
   *   POST /dsh-ai-panel/bots          -> {cli, prompt, everyMinutes, enabled} upsert
   *   POST /dsh-ai-panel/bots/run      -> {id} run one now
   *   POST /dsh-ai-panel/bots/remove   -> {id}
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/bots',
    handler: async (req, res) => {
      learnPort(req)
      const reply = (payload) => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(payload))
      }
      loadBotJobs()
      startBotTicker(log)
      if (req.method === 'GET') {
        reply({
          ok: true,
          ticks: BOT_TICKS,
          tickerAlive: Boolean(BOT_TICKER),
          selfPort: SELF_PORT,
          jobs: [...BOT_JOBS.values()].map((job) => {
            const current = job.watchPath ? newestMtime(job.watchPath) : null
            return {
              ...job,
              currentMtime: current,
              // Why a watch job has not fired yet — shown in the panel, so the
              // user is never left guessing whether the bot is asleep or broken.
              armed: job.watchPath
                ? (current !== null && (!job.lastMtime || current > job.lastMtime))
                : Boolean(job.nextAt && job.nextAt <= Date.now()),
            }
          }),
          inbox: BOT_INBOX.slice(0, 20),
        })
        return
      }
      if (req.method !== 'POST') { reply({ ok: false, error: 'GET or POST' }); return }
      let body
      try { body = await readBody(req) } catch (error) { reply({ ok: false, error: error.message }); return }
      const action = String(body.action ?? 'upsert')
      if (action === 'remove') {
        const id = String(body.id ?? '')
        BOT_JOBS.delete(id)
        BOT_REMOVED.add(id)
        saveBotJobs()
        reply({ ok: true, jobs: [...BOT_JOBS.values()] })
        return
      }
      if (action === 'run') {
        const job = BOT_JOBS.get(String(body.id ?? ''))
        if (!job) { reply({ ok: false, error: 'job not found' }); return }
        void runBotJob(job).catch(() => {})
        reply({ ok: true, started: job.id })
        return
      }
      const cli = String(body.cli ?? '').trim()
      const prompt = String(body.prompt ?? '').trim()
      if (!cli || !prompt) { reply({ ok: false, error: 'cli 和 prompt 都要有' }); return }
      const everyMinutes = Math.max(5, Math.min(24 * 60, Number(body.everyMinutes) || 60))
      const watchPath = String(body.watchPath ?? '').trim()
      // Identity is (cli + what it reacts to), not a truncated string: an id cut
      // out of a path is unreadable and easy to miss when the client sends it back.
      const existing = [...BOT_JOBS.values()].find((job) => job.cli === cli
        && (job.watchPath ?? '') === watchPath
        && job.prompt === prompt)
      const id = existing?.id ?? randomUUID()
      BOT_JOBS.set(id, {
        id,
        cli,
        prompt,
        everyMinutes,
        watchPath: watchPath || null,
        lastMtime: existing?.lastMtime ?? (watchPath ? newestMtime(watchPath) : null),
        enabled: body.enabled !== false,
        nextAt: existing?.nextAt ?? Date.now() + everyMinutes * 60_000,
        lastRunAt: existing?.lastRunAt ?? null,
        lastResult: existing?.lastResult ?? null,
        lastMs: existing?.lastMs ?? null,
      })
      saveBotJobs()
      reply({ ok: true, jobs: [...BOT_JOBS.values()] })
    },
  }), 'ai-panel: bot jobs')

  /**
   * The scheduler must belong to the plugin's lifetime: a ticker that survives
   * an unload keeps firing with a stale job map and — worse — keeps rewriting
   * the jobs file, silently erasing jobs created by the fresh instance.
   * It starts here (not on the first request) so scheduled bots run even when
   * nobody has the panel open, which is the whole point of a bot.
   */
  ctx.effect(() => {
    loadBotJobs()
    startBotTicker(log)
    return () => {
      if (BOT_TICKER) {
        clearInterval(BOT_TICKER)
        BOT_TICKER = null
      }
    }
  }, 'ai-panel: bot scheduler')

  // GET /dsh-ai-panel/history?cli=claude&cwd=... -> the CLI's own stored sessions
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/history',
    handler: (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const cli = url.searchParams.get('cli') ?? 'claude'
      const cwd = resolveCwd(config, cli, url.searchParams.get('cwd'))
      let sessions = []
      let note = ''
      try {
        if (cli === 'claude') sessions = listClaudeSessions(cwd)
        else if (cli === 'mcode') note = 'mcode 的会话由它自己管理（面板不读它的数据目录），面板用自己记录的历史续聊'
        else note = 'codex 不在磁盘上保存可列出的历史，面板用自己记录的历史续聊'
      } catch (error) {
        note = `read history failed: ${error.message}`
      }
      res.statusCode = 200
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: true, cli, cwd, sessions, note }))
    },
  }), 'ai-panel: history route')

  // GET /dsh-ai-panel/icon?cli=claude -> that agent's own logo, so the header
  // shows the vendor mark instead of a colour dot.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/icon',
    handler: (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const raw = String(url.searchParams.get('cli') ?? '')
      const cli = raw === 'codex' || raw === 'pi' || raw === 'opencode' || raw === 'kimi' || raw === 'mcode' ? raw : 'claude'
      const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'icons', `${cli}.png`)
      let bytes
      try { bytes = fs.readFileSync(file) } catch {
        res.statusCode = 404
        res.end()
        return
      }
      res.statusCode = 200
      res.setHeader('content-type', 'image/png')
      res.setHeader('cache-control', 'public, max-age=86400')
      res.end(bytes)
    },
  }), 'ai-panel: agent icon route')

  // GET /dsh-ai-panel/models?cli=... -> the model that CLI is configured with
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/models',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const raw = url.searchParams.get('cli')
      const cli = raw === 'codex' || raw === 'pi' || raw === 'opencode' || raw === 'kimi' || raw === 'mcode' ? raw : 'claude'
      const cwd = resolveCwd(config, cli, url.searchParams.get('cwd'))
      res.statusCode = 200
      res.setHeader('content-type', 'application/json; charset=utf-8')
      try {
        // 面板刷新过之后会忘记「这一轮还在跑」。把它一并带出去，前端据此把
        // 发送键变回「停止」——否则没人看得见的孤儿进程就只能等它自己结束。
        // ★ 2026-12-31：现在一个席位可以有多条会话在跑 → 返回 runs（全部）；running 留作兼容（第一条）。
        const runs = busyChildren(cli).map((child) => ({
          threadKey: child.panelThreadKey || null,
          turnId: child.panelTurnId || null,
          seconds: Math.round((Date.now() - (child.panelStartedAt ?? Date.now())) / 1000),
        }))
        const running = runs.length
          ? { running: true, ...runs[0] }
          : { running: false, seconds: 0 }
        await refreshRouter(config)
        res.end(JSON.stringify({ ok: true, running, runs, ...cliModels(cli, { codexPath: config.codexPath, cwd, config }) }))
      } catch (error) {
        res.end(JSON.stringify({ ok: false, error: error.message }))
      }
    },
  }), 'ai-panel: models route')

  // POST /dsh-ai-panel/model {cli, model} -> 403（各 CLI 配置归它自己，派塔台不改写）
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/model',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      if (req.method !== 'POST') {
        res.statusCode = 405
        res.end(JSON.stringify({ ok: false, error: 'POST only' }))
        return
      }
      res.statusCode = 403
      res.end(JSON.stringify({
        ok: false,
        error: '各 CLI 的配置归它自己所有：派塔台不改写任何 CLI 的配置文件。本次换模型请用 /model <名字>（只对本次对话生效）；默认模型请改它自己的配置',
      }))
    },
  }), 'ai-panel: set model route')

  /**
   * GET /dsh-ai-panel/terminal-probe
   * Read-only capability probe for the host terminal service. Uses `ctx.get`
   * instead of `inject` on purpose: a missing service must not stop this plugin
   * from loading, and this route only reports what is actually there.
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/terminal-probe',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      const report = { ok: true }
      try {
        const terminals = typeof ctx.get === 'function' ? ctx.get('terminals') : undefined
        report.hasGet = typeof ctx.get === 'function'
        report.hasTerminals = Boolean(terminals)
        if (terminals) {
          report.keys = Object.keys(terminals).filter((key) => typeof terminals[key] === 'function')
          report.props = Object.keys(terminals).filter((key) => typeof terminals[key] !== 'function')
          const sample = {}
          for (const key of report.keys) {
            try { sample[key] = String(terminals[key]).slice(0, 160) } catch { /* getter */ }
          }
          report.sample = sample
        }
        const others = {}
        for (const name of ['subprocess', 'sandboxPolicy', 'workingDirectory', 'sandbox', 'terminalController', 'terminal', 'terminals', 'agents', 'sessions', 'session']) {
          try { others[name] = Boolean(typeof ctx.get === 'function' ? ctx.get(name) : undefined) } catch { others[name] = 'throw' }
        }
        report.related = others
        const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
        if (agents) {
          try {
            report.agentsProto = Object.getOwnPropertyNames(Object.getPrototypeOf(agents) || {}).filter((k) => k !== 'constructor')
            report.agentsKeys = Object.keys(agents)
            report.agentsList = typeof agents.list === 'function' ? await agents.list() : 'no list()'
          } catch (e) { report.agentsError = String((e && e.message) || e) }
        }
        const tc = typeof ctx.get === 'function' ? ctx.get('terminalController') : undefined
        if (tc) {
          report.controllerKeys = Object.keys(tc)
          report.controllerFns = Object.keys(tc).filter((k) => typeof tc[k] === 'function')
          const proto = Object.getPrototypeOf(tc)
          report.controllerProto = proto ? Object.getOwnPropertyNames(proto).filter((k) => k !== 'constructor') : []
          // Source of the few methods we intend to drive, plus the live list.
          report.sources = {}
          for (const m of ['create', 'openForAgent', 'attach', 'readScreen', 'close', 'spawn']) {
            try { report.sources[m] = typeof tc[m] === 'function' ? String(tc[m]).slice(0, 1400) : 'missing' } catch (e) { report.sources[m] = 'throw:' + e.message }
          }
          try { report.list = await tc.list() } catch (e) { report.listError = String(e.message || e) }
          try { report.shells = typeof tc.shells === 'function' ? await tc.shells() : 'missing' } catch (e) { report.shellsError = String(e.message || e) }
        }
      } catch (error) {
        report.ok = false
        report.error = String(error && error.message ? error.message : error)
      }
      res.end(JSON.stringify(report))
    },
  }), 'ai-panel: terminal probe')

  /**
   * GET /dsh-ai-panel/terminal-try?step=N
   * Throwaway probe: tries one `terminalController.create(...)` argument shape
   * per step and reports exactly what the host answers, so the real call can be
   * written from evidence instead of guesswork.
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/terminal-try',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      const url = new URL(req.url ?? '/', 'http://localhost')
      const step = Number(url.searchParams.get('step') ?? '1')
      const tc = typeof ctx.get === 'function' ? ctx.get('terminalController') : undefined
      if (!tc) { res.end(JSON.stringify({ ok: false, error: 'no terminalController' })); return }
      const cwd = config.codexCwd && fs.existsSync(config.codexCwd) ? config.codexCwd : os.homedir()
      const attempts = [
        ['empty', () => tc.create({})],
        ['cwd', () => tc.create({ cwd })],
        ['cwd+shell', () => tc.create({ cwd, shell: 'pwsh' })],
        ['cwd+shell+size', () => tc.create({ cwd, shell: 'pwsh', cols: 100, rows: 30 })],
        ['spawn-shape', () => tc.create({ cwd, shell: { path: 'powershell.exe', args: [], name: 'pwsh' }, cols: 100, rows: 30 })],
        ['userLaunch', () => tc.userLaunch({ cwd })],
      ]
      const pick = attempts[Math.min(Math.max(step, 1), attempts.length) - 1]
      const out = { ok: true, step, name: pick[0], attempts: attempts.map((a) => a[0]) }
      try {
        out.result = await pick[1]()
      } catch (error) {
        out.error = String((error && error.message) || error)
        out.errorName = error && error.name
      }
      res.end(JSON.stringify(out))
    },
  }), 'ai-panel: terminal try')

  /**
   * POST /dsh-ai-panel/steer  { cli, text }
   * Hands a message to the turn that is running right now. Only claude (stdin
   * stream-json) and pi (`--mode rpc`) can take one; the rest answer
   * `ok:false`, and the client falls back to "move to the head of the queue".
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/steer',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      if (req.method !== 'POST') {
        res.statusCode = 405
        res.end(JSON.stringify({ ok: false, error: 'POST only' }))
        return
      }
      let body
      try { body = await readBody(req, 256 * 1024) } catch (error) {
        res.statusCode = 400
        res.end(JSON.stringify({ ok: false, error: error.message }))
        return
      }
      const cli = body.cli
      const text = typeof body.text === 'string' ? body.text.trim().slice(0, 8_000) : ''
      if (!text) {
        res.statusCode = 400
        res.end(JSON.stringify({ ok: false, error: 'text is required' }))
        return
      }
      const wantedThread = typeof body.threadKey === 'string' ? body.threadKey.trim() : ''
      const child = steerableFor(cli, wantedThread || '')
      if (!child || !childRunning(child)) {
        res.end(JSON.stringify({ ok: false, reason: 'idle', error: '这一轮已经不在跑了' }))
        return
      }
      if (wantedThread && child.panelThreadKey && wantedThread !== child.panelThreadKey) {
        res.end(JSON.stringify({ ok: false, reason: 'thread-mismatch', error: '正在运行的是另一条会话，这条消息不能插进去' }))
        return
      }
      try {
        if (cli === 'claude') {
          child.stdin.write(`${JSON.stringify({
            type: 'user',
            message: { role: 'user', content: [{ type: 'text', text }] },
          })}\n`)
        } else if (cli === 'pi') {
          child.stdin.write(`${JSON.stringify({ type: 'steer', message: text })}\n`)
        } else {
          res.end(JSON.stringify({ ok: false, reason: 'unsupported', error: `${cli} 这一轮不能中途插话` }))
          return
        }
        res.end(JSON.stringify({ ok: true }))
      } catch (error) {
        res.end(JSON.stringify({ ok: false, reason: 'write-failed', error: String(error.message || error) }))
      }
    },
  }), 'ai-panel: steer route')

  /**
   * POST /dsh-ai-panel/stop  { cli } — 面板的「停止」按钮。
   * 断开连接不再等于停止（那是浏览器刷新/网络抖动），所以停止必须是一条明确的
   * 请求：只有它才真的杀进程。
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/stop',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      if (req.method !== 'POST') {
        res.statusCode = 405
        res.end(JSON.stringify({ ok: false, error: 'POST only' }))
        return
      }
      let body
      try { body = await readBody(req, 64 * 1024) } catch (error) {
        res.statusCode = 400
        res.end(JSON.stringify({ ok: false, error: error.message }))
        return
      }
      const cli = body.cli
      const wantedThread = typeof body.threadKey === 'string' ? body.threadKey.trim() : ''
      const map = BUSY_CLI.get(cli)
      // ★ 2026-12-31：按线程槽取（按会话点击「停止」只停这一条会话的回合）。
      let child = null
      if (map) {
        if (wantedThread) child = map.get(wantedThread) || null
        else child = [...map.values()].find((item) => childRunning(item)) || null
      }
      if (!child || !childRunning(child)) {
        res.end(JSON.stringify({ ok: true, running: false, runs: busyChildren(cli).map((item) => item.panelThreadKey || null) }))
        return
      }
      if (wantedThread && child.panelThreadKey && wantedThread !== child.panelThreadKey) {
        res.end(JSON.stringify({ ok: false, running: true, reason: 'thread-mismatch', error: '正在运行的是另一条会话，没有停止它' }))
        return
      }
      killTree(child)
      log(`chat ${cli}: 用户点了停止`)
      res.end(JSON.stringify({ ok: true, running: false }))
    },
  }), 'ai-panel: stop route')

  // GET /dsh-ai-panel/session?cli=claude&id=... | cli=codex&id=...|&pty=...
  //   -> that session's transcript（最近 limit 条面板消息）
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/session',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const cli = url.searchParams.get('cli') ?? 'claude'
      const id = String(url.searchParams.get('id') ?? '').trim()
      const ptyId = String(url.searchParams.get('pty') ?? '').trim()
      const cwd = resolveCwd(config, cli, url.searchParams.get('cwd'))
      res.setHeader('content-type', 'application/json; charset=utf-8')
      const fail = (code, error) => {
        res.statusCode = code
        res.end(JSON.stringify({ ok: false, error }))
      }
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 600, 1), 600)
      try {
        if (cli === 'claude') {
          if (!/^[A-Za-z0-9_-]+$/.test(id)) return fail(400, 'cli=claude and a session id are required')
          const file = path.join(os.homedir(), '.claude', 'projects', claudeProjectSlug(cwd), `${id}.jsonl`)
          if (!fs.existsSync(file)) return fail(404, `session ${id} not found`)
          // 转录可能有几百 MB：异步分块扫，只保留对话行（跳过 api-request-blob），不阻塞事件循环
          const messages = await claudeTranscriptMessages(file, limit)
          res.statusCode = 200
          // ★ 2027-01-01：会话原文几百 KB，手机走 4G 需要 gzip + ETag（sendJson 已支持）。
          sendJson(req, res, { ok: true, id, messages }, { cache: true })
          return
        }
        if (cli === 'codex') {
          const home = codexHome(config.codexPath)
          let sid = /^[A-Za-z0-9_-]+$/.test(id) ? id : ''
          if (!sid && ptyId) {
            // 终端页签里的 codex TUI：id 由服务端按 pty 启动时间找（TUI 新开的会话）
            const entry = PTY_SESSIONS.get(ptyId)
            if (!entry || entry.cli !== 'codex') return fail(404, '终端已经关闭，找不到它的 codex 会话')
            const claimed = new Set([...PTY_SESSIONS.values()].map((item) => item.codexSession).filter(Boolean))
            // 终端页签现在 resume 聊天会话（entry.session），优先用它；
            // 新开的 TUI 会话才按启动时间去 rollout 里找。
            sid = entry.session || entry.codexSession || findCodexTuiSession(home, entry.startedAt, entry.cwd, claimed)
            if (!sid) return fail(404, '终端里的 codex 还没有对话（在终端里发一条消息后再点同步）')
            entry.codexSession = sid
          }
          if (!sid) return fail(400, 'cli=codex needs id or pty')
          const file = findCodexRollout(home, sid)
          if (!file) return fail(404, `codex session ${sid} not found`)
          const raw = await readFileTail(file, 64 << 20)
          const messages = parseCodexTranscript(raw, limit)
          res.statusCode = 200
          sendJson(req, res, { ok: true, cli: 'codex', id: sid, messages }, { cache: true })
          return
        }
        return fail(400, 'unsupported cli for session transcript')
      } catch (error) {
        fail(500, error.message)
      }
    },
  }), 'ai-panel: session route')

  // ---------------------------------------------------------------- terminal
  // GET /dsh-ai-panel/static?file=xterm.js|css  — the vendored terminal renderer.
  // 同一个路由也发 OpenUI 桌面卡片要用的三件静态资源（2026-12-16 试点）：
  //   openui-bundle.min.js / openui-styles.css  —— 官方 @openuidev/browser-bundle@0.2.4 的 dist（原样未改）
  //   openui-frame.html —— 包住 Renderer 的小画框页（面板用 sandbox="allow-scripts" 的 iframe 引它）
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/static',
    handler: (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const rawName = String(url.searchParams.get('file') ?? '')
      // ★ 2026-12-31：Markdown 渲染要用的两个 vendored 库（离线随包分发）：
      //   katex/katex.min.js、katex/katex.css、katex/fonts/*.woff2、highlight.min.js
      const vendored = /^katex\/(katex\.min\.js|katex\.css|fonts\/KaTeX_[A-Za-z0-9_.-]+\.woff2)$/.test(rawName)
        || /^(highlight\.min\.js)$/.test(rawName)
      if (!vendored && !/^(xterm|addon-fit)\.(js|css)$/.test(rawName) && !/^openui-(bundle\.min\.js|styles\.css|frame\.html)$/.test(rawName)) { res.statusCode = 404; res.end('not found'); return }
      const staticDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'static')
      const file = vendored ? path.join(staticDir, ...rawName.split('/')) : path.join(staticDir, path.basename(rawName))
      const name = path.basename(file)
      try {
        const body = fs.readFileSync(file)
        res.setHeader('content-type', name.endsWith('.css') ? 'text/css; charset=utf-8'
          : name.endsWith('.html') ? 'text/html; charset=utf-8'
          : name.endsWith('.woff2') ? 'font/woff2' : 'text/javascript; charset=utf-8')
        // OpenUI 画框页会随版本调（量高逻辑），不缓存；两个 3MB 的资源照旧长缓存。
        res.setHeader('cache-control', name.endsWith('.html') ? 'no-store' : 'public, max-age=86400')
        res.end(body)
      } catch { res.statusCode = 404; res.end('not found') }
    },
  }), 'ai-panel: terminal assets')

  /**
   * GET /dsh-ai-panel/pty?cli=pi&cwd=…
   * Starts that CLI's own interactive TUI in a real PTY (ConPTY on Windows) and
   * streams its bytes as SSE base64 frames. Keyboard input comes back through
   * POST /dsh-ai-panel/pty-input. Nothing about the CLI is reimplemented here —
   * the panel only supplies the glass.
   */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/pty',
    handler: (req, res) => {
      if (!nodePty) {
        res.statusCode = 503
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ ok: false, error: 'node-pty 未安装（在插件目录执行 npm i node-pty）' }))
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const cli = url.searchParams.get('cli') ?? 'pi'
      const cwd = resolveCwd(config, cli, url.searchParams.get('cwd'))
      // ?session=<id> continues that conversation (the panel thread's own id),
      // so the terminal opens on the same history instead of a blank slate.
      const sessionArg = (url.searchParams.get('session') ?? '').trim()
      const specOpts = {
        model: (url.searchParams.get('model') ?? '').trim(),
        thinking: (url.searchParams.get('thinking') ?? '').trim(),
      }
      const spec = ptySpec(cli, config, sessionArg, specOpts)
      // The browser measured its own pane and sent the geometry: honour it, or
      // the TUI lays itself out for a screen the user cannot see.
      const cols = Math.min(400, Math.max(40, Number(url.searchParams.get('cols')) || 100))
      const rows = Math.min(200, Math.max(10, Number(url.searchParams.get('rows')) || 30))
      let fellBack = false
      let closedByClient = false
      if (!spec) {
        res.statusCode = 400
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ ok: false, error: `不支持的终端：${cli}` }))
        return
      }
      const id = randomUUID()
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write(': open\n\n')
      // 终端也会长时间没有新画面（等一个慢命令），同样会被 300 秒的空闲切断 ——
      // 补注释帧，连接就不会被闲置掐断。
      const ping = setInterval(() => {
        try { res.write(': ping\n\n') } catch { /* client gone */ }
      }, 15000)
      const stopPing = () => clearInterval(ping)
      res.on('close', stopPing)
      const frame = (payload) => {
        try { res.write(`data: ${JSON.stringify(payload)}\n\n`) } catch { /* client gone */ }
      }
      frame({ id, kind: 'started', cli })
      let child
      let spawnStartedAt = Date.now()
      try {
        child = nodePty.spawn(spec.file, spec.args, {
          name: 'xterm-256color', cols, rows, cwd, env: spec.env,
        })
      } catch (error) {
        frame({ id, kind: 'error', error: String((error && error.message) || error) })
        res.end()
        return
      }
      PTY_SESSIONS.set(id, { pty: child, res, cli, cwd, startedAt: spawnStartedAt, session: sessionArg })
      let bytesSeen = 0
      child.onData((data) => {
        bytesSeen += data.length
        frame({ id, kind: 'data', b64: Buffer.from(data, 'utf8').toString('base64') })
      })
      child.onExit(({ exitCode }) => {
        // A resume id the CLI has never heard of makes it print an error and
        // exit almost immediately — mcode even exits 0 after printing
        // "Session not found", so the exit code alone cannot be trusted.
        // Rather than leave the user staring at a dead pane, fall back once to
        // a fresh session and say so.
        const diedYoung = Date.now() - spawnStartedAt < 15000
        if (sessionArg && !fellBack && !closedByClient && diedYoung) {
          fellBack = true
          frame({ id, kind: 'info', text: `会话 ${sessionArg} 打不开，已改为新会话` })
          const fresh = ptySpec(cli, config, '', specOpts)
          try {
            child = nodePty.spawn(fresh.file, fresh.args, {
              name: 'xterm-256color', cols, rows, cwd, env: fresh.env,
            })
            bytesSeen = 0
            spawnStartedAt = Date.now()
            PTY_SESSIONS.set(id, { pty: child, res, cli, cwd, startedAt: spawnStartedAt, session: '' })
            child.onData((data) => {
              bytesSeen += data.length
              frame({ id, kind: 'data', b64: Buffer.from(data, 'utf8').toString('base64') })
            })
            child.onExit(({ exitCode: code }) => {
              frame({ id, kind: 'exit', code })
              PTY_SESSIONS.delete(id)
              try { res.end() } catch { /* already closed */ }
            })
            return
          } catch (error) {
            frame({ id, kind: 'error', error: String((error && error.message) || error) })
          }
        }
        frame({ id, kind: 'exit', code: exitCode })
        PTY_SESSIONS.delete(id)
        try { res.end() } catch { /* already closed */ }
      })
      res.on('close', () => {
        // ★ 2026-12-21：GET SSE 用 res 的 close 判断客户端走了（req 的 close 在
        //   POST 读完 body 后就会误触发）。服务端主动 res.end() 不算断开。
        if (res.writableEnded) return
        closedByClient = true
        const live = PTY_SESSIONS.get(id)
        if (live) { try { live.pty.kill() } catch { /* gone */ } PTY_SESSIONS.delete(id) }
      })
    },
  }), 'ai-panel: pty stream')

  /** POST /dsh-ai-panel/pty-input  { id, b64 } — keystrokes into that terminal. */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/pty-input',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      let body
      try { body = await readBody(req, 512 * 1024) } catch (error) {
        res.statusCode = 400; res.end(JSON.stringify({ ok: false, error: error.message })); return
      }
      const live = PTY_SESSIONS.get(body.id)
      if (!live) { res.end(JSON.stringify({ ok: false, error: 'terminal is gone' })); return }
      try {
        live.pty.write(Buffer.from(String(body.b64 ?? ''), 'base64').toString('utf8'))
        res.end(JSON.stringify({ ok: true }))
      } catch (error) {
        res.end(JSON.stringify({ ok: false, error: String(error.message || error) }))
      }
    },
  }), 'ai-panel: pty input')

  /** POST /dsh-ai-panel/pty-resize { id, cols, rows } — keep the TUI in shape. */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/pty-resize',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      let body
      try { body = await readBody(req, 64 * 1024) } catch (error) {
        res.statusCode = 400; res.end(JSON.stringify({ ok: false, error: error.message })); return
      }
      const live = PTY_SESSIONS.get(body.id)
      if (!live) { res.end(JSON.stringify({ ok: false, error: 'terminal is gone' })); return }
      try {
        live.pty.resize(Math.max(20, Number(body.cols) || 120), Math.max(6, Number(body.rows) || 32))
        res.end(JSON.stringify({ ok: true }))
      } catch (error) {
        res.end(JSON.stringify({ ok: false, error: String(error.message || error) }))
      }
    },
  }), 'ai-panel: pty resize')

  /** POST /dsh-ai-panel/pty-close { id } */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-ai-panel/pty-close',
    handler: async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      let body
      try { body = await readBody(req, 64 * 1024) } catch { body = {} }
      const live = PTY_SESSIONS.get(body.id)
      if (live) { try { live.pty.kill() } catch { /* gone */ } PTY_SESSIONS.delete(body.id) }
      res.end(JSON.stringify({ ok: true }))
    },
  }), 'ai-panel: pty close')

  // 交付产物（只读）：/dsh-ai-panel/file、/dsh-ai-panel/artifacts、/dsh-ai-panel/open。
  // 允许的根 = 各家的工作目录 + extraArtifactRoots；没配工作目录时的兜底若是整个用户主目录则不放行
  // （那会把范围放到最大），其余由 artifacts.js 自己按白名单与敏感名再筛一遍。
  const artifactRootsOf = (cfg) => {
    const home = path.resolve(os.homedir())
    const roots = new Set()
    for (const agent of AGENTS) {
      const root = resolveCwd(cfg, agent.cli)
      if (root && path.resolve(root) !== home) roots.add(path.resolve(root))
    }
    for (const extra of Array.isArray(cfg.extraArtifactRoots) ? cfg.extraArtifactRoots : []) {
      const abs = String(extra ?? '').trim()
      if (!abs || !path.isAbsolute(abs)) continue
      const resolved = path.resolve(abs)
      if (resolved !== home && fs.existsSync(resolved)) roots.add(resolved)
    }
    return [...roots]
  }
  registerArtifactRoutes(ctx, { getRoots: () => artifactRootsOf(config) })
  // 本轮产物卡片点开 403（不在产物允许根里）时，前端以前一律画成红字「文件已不在了（被移走或删除）」。
  // 这里发送前先按「产物接口真的读得到」过滤一遍：读不到的不发卡片（不放宽安全边界）；
  // 需要放行的目录写进配置的 extraArtifactRoots。文件真被删（404）的校验仍由前端的 showMissing 负责。
  const readableArtifacts = (made) => {
    const roots = artifactRootsOf(config)
    const out = []
    for (const item of Array.isArray(made) ? made : []) {
      try {
        resolveArtifact(item.path, roots)   // 与 /dsh-ai-panel/file 同一个闸门
        if (!classifyArtifact(item.path)) continue   // 扩展名不在白名单（如 .jsonl）→ file 路由回 415
        out.push(item)
      } catch { /* 读不到（越界/敏感/已删）：不发卡片，前端就不会出 403 红字 */ }
    }
    return out
  }

  log(`ready: ${config.claudePath} / ${config.codexPath}`)
}
