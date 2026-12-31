/**
 * 派塔台访问鉴权（Linux 独立版）。
 *
 * 背景：独立服务监听 0.0.0.0，局域网里任何能连上这台 NAS 的人都能打开派塔台，
 * 指挥六个 CLI agent 在你机器上执行命令。这里加一层「访问口令」：
 *   - 本机（127.0.0.1 / localhost）免登录 —— 本机浏览器、定时任务自调用、审批桥、
 *     重启脚本都不受影响；
 *   - 局域网 / 远程：先到 /login 输口令，成功后发 30 天有效的 HttpOnly 签名 cookie；
 *   - 口令只保存在 <dataDir>/ai-panel-auth.json（0600，data/ 不进 git），首次启动自动生成；
 *   - 环境变量 PI_TOWER_AUTH=off 可完全关掉鉴权（排障用）；PI_TOWER_PASSWORD 可指定固定口令。
 *
 * 公开路径（无需登录）：/login、静态壳（/standalone/*、/client.js、/favicon.ico）、
 * /dsh-ai-panel/version、/dsh-ai-panel/auth/*，以及反代给模型枢纽的路径
 * （/v1/*、/healthz、/admin/*、/apihub-admin*、/icons/*）—— 那些路径自己有令牌/账号
 * 校验，不能在这里拦，否则 CLI 与模型枢纽管理页会断。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const COOKIE_NAME = 'pi_tower_sess'
const SESSION_MS = 30 * 24 * 3600 * 1000
const MAX_BODY = 8 * 1024
const MAX_FAILS = 5
const FAIL_WINDOW_MS = 10 * 60 * 1000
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

function remoteAddr(req) {
  return String(req.socket?.remoteAddress || '')
}

/** 是不是「本机内部调用」：连接来自回环，且 Host 也是回环 —— 防 DNS rebinding（域名指向 127.0.0.1 蹭免登录）。 */
export function isLoopbackCall(req) {
  const addr = remoteAddr(req)
  const loopAddr = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
  if (!loopAddr) return false
  const host = String(req.headers?.host || '').toLowerCase()
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)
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

/**
 * @param {object} options
 * @param {string} options.dataDir 数据目录（ai-panel-auth.json 所在）
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {(message: string) => void} [options.log]
 */
export function createAuth({ dataDir, env = process.env, log = () => {} } = {}) {
  const file = path.join(dataDir, 'ai-panel-auth.json')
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

  const sign = (exp) => {
    const body = `v1.${exp}`
    const sig = crypto.createHmac('sha256', state.secret).update(body).digest('base64url')
    return `${body}.${sig}`
  }

  const verifyCookie = (value) => {
    const parts = String(value || '').split('.')
    if (parts.length !== 3 || parts[0] !== 'v1') return false
    const exp = Number(parts[1])
    if (!Number.isFinite(exp) || exp < Date.now()) return false
    const want = Buffer.from(crypto.createHmac('sha256', state.secret).update(`v1.${exp}`).digest('base64url'))
    const got = Buffer.from(parts[2])
    return want.length === got.length && crypto.timingSafeEqual(want, got)
  }

  const isAuthed = (req) => {
    const cookies = parseCookies(req.headers?.cookie)
    return verifyCookie(cookies[COOKIE_NAME])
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

  /**
   * /login 登录页：单页、内联样式与脚本，不依赖任何外部资源（断网 / 内网也能开）。
   * 输入口令 → POST /dsh-ai-panel/auth/login → 成功跳转 next（只接受站内路径）。
   */
  const loginPage = (next, notice = '') => {
    const safeNext = /^\/(?!\/)/.test(String(next || '')) ? String(next) : '/'
    const err = notice ? `<div class="msg">${String(notice).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</div>` : ''
    return `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#141415">
<title>登录 · Linux PI TOWER</title>
<link rel="manifest" href="/standalone/manifest.webmanifest">
<link rel="apple-touch-icon" href="/standalone/icon-192.png">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:#141415;color:#ededed;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Noto Sans CJK SC","Source Han Sans SC",system-ui,sans-serif;-webkit-font-smoothing:antialiased;display:flex;align-items:center;justify-content:center;padding:24px 16px}
.card{width:min(380px,100%);background:#19191b;border:1px solid rgba(237,237,237,.1);border-radius:14px;padding:28px 24px 24px;box-shadow:0 16px 48px rgba(0,0,0,.45)}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.brand img{width:30px;height:30px;border-radius:8px}
.brand h1{font-size:15px;font-weight:600;margin:0;letter-spacing:0}
.sub{font-size:12px;color:#8e8e93;line-height:1.7;margin:0 0 18px}
label{display:block;font-size:12px;color:#a1a1a6;margin-bottom:6px}
input{width:100%;height:42px;padding:0 12px;border-radius:9px;border:1px solid rgba(237,237,237,.14);background:#1f1f22;color:#ededed;font:inherit;font-size:15px;letter-spacing:.08em;outline:none}
input:focus{border-color:#e0a83c;box-shadow:0 0 0 3px rgba(224,168,60,.18)}
button{width:100%;height:42px;margin-top:14px;border:0;border-radius:9px;background:#e0a83c;color:#141415;font:inherit;font-size:14px;font-weight:600;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
.msg{margin:0 0 12px;padding:8px 10px;border-radius:8px;background:rgba(229,72,77,.1);border:1px solid rgba(229,72,77,.35);color:#f0a3a6;font-size:12px;line-height:1.6}
.hint{margin:14px 0 0;font-size:11.5px;color:#8e8e93;line-height:1.7}
.hint code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#a1a1a6;word-break:break-all}
</style>
</head>
<body>
<form class="card" id="f" autocomplete="off">
  <div class="brand"><img src="/standalone/icon-192.png" alt=""><h1>Linux PI TOWER · 派塔台</h1></div>
  <p class="sub">这个页面可以在你电脑上指挥 AI agent 执行命令。为防局域网里其他人误入，请先输入访问口令。</p>
  ${err}
  <label for="pw">访问口令</label>
  <input id="pw" name="password" type="password" required autofocus placeholder="例如 A7K2-9M4Q-XR3P">
  <button id="go" type="submit">进入派塔台</button>
  <p class="hint">口令在服务端首次启动时自动生成，保存在数据目录的 <code>data/ai-panel-auth.json</code>；也可以把它写到环境变量 <code>PI_TOWER_PASSWORD</code> 固定下来。</p>
</form>
<script>
(function(){
  var NEXT = ${escapeJsonForScript(safeNext)};
  var f = document.getElementById('f');
  var pw = document.getElementById('pw');
  var go = document.getElementById('go');
  f.addEventListener('submit', function (e) {
    e.preventDefault();
    var v = (pw.value || '').trim();
    if (!v) return;
    go.disabled = true; go.textContent = '正在核对…';
    fetch('/dsh-ai-panel/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: v })
    }).then(function (r) { return r.json().catch(function () { return { ok: false }; }); })
      .then(function (d) {
        if (d && d.ok) { location.replace(NEXT); return; }
        go.disabled = false; go.textContent = '进入派塔台';
        var old = document.querySelector('.msg');
        if (old) old.remove();
        var m = document.createElement('div'); m.className = 'msg';
        m.textContent = (d && d.error) || '口令不对';
        f.insertBefore(m, f.children[1]);
        pw.select();
      })
      .catch(function (err) {
        go.disabled = false; go.textContent = '进入派塔台';
        var m = document.createElement('div'); m.className = 'msg';
        m.textContent = '连不上服务：' + (err && err.message ? err.message : err);
        f.insertBefore(m, f.children[1]);
      });
  });
})();
</script>
</body>
</html>`
  }

  /**
   * 拦一道：放行返回 true；拦下（已写完响应）返回 false。
   * 调用方：if (!auth.allow(req, url)) return
   */
  const allow = (req, res, url) => {
    if (!enabled) return true
    if (isLoopbackCall(req)) return true
    if (isAuthed(req)) return true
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
   * 处理 /dsh-ai-panel/auth/* 路由。已处理返回 true。
   *   GET  /dsh-ai-panel/auth/status    → {ok, enabled, authed, loopback}
   *   POST /dsh-ai-panel/auth/login     {password} → 发会话 cookie
   *   POST /dsh-ai-panel/auth/logout    → 清 cookie
   *   POST /dsh-ai-panel/auth/password  {current, next} → 改口令（需登录或本机）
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
    if (!pathname.startsWith('/dsh-ai-panel/auth/')) return false
    const action = pathname.slice('/dsh-ai-panel/auth/'.length)

    if (action === 'status') {
      sendJson(res, 200, {
        ok: true,
        enabled,
        authed: enabled ? (isAuthed(req) || isLoopbackCall(req)) : true,
        loopback: isLoopbackCall(req),
        passwordFile: 'data/ai-panel-auth.json',
      })
      return true
    }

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
        if (!enabled || given === '' || !safeEqual(given, state.password)) {
          if (enabled) noteFail(req)
          sendJson(res, 401, { ok: false, error: enabled ? '口令不对' : '未启用鉴权' })
          return
        }
        clearFails(req)
        const cookie = sign(Date.now() + SESSION_MS)
        sendJson(res, 200, { ok: true }, { 'set-cookie': cookieHeader(req, cookie, Math.floor(SESSION_MS / 1000)) })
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
          secret: crypto.randomBytes(32).toString('hex'),   // 换口令 → 旧会话全部失效
          updatedAt: Date.now(),
        }
        try {
          writeJsonFileAtomic(file, state)
        } catch (error) {
          sendJson(res, 500, { ok: false, error: `写不了口令文件：${error?.message || error}` })
          return
        }
        // 给当前请求换上新会话 cookie，避免改完自己立刻被踢出去
        const cookie = sign(Date.now() + SESSION_MS)
        sendJson(res, 200, { ok: true }, { 'set-cookie': cookieHeader(req, cookie, Math.floor(SESSION_MS / 1000)) })
      })()
      return true
    }

    sendJson(res, 404, { ok: false, error: 'unknown auth action' })
    return true
  }

  return { enabled, file, allow, handle, isAuthed, isLoopbackCall }
}
