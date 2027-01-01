/**
 * 派塔台访问鉴权（Linux 独立版）。
 *
 * 背景：独立服务监听 0.0.0.0，局域网里任何能连上这台 NAS 的人都能打开派塔台，
 * 指挥六个 CLI agent 在你机器上执行命令。这里加两层「访问保护」：
 *
 *   ① 设备授权（2027-01-01 统帅：第一次访问必须先授权，授权后凭口令进入；没授权的
 *      设备即使知道口令也进不来）：
 *        - 每台设备（浏览器）在 localStorage 里生成一对随机密钥（deviceId + deviceSecret），
 *          首次访问时提交「申请授权」，服务端记一条 pending（带 8 位申请码）；
 *        - 授权只能在内网完成（isLanCall：本机 127.0.0.1 或局域网私有 IP）：内网打开 /devices 点批准、
 *          侧栏「设备授权」面板批准，或内网跑 `standalone/device-admin.mjs approve <申请码>`。
 *          公网（经反代、X-Forwarded-For 是公网 IP）的请求一律不能批准；
 *        - ★ 2027-01-02 统帅：**内网首次登录自动授权** —— 第一次安装后 NAS 上往往没有浏览器，
 *          只能从局域网（或本机）打开；在 /login 输对访问口令，这台设备就直接进白名单，
 *          不用先申请码再批准。外网依旧必须先由内网批准；
 *        - 批准后设备进白名单（data/ai-panel-devices.json，0600），登录必须同时带
 *          口令 + 设备密钥，缺一不可；白名单里没有的设备，口令对了也返回 403 未授权；
 *        - 会话 cookie 的签名掺入该设备的密钥哈希：吊销设备 → 它手里的 cookie 立刻失效。
 *   ② 访问口令（v1.7.0）：本机（127.0.0.1 / localhost）免登录；其它设备输口令，
 *      成功后发 HttpOnly 签名 cookie（2027-01-01 统帅：授权了就一直有效，除非服务端吊销——
 *      所以 exp=0 永不过期，cookie Max-Age 10 年并在每次使用时自动续期）；
 *      口令存在 data/ai-panel-auth.json（0600），
 *      首次启动自动生成；PI_TOWER_AUTH=off 可关掉鉴权（排障用）；PI_TOWER_PASSWORD 指定固定口令。
 *
 * 公开路径（无需登录）：/login、/devices（仅本机）、静态壳（/standalone/*、/client.js、
 * /favicon.ico）、/dsh-ai-panel/version、/dsh-ai-panel/auth/*，以及反代给模型枢纽的路径
 * （/v1/*、/healthz、/admin/*、/apihub-admin*、/icons/*）—— 那些路径自己有令牌/账号
 * 校验，不能在这里拦，否则 CLI 与模型枢纽管理页会断。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const COOKIE_NAME = 'pi_tower_sess'
// 设备授权后会话长期有效（2027-01-01 统帅：授权了就一直有效，除非服务端吊销）：
// cookie 里 exp=0 表示永不过期；Max-Age 给 10 年（Chrome 会把 cookie 截到 400 天，
// 所以 allow() 里每次使用还会自动续期，见 maybeRefreshCookie）。
const COOKIE_MAX_AGE_SEC = 10 * 365 * 24 * 3600
const REFRESH_EVERY_MS = 12 * 3600 * 1000
const MAX_BODY = 8 * 1024
const MAX_FAILS = 5
const FAIL_WINDOW_MS = 10 * 60 * 1000
// 设备申请：待批准申请 15 分钟过期；最多 20 条待批准；同一 IP 10 分钟最多申请 10 次。
const PENDING_TTL_MS = 15 * 60 * 1000
const MAX_PENDING = 20
const REQUEST_WINDOW_MS = 10 * 60 * 1000
const MAX_REQUESTS_PER_IP = 10
// 去掉 0/O/1/I 等易混字符，方便口令手工输入
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function randomChars(len) {
  const bytes = crypto.randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length]
  return out
}

/** 首次启动生成的随机口令：XXXX-XXXX-XXXX（约 60 bit 熵，口手两便）。 */
export function generatePassword() {
  return `${randomChars(4)}-${randomChars(4)}-${randomChars(4)}`
}

function readJsonFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeJsonFileAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
  try { fs.chmodSync(temp, 0o600) } catch { /* Windows */ }
  fs.renameSync(temp, file)
  try { fs.chmodSync(file, 0o600) } catch { /* Windows */ }
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) { req.destroy(); resolve(null); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch { resolve(null) }
    })
    req.on('error', () => resolve(null))
  })
}

function parseCookies(header) {
  const out = {}
  for (const part of String(header || '').split(';')) {
    const at = part.indexOf('=')
    if (at < 0) continue
    const key = part.slice(0, at).trim()
    if (!key) continue
    out[key] = decodeURIComponent(part.slice(at + 1).trim())
  }
  return out
}

/** 等长常量时间比较（先各自 sha256，避免长度泄露）。 */
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest()
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest()
  return crypto.timingSafeEqual(ha, hb)
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex')
}

function remoteAddr(req) {
  return String(req.socket?.remoteAddress || '')
}

/** 请求头里有没有反代留下的痕迹（openresty / nginx / caddy 都会带）。 */
function hasProxyHeaders(req) {
  const h = req.headers || {}
  return Boolean(h['x-forwarded-for'] || h['x-real-ip'] || h['forwarded'] || h['x-forwarded-host'] || h['x-forwarded-proto'])
}

/**
 * 是不是「本机内部调用」：连接来自回环，Host 也是回环（防 DNS rebinding），且没有代理头。
 * 2027-01-01：加代理头判断 —— 公网请求经 openresty 反代进来时 remoteAddress 也是 127.0.0.1，
 * 只要反代带了 X-Forwarded-For / X-Real-IP 就绝不算本机（否则公网访客会被当成免登录）。
 */
export function isLoopbackCall(req) {
  const addr = remoteAddr(req)
  const loopAddr = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
  if (!loopAddr) return false
  const host = String(req.headers?.host || '').toLowerCase()
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return false
  if (hasProxyHeaders(req)) return false
  return true
}

/**
 * 客户端真实 IP：优先取反代头里的第一个地址，其次 X-Real-IP，最后是 socket 地址。
 */
function clientIpOf(req) {
  const xff = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim()
  const raw = xff || String(req.headers?.['x-real-ip'] || '').trim() || remoteAddr(req)
  return raw.replace(/^::ffff:/, '').replace(/^\[|\]$/g, '')
}

/** 私有网段 / 回环：内网地址。 */
function isPrivateIp(ip) {
  if (!ip) return false
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true
  const m = String(ip).match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (m) {
    const a = Number(m[1])
    const b = Number(m[2])
    if (a === 10 || a === 127) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 169 && b === 254) return true
    return false
  }
  if (/^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip)) return true
  return false
}

/**
 * 是不是「内网来的请求」（2027-01-01 统帅：批准授权必须能连上内网派塔台才允许）：
 *   - 本机回环调用（无代理头）算；
 *   - 客户端 IP 是私有网段（10./192.168./172.16-31./127./IPv6 ULA）算 —— 手机连家里 Wi-Fi、
 *     电脑在内网打开都算内网；
 *   - 公网 IP（经 openresty 反代进来的外网访客）不算。
 */
export function isLanCall(req) {
  if (isLoopbackCall(req)) return true
  return isPrivateIp(clientIpOf(req))
}

/** 不需要登录就能访问的路径。 */
export function isPublicPath(pathname) {
  const p = String(pathname || '/')
  if (p === '/login' || p === '/sw.js' || p === '/favicon.ico') return true
  if (p === '/client.js') return true
  if (p.startsWith('/standalone/')) return true
  if (p === '/dsh-ai-panel/version') return true
  if (p.startsWith('/dsh-ai-panel/auth/')) return true
  // 反代给模型枢纽：它们各自校验令牌 / 账号，不能在这里拦
  if (p.startsWith('/v1/') || p === '/healthz') return true
  if (p.startsWith('/admin/') || p === '/apihub-admin' || p.startsWith('/apihub-admin/')) return true
  if (p.startsWith('/icons/')) return true
  return false
}

/** 从 UA 里猜一个设备名（客户端没给名字时用）。国产手机按品牌/系统起名，方便在「设备授权」里认。 */
function guessDeviceName(ua) {
  const s = String(ua || '')
  if (/iPhone/.test(s)) return 'iPhone'
  if (/iPad/.test(s)) return 'iPad'
  if (/HarmonyOS|OpenHarmony|HMSCore/i.test(s)) return /HUAWEI|HONOR/i.test(s) ? '华为手机' : '鸿蒙设备'
  if (/HUAWEI/i.test(s)) return '华为手机'
  if (/HONOR/i.test(s)) return '荣耀手机'
  if (/Xiaomi|Redmi|MIUI|HyperOS/i.test(s)) return '小米手机'
  if (/OPPO|OnePlus|realme/i.test(s)) return 'OPPO 手机'
  if (/vivo|iQOO/i.test(s)) return 'vivo 手机'
  if (/Android/.test(s)) return 'Android'
  if (/Macintosh/.test(s)) return 'Mac'
  if (/Windows/.test(s)) return 'Windows'
  if (/Linux/.test(s)) return 'Linux'
  return '设备'
}

function deviceCodeKey(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
}

/**
 * @param {object} options
 * @param {string} options.dataDir 数据目录（ai-panel-auth.json / ai-panel-devices.json 所在）
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {(message: string) => void} [options.log]
 */
export function createAuth({ dataDir, env = process.env, log = () => {} } = {}) {
  const file = path.join(dataDir, 'ai-panel-auth.json')
  const devicesFile = path.join(dataDir, 'ai-panel-devices.json')
  const enabled = String(env.PI_TOWER_AUTH ?? '').toLowerCase() !== 'off'
  const envPassword = String(env.PI_TOWER_PASSWORD ?? '').trim()

  let state = readJsonFile(file)
  let fresh = false

  if (!state || typeof state.password !== 'string' || !state.password || typeof state.secret !== 'string' || !state.secret) {
    state = {
      password: envPassword || generatePassword(),
      secret: crypto.randomBytes(32).toString('hex'),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    fresh = true
    try {
      writeJsonFileAtomic(file, state)
    } catch (error) {
      log(`[auth] 写入口令文件失败（${file}）：${error?.message || error}`)
    }
  } else if (envPassword && envPassword !== state.password) {
    // 环境变量给了固定口令：以它为准（方便容器化 / 忘口令时从 systemd 里指定）
    state = { ...state, password: envPassword, secret: crypto.randomBytes(32).toString('hex'), updatedAt: Date.now() }
    try { writeJsonFileAtomic(file, state) } catch { /* 内存里已生效 */ }
  }

  if (enabled && fresh) {
    log(`[auth] 已生成访问口令（保存在 ${file}）：${state.password}`)
  }

  /* ------------------------------------------------------------ 设备白名单 */

  let deviceState = readJsonFile(devicesFile)
  let devices = Array.isArray(deviceState?.devices) ? deviceState.devices.filter((d) => d && typeof d.id === 'string') : []
  let pending = Array.isArray(deviceState?.pending) ? deviceState.pending.filter((d) => d && typeof d.id === 'string') : []

  const saveDevices = () => {
    try {
      writeJsonFileAtomic(devicesFile, { devices, pending, updatedAt: Date.now() })
    } catch (error) {
      log(`[auth] 写设备文件失败（${devicesFile}）：${error?.message || error}`)
    }
  }

  const dropExpiredPending = () => {
    const now = Date.now()
    const before = pending.length
    pending = pending.filter((d) => d.expiresAt > now)
    return before !== pending.length
  }

  const findDevice = (id) => devices.find((d) => d.id === id) || null
  const findPending = (id) => pending.find((d) => d.id === id) || null
  const findPendingByCode = (code) => {
    const key = deviceCodeKey(code)
    if (!key) return null
    return pending.find((d) => deviceCodeKey(d.code) === key) || null
  }

  const validDeviceInput = (body) => {
    const deviceId = String(body?.deviceId ?? '').trim()
    const deviceSecret = String(body?.deviceSecret ?? '').trim()
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(deviceId)) return null
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(deviceSecret)) return null
    return { deviceId, deviceSecret, keyHash: sha256Hex(deviceSecret) }
  }

  /** 设备申请限速（按 IP，10 分钟最多 10 次）。 */
  const requestLog = new Map()
  const requestAllowed = (req) => {
    const key = remoteAddr(req) || 'unknown'
    const now = Date.now()
    const item = requestLog.get(key)
    if (!item || now - item.first > REQUEST_WINDOW_MS) {
      requestLog.set(key, { count: 1, first: now })
      return true
    }
    item.count += 1
    return item.count <= MAX_REQUESTS_PER_IP
  }

  /** 登录失败限速：按来源 IP，10 分钟内错 5 次锁到窗口结束。 */
  const fails = new Map()
  const failKey = (req) => remoteAddr(req) || 'unknown'
  const lockedFor = (req) => {
    const item = fails.get(failKey(req))
    if (!item) return 0
    if (item.until && item.until > Date.now()) return item.until - Date.now()
    return 0
  }
  const noteFail = (req) => {
    const key = failKey(req)
    const now = Date.now()
    const item = fails.get(key)
    if (!item || now - item.first > FAIL_WINDOW_MS) {
      fails.set(key, { count: 1, first: now, until: 0 })
      return
    }
    item.count += 1
    if (item.count >= MAX_FAILS) item.until = now + FAIL_WINDOW_MS
  }
  const clearFails = (req) => fails.delete(failKey(req))

  /* ------------------------------------------------------------- 会话 cookie */

  // 会话签名：v2.<exp>.<deviceId>.<sig>，sig = HMAC(secret, "v2.<exp>.<deviceId>.<设备密钥哈希>")
  // —— 掺入设备密钥哈希后，设备被吊销 / 换了设备，旧 cookie 立刻验不过。
  // exp = 0 表示永不过期（2027-01-01 统帅：授权了就一直有效，除非服务端吊销）。
  const sign = (exp, deviceId, keyHash) => {
    const body = `v2.${exp}.${deviceId}`
    const sig = crypto.createHmac('sha256', state.secret).update(`${body}.${keyHash}`).digest('base64url')
    return `${body}.${sig}`
  }

  const verifyCookie = (value) => {
    const parts = String(value || '').split('.')
    if (parts.length !== 4 || parts[0] !== 'v2') return null
    const exp = Number(parts[1])
    const deviceId = parts[2]
    if (!Number.isFinite(exp) || exp < 0 || !deviceId) return null
    if (exp !== 0 && exp < Date.now()) return null
    const device = findDevice(deviceId)
    if (!device || typeof device.keyHash !== 'string' || !device.keyHash) return null
    const want = Buffer.from(crypto.createHmac('sha256', state.secret).update(`v2.${exp}.${deviceId}.${device.keyHash}`).digest('base64url'))
    const got = Buffer.from(parts[3])
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null
    return device
  }

  const currentDevice = (req) => verifyCookie(parseCookies(req.headers?.cookie)[COOKIE_NAME])

  const isAuthed = (req) => Boolean(currentDevice(req))

  // 长期会话续期：cookie 是永不过期的，但浏览器可能截短 Max-Age（Chrome 上限 400 天），
  // 所以每个设备 12 小时内第一次通过鉴权时重发一次 cookie（把 Max-Age 续满）。
  const lastRefresh = new Map()
  const maybeRefreshCookie = (req, res, device) => {
    const now = Date.now()
    const last = lastRefresh.get(device.id) || 0
    if (now - last < REFRESH_EVERY_MS) return
    lastRefresh.set(device.id, now)
    try {
      const cookie = sign(0, device.id, device.keyHash)
      res.setHeader('set-cookie', cookieHeader(req, cookie, COOKIE_MAX_AGE_SEC))
    } catch { /* 响应已发出就算了 */ }
  }

  const isSecureRequest = (req) => Boolean(req.socket?.encrypted)
    || String(req.headers?.['x-forwarded-proto'] || '').toLowerCase() === 'https'

  const cookieHeader = (req, value, maxAgeSec) => {
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(value)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAgeSec}`,
    ]
    if (isSecureRequest(req)) parts.push('Secure')
    return parts.join('; ')
  }

  /** 内联 <script> 标签：ANY 型压缩工具没碰它，但 HTML 里出现字面量 </script> 已经成
      常见「断页」坑 —— 这里顺手转义，永远安全。 */
  const escapeJsonForScript = (value) => JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')

  const sendJson = (res, code, payload, extraHeaders = {}) => {
    const body = JSON.stringify(payload)
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
      ...extraHeaders,
    })
    res.end(body)
  }

  const sendHtml = (res, code, html, extraHeaders = {}) => {
    const body = String(html ?? '')
    res.writeHead(code, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
      ...extraHeaders,
    })
    res.end(body)
  }

  /* ------------------------------------------------------------------ 页面 */

  const PAGE_STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:#141415;color:#ededed;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Noto Sans CJK SC","Source Han Sans SC",system-ui,sans-serif;-webkit-font-smoothing:antialiased;display:flex;align-items:center;justify-content:center;padding:24px 16px}
.card{width:min(380px,100%);background:#19191b;border:1px solid rgba(237,237,237,.1);border-radius:14px;padding:28px 24px 24px;box-shadow:0 16px 48px rgba(0,0,0,.45)}
.card.wide{width:min(720px,100%)}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.brand img{width:30px;height:30px;border-radius:8px}
.brand h1{font-size:15px;font-weight:600;margin:0;letter-spacing:0}
.sub{font-size:12px;color:#8e8e93;line-height:1.7;margin:0 0 18px}
label{display:block;font-size:12px;color:#a1a1a6;margin-bottom:6px}
input{width:100%;height:42px;padding:0 12px;border-radius:9px;border:1px solid rgba(237,237,237,.14);background:#1f1f22;color:#ededed;font:inherit;font-size:15px;letter-spacing:.08em;outline:none}
input:focus{border-color:#e0a83c;box-shadow:0 0 0 3px rgba(224,168,60,.18)}
button{width:100%;height:42px;margin-top:14px;border:0;border-radius:9px;background:#e0a83c;color:#141415;font:inherit;font-size:14px;font-weight:600;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
button.ghost{background:#26262a;color:#ededed;border:1px solid rgba(237,237,237,.14)}
button.small{width:auto;height:32px;margin-top:0;padding:0 12px;font-size:12px;border-radius:8px}
.msg{margin:0 0 12px;padding:8px 10px;border-radius:8px;background:rgba(229,72,77,.1);border:1px solid rgba(229,72,77,.35);color:#f0a3a6;font-size:12px;line-height:1.6}
.hint{margin:14px 0 0;font-size:11.5px;color:#8e8e93;line-height:1.7}
.hint code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#a1a1a6;word-break:break-all}
.code{margin:10px 0 6px;padding:14px 12px;border-radius:10px;background:#1f1f22;border:1px dashed rgba(224,168,60,.5);color:#e0a83c;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:22px;letter-spacing:.16em;text-align:center;user-select:all}
.row{display:flex;gap:8px;align-items:flex-start;justify-content:space-between;padding:10px 12px;border-radius:10px;background:#1f1f22;border:1px solid rgba(237,237,237,.08);margin:8px 0}
.row .meta{min-width:0;flex:1}
.row .name{font-size:13px;font-weight:600;color:#ededed;word-break:break-all}
.row .sub2{font-size:11px;color:#8e8e93;line-height:1.6;word-break:break-all}
.row .acts{display:flex;gap:6px;flex-shrink:0}
.sec{font-size:12px;color:#a1a1a6;margin:18px 0 4px;font-weight:600}
.empty{font-size:12px;color:#8e8e93;padding:8px 0}
.srv{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:9px;background:#1f1f22;border:1px solid rgba(237,237,237,.08);margin:0 0 14px;font-size:12px;min-width:0}
.srv-k{color:#8e8e93;flex:0 0 auto}
.srv-v{color:#a1a1a6;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.srv-a{color:#e0a83c;font-size:11.5px;text-decoration:none;flex:0 0 auto}
.steps{display:flex;gap:6px;margin:0 0 16px}
.steps span{flex:1;height:3px;border-radius:2px;background:rgba(237,237,237,.14)}
.steps span.on{background:#e0a83c}
.steps span.done{background:rgba(224,168,60,.5)}
.wait{display:flex;align-items:center;gap:8px;justify-content:center;font-size:12px;color:#8e8e93;margin:10px 0 4px;line-height:1.6}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#e0a83c;animation:ptp 1.2s infinite;flex:0 0 7px}
@keyframes ptp{0%,100%{opacity:.25}50%{opacity:1}}
.ok{display:flex;align-items:center;gap:10px;border-radius:10px;background:rgba(63,191,127,.08);border:1px solid rgba(63,191,127,.4);padding:10px 12px;font-size:12.5px;color:#9fe3bf;margin:0 0 12px}
.ok-i{width:20px;height:20px;border-radius:50%;background:#3fbf7f;color:#0d2a1b;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;flex:0 0 20px}
`

  /**
   * /login 登录页（2027-01-01 统帅设计）：一屏三步 ——
   *   ① 显示当前服务器地址（外网域名 / 内网 IP 都显示出来，可点「换地址」回壳的服务器页）
   *   ② 申请授权 → 显示授权码（等内网批准）
   *   ③ 已批准 → 输入 Token 登录
   * 单页、内联样式与脚本，不依赖任何外部资源（断网 / 内网也能开）。
   */
  const loginPage = (next, notice = '') => {
    const safeNext = /^\/(?!\/)/.test(String(next || '')) ? String(next) : '/'
    const err = notice ? `<div class="msg">${escapeHtml(notice)}</div>` : ''
    return `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#141415">
<title>登录 · Linux PI TOWER</title>
<link rel="manifest" href="/standalone/manifest.webmanifest">
<link rel="apple-touch-icon" href="/standalone/icon-192.png">
<style>${PAGE_STYLE}</style>
</head>
<body>
<div class="card" id="card">
  <div class="brand"><img src="/standalone/icon-192.png" alt=""><h1>Linux PI TOWER</h1></div>
  <div class="srv" id="srv"><span class="srv-k">服务器</span><span class="srv-v" id="srvv"></span><a class="srv-a" id="srvchg" href="#" hidden>换地址</a></div>
  <div class="steps" id="steps"><span class="on"></span><span></span><span></span></div>
  <div id="msg">${err}</div>
  <div id="step"></div>
</div>
<script>
(function(){
  var NEXT = ${escapeJsonForScript(safeNext)};
  var MSG = document.getElementById('msg');
  var STEP = document.getElementById('step');
  var STEPS = document.getElementById('steps');
  var SRV = document.getElementById('srvv');
  var CHG = document.getElementById('srvchg');
  try { SRV.textContent = location.host; } catch (e) { SRV.textContent = ''; }
  // 壳 App（原生）里能「换地址」；浏览器里地址栏就是地址，不显示换地址
  try { if (window.PI_TOWER_NATIVE && typeof window.PI_TOWER_NATIVE.pickServer === 'function') { CHG.hidden = false; CHG.onclick = function (e) { e.preventDefault(); window.PI_TOWER_NATIVE.pickServer(); }; } } catch (e) { /* ignore */ }
  var POLL_MS = 3000;
  var pollTimer = null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function b64url(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  }
  function guessName() {
    var ua = navigator.userAgent || '';
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    if (/HarmonyOS|OpenHarmony|HMSCore/i.test(ua)) return /HUAWEI|HONOR/i.test(ua) ? '华为手机' : '鸿蒙设备';
    if (/HUAWEI/i.test(ua)) return '华为手机';
    if (/HONOR/i.test(ua)) return '荣耀手机';
    if (/Xiaomi|Redmi|MIUI|HyperOS/i.test(ua)) return '小米手机';
    if (/OPPO|OnePlus|realme/i.test(ua)) return 'OPPO 手机';
    if (/vivo|iQOO/i.test(ua)) return 'vivo 手机';
    if (/Android/.test(ua)) return 'Android';
    if (/Macintosh/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows';
    if (/Linux/.test(ua)) return 'Linux';
    return '设备';
  }
  function getDevice() {
    try {
      var d = JSON.parse(localStorage.getItem('pt_device') || 'null');
      if (d && d.id && d.secret) return d;
    } catch (e) { /* ignore */ }
    var b = new Uint8Array(48);
    crypto.getRandomValues(b);
    var d = { id: b64url(b.subarray(0, 16)), secret: b64url(b.subarray(16)), name: guessName() };
    try { localStorage.setItem('pt_device', JSON.stringify(d)); } catch (e) { /* ignore */ }
    return d;
  }
  function post(action, body) {
    return fetch('/dsh-ai-panel/auth/' + action, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; }); });
  }
  var dev = getDevice();
  var state = { step: 'loading', code: '', name: dev.name || '', expiresAt: 0, busy: false, lan: false };
  function showMsg(text) { MSG.innerHTML = text ? '<div class="msg">' + esc(text) + '</div>' : ''; }
  function setSteps(n) {
    var kids = STEPS.children;
    for (var i = 0; i < kids.length; i++) { kids[i].className = i < n - 1 ? 'done' : (i === n - 1 ? 'on' : ''); }
  }
  function clearPoll() { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }

  function render() {
    clearPoll();
    if (state.step === 'loading') { setSteps(1); STEP.innerHTML = '<p class="sub">正在检查这台设备的授权状态…</p>'; return; }
    if (state.step === 'request') {
      setSteps(2);
      if (state.lan) {
        // 内网（本机 / 局域网）：第一次安装后 NAS 上往往没有浏览器，只能在局域网打开。
        // 直接输对访问口令就把这台设备自动授权（2027-01-02 统帅），不必先申请码再批准。
        STEP.innerHTML = '<h2>登录这台设备</h2>' +
          '<p class="sub">这台设备还没授权。你现在在<strong>内网</strong>（本机或局域网）—— 输入访问 Token 即可自动授权这台设备。</p>' +
          '<label for="pw">访问 Token</label>' +
          '<input id="pw" name="password" type="password" required autofocus placeholder="例如 A7K2-9M4Q-XR3P">' +
          '<button id="go" type="submit">进入派塔台</button>' +
          '<button id="req" type="button" class="ghost" style="margin-top:8px">申请授权（由内网的人批准）</button>' +
          '<p class="hint">Token 在服务器首次启动时生成，保存在 <code>data/ai-panel-auth.json</code>；也可用环境变量 <code>PI_TOWER_PASSWORD</code> 固定。连续输错 5 次锁 10 分钟。</p>';
        bindSubmit();
        document.getElementById('req').onclick = function () {
          var btn = this; btn.disabled = true; btn.textContent = '正在提交…';
          post('device/request', { deviceId: dev.id, deviceSecret: dev.secret, name: dev.name })
            .then(function (d) {
              if (d && d.ok && d.approved) { state.step = 'login'; render(); return; }
              if (d && d.ok && d.code) { state.step = 'pending'; state.code = d.code; render(); return; }
              btn.disabled = false; btn.textContent = '申请授权（由内网的人批准）';
              showMsg((d && d.error) || '申请失败');
            })
            .catch(function (err) {
              btn.disabled = false; btn.textContent = '申请授权（由内网的人批准）';
              showMsg('连不上服务：' + (err && err.message ? err.message : err));
            });
        };
        return;
      }
      STEP.innerHTML = '<h2>授权这台设备</h2>' +
        '<p class="sub">这台设备还没被授权。点下面「申请授权」拿到授权码，把授权码发给内网的人（或在内网打开 <code>/devices</code>）批准。</p>' +
        '<button id="req" type="button">申请授权</button>' +
        '<p class="hint">批准必须在能连上派塔台内网的设备上完成（本机 127.0.0.1 或局域网）；外网不能批准。</p>';
      document.getElementById('req').onclick = function () {
        var btn = this; btn.disabled = true; btn.textContent = '正在提交…';
        post('device/request', { deviceId: dev.id, deviceSecret: dev.secret, name: dev.name })
          .then(function (d) {
            if (d && d.ok && d.approved) { state.step = 'login'; render(); return; }
            if (d && d.ok && d.code) { state.step = 'pending'; state.code = d.code; render(); return; }
            btn.disabled = false; btn.textContent = '申请授权';
            showMsg((d && d.error) || '申请失败');
          })
          .catch(function (err) {
            btn.disabled = false; btn.textContent = '申请授权';
            showMsg('连不上服务：' + (err && err.message ? err.message : err));
          });
      };
      return;
    }
    if (state.step === 'pending') {
      setSteps(2);
      STEP.innerHTML = '<h2>授权这台设备</h2>' +
        '<p class="sub">已申请授权。把授权码发给内网的人（或在内网打开 <code>/devices</code> 点批准）：</p>' +
        '<div class="code" id="codebox">' + esc(state.code) + '</div>' +
        '<div class="wait"><i class="dot"></i>等待批准中… 批准后下面自动出现 Token 输入框</div>' +
        '<label for="pw">访问 Token</label>' +
        '<input id="pw" name="password" type="password" disabled placeholder="批准后再输入">' +
        '<button id="go" type="submit" disabled>等待批准…</button>';
      var box = document.getElementById('codebox');
      if (box) box.onclick = function () { try { navigator.clipboard.writeText(state.code); } catch (e) { /* ignore */ } };
      clearPoll();
      pollTimer = setTimeout(poll, POLL_MS);
      return;
    }
    // login
    setSteps(3);
    STEP.innerHTML = '<h2>输入访问 Token</h2>' +
      '<p class="sub">这台设备已授权（' + esc(dev.name) + '）。输入访问 Token 即可进入派塔台。</p>' +
      '<div class="ok"><span class="ok-i">✓</span>设备已授权 · 授权后长期免登录（服务端吊销才失效）</div>' +
      '<label for="pw">访问 Token</label>' +
      '<input id="pw" name="password" type="password" required autofocus placeholder="例如 A7K2-9M4Q-XR3P">' +
      '<button id="go" type="submit">进入派塔台</button>' +
      '<p class="hint">Token 在服务器首次启动时生成，保存在 <code>data/ai-panel-auth.json</code>；也可用环境变量 <code>PI_TOWER_PASSWORD</code> 固定。连续输错 5 次锁 10 分钟。</p>';
      bindSubmit();
      return;
  }

  function bindSubmit() {
    var btn = document.getElementById('go');
    var pw = document.getElementById('pw');
    if (!btn || !pw) return;
    btn.onclick = function (e) {
      e.preventDefault();
      var v = (pw.value || '').trim();
      if (!v) { showMsg('请输入访问 Token'); return; }
      btn.disabled = true; btn.textContent = '正在核对…';
      post('login', { password: v, deviceId: dev.id, deviceSecret: dev.secret, name: dev.name })
        .then(function (d) {
          if (d && d.ok) { location.replace(NEXT); return; }
          btn.disabled = false; btn.textContent = '进入派塔台';
          showMsg((d && d.error) || 'Token 不对');
          if (d && d.needDeviceApproval) { state.step = 'request'; render(); }
          else { try { pw.select(); } catch (err) { /* ignore */ } }
        })
        .catch(function (err) {
          btn.disabled = false; btn.textContent = '进入派塔台';
          showMsg('连不上服务：' + (err && err.message ? err.message : err));
        });
    };
  }

  function poll() {
    post('device/status', { deviceId: dev.id, deviceSecret: dev.secret })
      .then(function (d) {
        if (d && typeof d.lan === 'boolean') state.lan = d.lan;
        if (d && d.approved) { state.step = 'login'; render(); return; }
        if (d && d.pending) { state.code = d.code || state.code; state.step = 'pending'; render(); return; }
        state.step = 'request'; render();
      })
      .catch(function () { pollTimer = setTimeout(poll, POLL_MS); });
  }

  // 回车提交（input 在 form 外，单独绑定）
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var pw = document.getElementById('pw');
    if (pw && document.activeElement === pw) {
      var go = document.getElementById('go');
      if (go && !go.disabled) go.click();
    }
  });

  post('device/status', { deviceId: dev.id, deviceSecret: dev.secret })
    .then(function (d) {
      if (d && typeof d.lan === 'boolean') state.lan = d.lan;
      if (d && d.approved) { state.step = 'login'; render(); return; }
      if (d && d.pending) { state.code = d.code || ''; state.step = 'pending'; render(); return; }
      state.step = 'request'; render();
    })
    .catch(function () { state.step = 'request'; render(); });
})();
</script>
</body>
</html>`
  }

  /**
   * /devices 设备授权管理页（仅本机可访问）：批准 / 拒绝待授权申请，吊销已授权设备。
   */
  const devicesPage = () => `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#141415">
<title>设备授权 · Linux PI TOWER</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<div class="card wide">
  <div class="brand"><img src="/standalone/icon-192.png" alt=""><h1>Linux PI TOWER · 设备授权（仅本机）</h1></div>
  <p class="sub">新设备第一次访问需要先在这里批准（或在本机跑 <code>node standalone/device-admin.mjs approve 申请码</code>）。批准后该设备凭访问口令登录；没授权的设备即使知道口令也进不来。</p>
  <div id="msg"></div>
  <div class="sec">待批准的申请</div>
  <div id="pending"></div>
  <div class="sec">已授权设备</div>
  <div id="devices"></div>
  <p class="hint">每 3 秒自动刷新。手机主屏图标（PWA）与 Safari 里的页面在 iOS 上是两套独立存储，需要各自授权一次。</p>
</div>
<script>
(function(){
  var MSG = document.getElementById('msg');
  var PENDING = document.getElementById('pending');
  var DEVICES = document.getElementById('devices');
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function fmt(ms) { if (!ms) return '—'; try { return new Date(ms).toLocaleString(); } catch (e) { return String(ms); } }
  function showMsg(text) { MSG.innerHTML = text ? '<div class="msg">' + esc(text) + '</div>' : ''; }
  function act(action, body) {
    return fetch('/dsh-ai-panel/auth/devices/' + action, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {})
    }).then(function (r) { return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; }); });
  }
  function row(item, kind) {
    var el = document.createElement('div');
    el.className = 'row';
    var meta = document.createElement('div');
    meta.className = 'meta';
    var name = document.createElement('div');
    name.className = 'name';
    name.textContent = (item.name || '设备') + (kind === 'pending' ? '（申请码 ' + (item.code || '') + '）' : '');
    var sub = document.createElement('div');
    sub.className = 'sub2';
    sub.textContent = (kind === 'pending' ? '申请 ' + fmt(item.createdAt) : '授权 ' + fmt(item.approvedAt) + ' · 最后使用 ' + fmt(item.lastSeenAt)) + ' · IP ' + (item.ip || '—') + (item.ua ? ' · ' + item.ua : '');
    meta.appendChild(name); meta.appendChild(sub);
    var acts = document.createElement('div');
    acts.className = 'acts';
    function btn(label, cls, fn) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'small' + (cls ? ' ' + cls : ''); b.textContent = label;
      b.onclick = function () { b.disabled = true; fn().then(function (d) { if (d && !d.ok) showMsg(d.error || '操作失败'); else showMsg(''); load(); }).catch(function (e) { showMsg(String(e && e.message || e)); b.disabled = false; }); };
      return b;
    }
    if (kind === 'pending') {
      acts.appendChild(btn('批准', '', function () { return act('approve', { code: item.code }); }));
      acts.appendChild(btn('拒绝', 'ghost', function () { return act('reject', { code: item.code }); }));
    } else {
      acts.appendChild(btn('吊销', 'ghost', function () { return act('revoke', { id: item.id }); }));
    }
    el.appendChild(meta); el.appendChild(acts);
    return el;
  }
  function load() {
    fetch('/dsh-ai-panel/auth/devices').then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.ok) { showMsg((d && d.error) || '读取失败'); return; }
      PENDING.innerHTML = '';
      DEVICES.innerHTML = '';
      if (!d.pending || !d.pending.length) { var e1 = document.createElement('div'); e1.className = 'empty'; e1.textContent = '没有待批准的申请'; PENDING.appendChild(e1); }
      else d.pending.forEach(function (item) { PENDING.appendChild(row(item, 'pending')); });
      if (!d.devices || !d.devices.length) { var e2 = document.createElement('div'); e2.className = 'empty'; e2.textContent = '还没有授权任何设备'; DEVICES.appendChild(e2); }
      else d.devices.forEach(function (item) { DEVICES.appendChild(row(item, 'device')); });
    }).catch(function () { /* 稍后再试 */ });
  }
  load();
  setInterval(load, 3000);
})();
</script>
</body>
</html>`

  /**
   * 拦一道：放行返回 true；拦下（已写完响应）返回 false。
   * 调用方：if (!auth.allow(req, url)) return
   */
  const allow = (req, res, url) => {
    if (!enabled) return true
    if (isLoopbackCall(req)) return true
    const authedDevice = currentDevice(req)
    if (authedDevice) {
      maybeRefreshCookie(req, res, authedDevice)
      return true
    }
    const pathname = url.pathname || '/'
    if (isPublicPath(pathname)) return true
    // 未登录时扯页面资源（如 favicon 外的 PNG/JSON）也放行，但 API 一律要登录
    if (req.method === 'GET' && (pathname.startsWith('/standalone/') || pathname === '/client.js')) return true
    const accept = String(req.headers?.accept || '')
    if (pathname === '/' || (accept.includes('text/html') && !pathname.startsWith('/dsh-ai-panel/'))) {
      // 页面请求 → 去登录页；其余（API / XHR）→ 401 JSON
      res.statusCode = 302
      res.setHeader('location', `/login?next=${encodeURIComponent(pathname + (url.search || ''))}`)
      res.setHeader('cache-control', 'no-store')
      res.end('login required')
      return false
    }
    sendJson(res, 401, { ok: false, needLogin: true, error: '需要登录：请先在 /login 输入访问口令' })
    return false
  }

  /**
   * 处理 /login、/devices 与 /dsh-ai-panel/auth/* 路由。已处理返回 true。
   *   GET  /login                          → 登录页（设备申请 + 口令）
   *   GET  /devices                        → 设备授权管理页（仅本机）
   *   GET  /dsh-ai-panel/auth/status       → {ok, enabled, authed, loopback, deviceRequired}
   *   POST /dsh-ai-panel/auth/device/request {deviceId, deviceSecret, name} → 申请授权（拿申请码）
   *   POST /dsh-ai-panel/auth/device/status  {deviceId, deviceSecret} → {approved, pending, code}
   *   POST /dsh-ai-panel/auth/login        {password, deviceId, deviceSecret} → 发会话 cookie
   *   POST /dsh-ai-panel/auth/logout       → 清 cookie
   *   POST /dsh-ai-panel/auth/password     {current, next} → 改口令（需登录或本机）
   *   GET  /dsh-ai-panel/auth/devices      → 设备/待批准列表（仅本机）
   *   POST /dsh-ai-panel/auth/devices/approve {code|id} → 批准（仅本机）
   *   POST /dsh-ai-panel/auth/devices/reject  {code|id} → 拒绝（仅本机）
   *   POST /dsh-ai-panel/auth/devices/revoke  {id}      → 吊销（仅本机）
   */
  const handle = (req, res, url) => {
    const pathname = url.pathname || '/'
    if (pathname === '/login') {
      // 本机或已登录：直接进
      if (!enabled || isLoopbackCall(req) || isAuthed(req)) {
        res.writeHead(302, { location: '/', 'cache-control': 'no-store' })
        res.end()
        return true
      }
      const next = url.searchParams.get('next') || '/'
      sendHtml(res, 200, loginPage(next))
      return true
    }
    if (pathname === '/devices') {
      // 外网不报 403，只给一句话：此页只能内网/本机授权
      if (!isLanCall(req)) {
        sendHtml(res, 200, `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#141415">
<title>设备授权 · Linux PI TOWER</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<div class="card">
  <div class="brand"><img src="/standalone/icon-192.png" alt=""><h1>Linux PI TOWER · 设备授权</h1></div>
  <p class="sub" style="margin-bottom:0">设备授权只能在内网（或本机）操作，外网访问此页不能授权。</p>
</div>
</body>
</html>`)
        return true
      }
      sendHtml(res, 200, devicesPage())
      return true
    }
    if (!pathname.startsWith('/dsh-ai-panel/auth/')) return false
    const action = pathname.slice('/dsh-ai-panel/auth/'.length)

    if (action === 'status') {
      sendJson(res, 200, {
        ok: true,
        enabled,
        authed: enabled ? (isAuthed(req) || isLoopbackCall(req)) : true,
        loopback: isLoopbackCall(req),
        lan: isLanCall(req),
        deviceRequired: true,
        passwordFile: 'data/ai-panel-auth.json',
        devicesFile: 'data/ai-panel-devices.json',
      })
      return true
    }

    /* ------------------------------ 设备申请（公开，未授权设备可用） */
    if (action === 'device/request') {
      if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'POST only' }); return true }
      void (async () => {
        const body = await readBody(req)
        if (!body || typeof body !== 'object') { sendJson(res, 400, { ok: false, error: '请求体不合法' }); return }
        const input = validDeviceInput(body)
        if (!input) { sendJson(res, 400, { ok: false, error: '设备参数不合法' }); return }
        dropExpiredPending()
        const ua = String(req.headers?.['user-agent'] || '').slice(0, 200)
        const ip = remoteAddr(req).replace(/^::ffff:/, '')
        const name = String(body.name || '').trim().slice(0, 40) || guessDeviceName(ua)
        const existing = findDevice(input.deviceId)
        if (existing) {
          if (existing.keyHash !== input.keyHash) { sendJson(res, 409, { ok: false, error: '设备 id 冲突' }); return }
          existing.lastSeenAt = Date.now()
          saveDevices()
          sendJson(res, 200, { ok: true, approved: true })
          return
        }
        const already = findPending(input.deviceId)
        if (already) {
          if (already.keyHash !== input.keyHash) { sendJson(res, 409, { ok: false, error: '设备 id 冲突' }); return }
          already.name = name
          already.ua = ua
          already.ip = ip
          already.expiresAt = Date.now() + PENDING_TTL_MS
          saveDevices()
          sendJson(res, 200, { ok: true, pending: true, code: already.code, expiresInSec: Math.round(PENDING_TTL_MS / 1000) })
          return
        }
        if (!requestAllowed(req)) { sendJson(res, 429, { ok: false, error: '申请太频繁，请稍后再试' }); return }
        if (pending.length >= MAX_PENDING) { sendJson(res, 429, { ok: false, error: '待批准的申请太多，请先在 /devices 处理' }); return }
        const item = {
          id: input.deviceId,
          keyHash: input.keyHash,
          code: `${randomChars(4)}-${randomChars(4)}`,
          name,
          ua,
          ip,
          createdAt: Date.now(),
          expiresAt: Date.now() + PENDING_TTL_MS,
        }
        pending.push(item)
        saveDevices()
        log(`[auth] 新设备申请授权：${name} (${ip}) 申请码 ${item.code} —— 本机打开 /devices 或 node standalone/device-admin.mjs approve ${item.code}`)
        sendJson(res, 200, { ok: true, pending: true, code: item.code, expiresInSec: Math.round(PENDING_TTL_MS / 1000) })
      })()
      return true
    }

    if (action === 'device/status') {
      if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'POST only' }); return true }
      void (async () => {
        const body = await readBody(req)
        const input = validDeviceInput(body || {})
        if (!input) { sendJson(res, 400, { ok: false, error: '设备参数不合法' }); return }
        dropExpiredPending()
        const lan = isLanCall(req)
        const device = findDevice(input.deviceId)
        if (device && device.keyHash === input.keyHash) {
          sendJson(res, 200, { ok: true, approved: true, name: device.name || '', lan })
          return
        }
        const item = findPending(input.deviceId)
        if (item && item.keyHash === input.keyHash) {
          sendJson(res, 200, {
            ok: true, approved: false, pending: true, code: item.code, name: item.name || '', lan,
            expiresInSec: Math.max(0, Math.round((item.expiresAt - Date.now()) / 1000)),
          })
          return
        }
        sendJson(res, 200, { ok: true, approved: false, pending: false, lan })
      })()
      return true
    }

    /* ------------------------------ 设备管理（仅内网：本机 127.0.0.1 或局域网） */
    if (action === 'devices' || action.startsWith('devices/')) {
      const lan = isLanCall(req)
      const authed = isAuthed(req)
      if (!lan) {
        // 外网不报 403：列表返回空名单 + lan:false，改/删操作回一句不能授权
        if (action === 'devices') {
          sendJson(res, 200, { ok: true, lan: false, authed, devices: [], pending: [], message: '设备授权只能在内网（或本机）操作，外网访问此页不能授权。' })
        } else {
          sendJson(res, 200, { ok: false, error: '设备授权只能在内网（或本机）操作，外网访问此页不能授权。' })
        }
        return true
      }
      if (action === 'devices') {
        dropExpiredPending()
        sendJson(res, 200, {
          ok: true,
          lan,
          authed,
          devices: devices.map((d) => ({
            id: d.id, name: d.name || '', ua: d.ua || '', ip: d.ip || '',
            createdAt: d.createdAt || 0, approvedAt: d.approvedAt || 0, lastSeenAt: d.lastSeenAt || 0, lastIp: d.lastIp || '',
          })),
          pending: pending.map((d) => ({
            id: d.id, code: d.code, name: d.name || '', ua: d.ua || '', ip: d.ip || '',
            createdAt: d.createdAt || 0, expiresAt: d.expiresAt || 0,
          })),
        })
        return true
      }
      if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'POST only' }); return true }
      const sub = action.slice('devices/'.length)
      void (async () => {
        const body = await readBody(req)
        if (!body || typeof body !== 'object') { sendJson(res, 400, { ok: false, error: '请求体不合法' }); return }
        dropExpiredPending()
        if (sub === 'approve') {
          const code = String(body.code ?? '').trim()
          const id = String(body.id ?? '').trim()
          let item = null
          if (code) item = findPendingByCode(code)
          else if (id) item = findPending(id) || findPendingByCode(id)
          if (!item) { sendJson(res, 404, { ok: false, error: '找不到这条申请（可能已过期或已处理）' }); return }
          pending = pending.filter((d) => d.id !== item.id)
          devices = devices.filter((d) => d.id !== item.id)
          const device = {
            id: item.id,
            keyHash: item.keyHash,
            name: item.name || '设备',
            ua: item.ua || '',
            ip: item.ip || '',
            createdAt: item.createdAt || Date.now(),
            approvedAt: Date.now(),
            lastSeenAt: Date.now(),
            lastIp: item.ip || '',
          }
          devices.push(device)
          saveDevices()
          log(`[auth] 已批准设备：${device.name}（${device.ip || '—'}）`)
          sendJson(res, 200, { ok: true, device: { id: device.id, name: device.name, approvedAt: device.approvedAt } })
          return
        }
        if (sub === 'reject') {
          const code = String(body.code ?? '').trim()
          const id = String(body.id ?? '').trim()
          let item = null
          if (code) item = findPendingByCode(code)
          else if (id) item = findPending(id) || findPendingByCode(id)
          if (!item) { sendJson(res, 404, { ok: false, error: '找不到这条申请' }); return }
          pending = pending.filter((d) => d.id !== item.id)
          saveDevices()
          sendJson(res, 200, { ok: true })
          return
        }
        if (sub === 'revoke') {
          const id = String(body.id ?? '').trim()
          const device = findDevice(id)
          if (!device) { sendJson(res, 404, { ok: false, error: '找不到这个设备' }); return }
          devices = devices.filter((d) => d.id !== id)
          saveDevices()
          log(`[auth] 已吊销设备：${device.name || id}`)
          sendJson(res, 200, { ok: true })
          return
        }
        sendJson(res, 404, { ok: false, error: 'unknown devices action' })
      })()
      return true
    }

    /* ------------------------------ 登录 / 登出 / 改口令 */
    if (action === 'login') {
      if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'POST only' }); return true }
      void (async () => {
        const body = await readBody(req)
        if (!body || typeof body !== 'object') { sendJson(res, 400, { ok: false, error: '请求体不合法' }); return }
        const wait = lockedFor(req)
        if (wait > 0) {
          sendJson(res, 429, { ok: false, error: `连续输错次数过多，请 ${Math.ceil(wait / 60000)} 分钟后再试` })
          return
        }
        const given = String(body.password ?? '').trim()
        const input = validDeviceInput(body)
        const lan = isLanCall(req)
        // 先验设备：没授权的设备，口令对了也进不来 —— 但「内网」例外（2027-01-02 统帅：
        // 第一次安装后 NAS 上没有浏览器，只能局域网/本机访问；内网输对访问口令就把这台
        // 设备自动加入白名单，之后它就能凭口令登录）。外网依旧必须先由内网批准。
        const device = input ? findDevice(input.deviceId) : null
        const deviceOk = Boolean(device && input && device.keyHash === input.keyHash)
        if (!deviceOk && !lan) {
          if (enabled) noteFail(req)
          sendJson(res, 403, {
            ok: false, needDeviceApproval: true,
            error: '这台设备还没有授权：请先在内网批准（内网打开 /devices，或让内网的人批准），授权后再输入口令',
          })
          return
        }
        if (!enabled || given === '' || !safeEqual(given, state.password)) {
          if (enabled) noteFail(req)
          sendJson(res, 401, { ok: false, error: enabled ? '口令不对' : '未启用鉴权' })
          return
        }
        clearFails(req)
        let active = device
        if (!deviceOk) {
          // 内网首次登录：口令已验过 → 自动授权这台设备
          if (!input) { sendJson(res, 400, { ok: false, error: '设备参数不合法' }); return }
          if (device && device.keyHash !== input.keyHash) { sendJson(res, 409, { ok: false, error: '设备 id 冲突' }); return }
          const ua = String(req.headers?.['user-agent'] || '').slice(0, 200)
          const ip = remoteAddr(req).replace(/^::ffff:/, '')
          const name = String(body.name || '').trim().slice(0, 40) || guessDeviceName(ua)
          const item = {
            id: input.deviceId,
            keyHash: input.keyHash,
            name,
            ua,
            ip,
            createdAt: Date.now(),
            approvedAt: Date.now(),
            lastSeenAt: Date.now(),
            lastIp: ip,
          }
          devices = devices.filter((d) => d.id !== item.id)
          devices.push(item)
          pending = pending.filter((d) => d.id !== item.id)
          active = item
          log(`[auth] 内网首次登录，自动授权设备：${name}（${ip || '—'}）`)
        } else {
          active.lastSeenAt = Date.now()
          active.lastIp = remoteAddr(req).replace(/^::ffff:/, '')
        }
        saveDevices()
        const cookie = sign(0, active.id, active.keyHash)
        sendJson(res, 200, { ok: true, autoApproved: !deviceOk }, { 'set-cookie': cookieHeader(req, cookie, COOKIE_MAX_AGE_SEC) })
      })()
      return true
    }

    if (action === 'logout') {
      sendJson(res, 200, { ok: true }, { 'set-cookie': cookieHeader(req, '', 0) })
      return true
    }

    if (action === 'password') {
      if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'POST only' }); return true }
      if (enabled && !(isAuthed(req) || isLoopbackCall(req))) {
        sendJson(res, 401, { ok: false, error: '需要先登录' })
        return true
      }
      void (async () => {
        const body = await readBody(req)
        if (!body || typeof body !== 'object') { sendJson(res, 400, { ok: false, error: '请求体不合法' }); return }
        const current = String(body.current ?? '')
        const next = String(body.next ?? '').trim()
        if (!next || next.length < 4 || next.length > 64 || /\s/.test(next)) {
          sendJson(res, 400, { ok: false, error: '新口令需 4~64 位、不能含空格' })
          return
        }
        // 非本机改口令必须核对当前口令；本机也核对（给了的话）
        if (!isLoopbackCall(req) || current) {
          if (!safeEqual(current, state.password)) {
            sendJson(res, 403, { ok: false, error: '当前口令不对' })
            return
          }
        }
        state = {
          ...state,
          password: next,
          secret: crypto.randomBytes(32).toString('hex'),   // 换口令 → 旧会话全部失效（设备授权保留）
          updatedAt: Date.now(),
        }
        try {
          writeJsonFileAtomic(file, state)
        } catch (error) {
          sendJson(res, 500, { ok: false, error: `写不了口令文件：${error?.message || error}` })
          return
        }
        // 给当前请求换上新会话 cookie，避免改完自己立刻被踢出去（带当前设备信息）
        const cur = currentDevice(req)
        const headers = {}
        if (cur) {
          const cookie = sign(0, cur.id, cur.keyHash)
          headers['set-cookie'] = cookieHeader(req, cookie, COOKIE_MAX_AGE_SEC)
        }
        sendJson(res, 200, { ok: true }, headers)
      })()
      return true
    }

    sendJson(res, 404, { ok: false, error: 'unknown auth action' })
    return true
  }

  return { enabled, file, devicesFile, allow, handle, isAuthed, isLoopbackCall }
}
