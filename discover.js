/**
 * 派塔台的「自发现」：新用户装完插件，各家 CLI 的路径不该是别人机器上的值。
 *
 * 面板原先把路径写死成开发机的安装位置，别人装完插件六格全红。现在：
 *   ① 配置里写的路径存在 ⇒ 原样使用（不改变任何已有行为）；
 *   ② 不存在 ⇒ 在 PATH / npm 全局目录 / 常见安装位置里找，找到就用；
 *   ③ 都没有 ⇒ 体检如实说「没装」并给安装命令。
 * 全程**只读探测**，不写任何一家的内部配置。
 *
 * @module ai-panel/discover
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * 六个席位（Linux PI TOWER 版）：可执行文件名、配置键、安装命令。
 * 不再接入 Hermes / OpenClaw —— 只保留现有席位。
 */
const LINUX = process.platform !== 'win32'
const NPM_G = LINUX ? 'npm i -g --prefix ~/.local' : 'npm i -g'
export const AGENTS = [
  { cli: 'claude', label: 'Claude Code', bin: 'claude', pathKey: 'claudePath', cwdKey: 'claudeCwd', install: `${NPM_G} @anthropic-ai/claude-code` },
  { cli: 'codex', label: 'Codex', bin: 'codex', pathKey: 'codexPath', cwdKey: 'codexCwd', install: `${NPM_G} @openai/codex` },
  { cli: 'pi', label: 'Pi', bin: 'pi', pathKey: 'piPath', cwdKey: 'piCwd', install: `${NPM_G} --ignore-scripts @earendil-works/pi-coding-agent` },
  { cli: 'opencode', label: 'OpenCode', bin: 'opencode', pathKey: 'opencodePath', cwdKey: 'opencodeCwd', install: `${NPM_G} --allow-scripts=opencode-ai opencode-ai@latest` },
  // Kimi Code CLI（MoonshotAI/kimi-code）：官方安装脚本装出来的是单个原生可执行文件（kimi），没有 npm 包内入口。
  {
    cli: 'kimi',
    label: 'Kimi Code',
    bin: 'kimi',
    pathKey: 'kimiPath',
    cwdKey: 'kimiCwd',
    install: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
  },
  // MiniMax Code CLI：入口是包里的 cli.js（bin = { mcode: "./cli.js" }）。
  // `node` 是它 package.json 的 engines.node：版本不对它起不来。
  {
    cli: 'mcode',
    label: 'MiniMax Code',
    bin: 'mcode',
    pathKey: 'mcodePath',
    cwdKey: 'mcodeCwd',
    npm: '@minimax-ai/code',
    node: '>=22.19 <23 || >=24 <27',
    install: `${NPM_G} @minimax-ai/code@latest --registry=https://registry.npmjs.org/ --ignore-scripts=false --include=optional --allow-scripts=@minimax-ai/code,better-sqlite3`,
  },
]

/** Windows 上能直接 spawn 的扩展名顺序：.exe 优先，shim 靠 resolveShim 转换；POSIX 下裸名优先。 */
const EXTS = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['', '.exe', '.cmd', '.bat']

function exists(file) {
  try { return Boolean(file) && fs.existsSync(file) } catch { return false }
}

/** npm 全局前缀（不跑 npm 命令，只看约定位置）。 */
export function npmPrefixes() {
  const out = []
  const add = (dir) => { if (dir && !out.includes(dir)) out.push(dir) }
  add(process.env.APPDATA && path.join(process.env.APPDATA, 'npm'))
  add(process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'npm'))
  add(process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'nodejs'))
  add(process.env.NPM_CONFIG_PREFIX)
  // Linux / 飞牛 NAS（fnOS）：npm 全局常见落点（用户前缀 /usr/local 前缀 / 用户目录）
  add(path.join(os.homedir(), '.local'))
  add(path.join(os.homedir(), '.npm-global'))
  add('/usr/local')
  return out.filter((dir) => exists(dir))
}

/**
 * 所有会搜的目录：PATH 优先，再是 npm 全局与常见安装位置。
 * @param extraDirs 面板配置里额外给的目录（装在自定义位置的用户用），可省略。
 */
export function searchDirs(extraDirs = []) {
  const dirs = []
  const add = (dir) => { if (dir && !dirs.includes(dir)) dirs.push(dir) }
  // ★ Linux / 飞牛（fnOS）：用户级安装位置优先于系统 PATH —— systemd 起的服务
  //   PATH 只有 /usr/local/bin:/usr/bin…，而且 /usr/local/bin 里可能是旧版 claude，
  //   用户自己装在 ~/.local/bin 的才是本机真正在用的那份。
  add(path.join(os.homedir(), '.local', 'bin'))
  add(path.join(os.homedir(), 'bin'))
  // PATH：Windows 用分号（path.delimiter），Linux/macOS 用冒号
  for (const raw of String(process.env.PATH ?? '').split(path.delimiter)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1')
    if (dir) add(dir)
  }
  add('/usr/local/bin')
  for (const prefix of npmPrefixes()) {
    add(prefix)
    add(path.join(prefix, 'bin'))
  }
  for (const dir of Array.isArray(extraDirs) ? extraDirs : []) add(String(dir))
  return dirs.filter((dir) => { try { return fs.statSync(dir).isDirectory() } catch { return false } })
}

/** 某个名字在所有搜索目录里的候选（保持 PATH 顺序，同目录 .exe 优先）。 */
export function findBinary(bin, dirs) {
  const hits = []
  for (const dir of dirs) {
    for (const ext of EXTS) {
      const file = path.join(dir, bin + ext)
      if (exists(file)) hits.push(file)
    }
  }
  return hits
}

/**
 * openclaw / opencode 这类「npm 包里带真入口」的位置。
 * @param extraPrefixes 额外给的 npm 前缀目录（`<前缀>/node_modules/...`），可省略。
 */
function packageEntries(cli, extraPrefixes = []) {
  const out = []
  const prefixes = [...npmPrefixes(), ...(Array.isArray(extraPrefixes) ? extraPrefixes.map(String) : [])]
  for (const prefix of prefixes) {
    if (cli === 'opencode') {
      // Linux 可执行文件没有 .exe 后缀（Windows 的 opencode.exe 见上）
      for (const name of (process.platform === 'win32' ? ['opencode.exe', 'opencode'] : ['opencode', 'opencode.exe'])) {
        out.push(path.join(prefix, 'node_modules', 'opencode-ai', 'bin', name))
      }
    }
  }
  return out.filter(exists)
}

/**
 * `.cmd` / `.bat` 不能被现代 Node 直接 spawn（EINVAL），但 npm 生成的 shim 里
 * 写着它真正跑的东西：把这个目标解析出来，就能用 node 直接跑入口。
 * @returns 目标文件路径（.js/.mjs/.cjs/.exe），解析不出来返回 null。
 */
export function resolveShim(file) {
  if (!/\.(cmd|bat)$/i.test(String(file ?? ''))) return null
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return null }
  const dir = path.dirname(file)
  const hits = [...text.matchAll(/"([^"\r\n]*?\.(?:js|mjs|cjs|exe))"/gi)].map((match) => match[1])
  const target = hits[hits.length - 1]
  if (!target) return null
  const resolved = path.normalize(target.replace(/%~?dp0%?/gi, dir))
  return exists(resolved) ? resolved : null
}

/** 面板实际会用的工作目录，以及它是从哪来的。 */
export function effectiveCwd(config, cli) {
  const agent = AGENTS.find((item) => item.cli === cli)
  const perCli = agent ? config[agent.cwdKey] : ''
  if (perCli && exists(perCli)) return { cwd: perCli, source: 'agent' }
  if (config.cwd && exists(config.cwd)) return { cwd: config.cwd, source: 'shared' }
  for (const [dir, source] of [[process.cwd(), 'process'], [os.homedir(), 'home']]) {
    if (exists(dir)) return { cwd: dir, source }
  }
  return { cwd: process.cwd(), source: 'process' }
}

/**
 * 探测各家：配置值是否可用、能不能自动找到、实际会跑哪个文件。
 * @param config 面板当前配置（未改写）
 * @param options.raw 用户自己写在配置里的值（没写就是空），用来区分「用户配的」与「默认值」
 * @returns {{ dirs: string[], agents: Array<object> }}
 */
export function probe(config, options = {}) {
  const raw = options.raw ?? {}
  const extra = Array.isArray(config?.extraSearchDirs) ? config.extraSearchDirs : []
  const dirs = searchDirs(extra)
  const agents = AGENTS.map((agent) => {
    const configured = String(raw[agent.pathKey] ?? '')
    const fallback = String(config[agent.pathKey] ?? '')
    const candidates = [
      ...(agent.cli === 'opencode' ? packageEntries(agent.cli, extra) : []),
      ...findBinary(agent.bin, dirs),
    ]
    // 用户自己写的 > 内置默认（这台机器上就是原来那套，行为不变）> 自动发现。
    let file = ''
    let source = 'none'
    if (exists(configured)) { file = configured; source = 'config' }
    else if (exists(fallback)) { file = fallback; source = 'default' }
    else {
      const found = candidates.find((candidate) => exists(candidate)) ?? ''
      if (found) { file = found; source = 'discovered' }
      else file = configured || fallback
    }
    const shim = file ? resolveShim(file) : null
    const { cwd, source: cwdSource } = effectiveCwd(config, agent.cli)
    return {
      ...agent,
      configured,
      configuredOk: exists(configured),
      candidates,
      path: file,
      source,
      shim,
      exists: Boolean(file) && exists(file),
      cwd,
      cwdSource,
      cwdOk: exists(cwd),
    }
  })
  return { dirs, agents }
}
