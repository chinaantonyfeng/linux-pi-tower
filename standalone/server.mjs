// 派塔台 Linux 版独立服务（不用 DSH）：把 linux-pi-tower 的服务端 apply(ctx) 挂到自己的 HTTP 服务上。
// 端口 3111 = 全站唯一入口：
//   /              → 派塔台宿主页（host.html）
//   /standalone/*  → 宿主壳静态
//   /client.js     → 派塔台前端
//   /dsh-ai-panel/*→ 派塔台服务端 25 条路由
//   其余（/v1/* /admin/api/* /healthz /icons/* …）→ 反代到模型枢纽（默认 127.0.0.1:3115）
// 用法：node standalone/server.mjs
//   PI_TOWER_PORT     派塔台监听端口（默认 3111）
//   APIHUB_UPSTREAM   模型枢纽地址（默认 http://127.0.0.1:3115）
//   PI_TOWER_CWD      默认工作目录（默认当前目录）
//   HUB_ADMIN_TOKEN_FILE  模型枢纽管理令牌文件（默认 <数据目录>/hub.tok）
//   PI_TOWER_DATA     派塔台数据目录（默认 <项目目录>/data）
//   PI_TOWER_EXTRA_ARTIFACT_ROOTS  产物接口额外允许只读的根目录（冒号分隔的绝对路径）
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'
import { panelVersion } from '../version.js'
import { createAuth } from './auth.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const PORT = Number(process.env.PI_TOWER_PORT || 3111)
const UPSTREAM = new URL(process.env.APIHUB_UPSTREAM || 'http://127.0.0.1:3115')
const VERSION = panelVersion()

const routes = new Map()
const ctx = {
  effect(fn) { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch (e) { console.error(e); return () => {} } },
  webServer: {
    register(r) {
      if (r.kind === 'exact') routes.set(r.path, r.handler)
      return () => routes.delete(r.path)
    },
  },
  get(_name) { return undefined }, // configEditor 没有 → ai_panel_setup 工具自动跳过
  logger: { info: (...a) => console.log('[i]', ...a), warn: (...a) => console.warn('[w]', ...a), error: (...a) => console.error('[e]', ...a) },
  tools: { register() { return () => {} } },
}

// 路径全部交给自动发现（discover.js：~/.local/bin → PATH → npm 全局 → 常见安装位置），
// 不在这台机器上写死任何一家的绝对路径 —— 换一台飞牛 / Linux 装好 CLI 就能直接用。
const HOME_DIR = process.env.PI_TOWER_CWD || process.cwd()
const DATA_DIR = process.env.PI_TOWER_DATA || path.join(ROOT, 'data')
const HUB_ADMIN_TOKEN_FILE = process.env.HUB_ADMIN_TOKEN_FILE || path.join(DATA_DIR, 'hub.tok')
// 各席位工作目录之外、但交付物会落盘的地方（如各自的私有工作区）写在这里，产物接口才读得到
const EXTRA_ARTIFACT_ROOTS = String(process.env.PI_TOWER_EXTRA_ARTIFACT_ROOTS || '')
  .split(path.delimiter).map((dir) => dir.trim()).filter(Boolean)
// 访问口令与数据文件同目录（不在 git 里）：首次启动自动生成口令。
const auth = createAuth({ dataDir: DATA_DIR, log: (message) => console.log(message) })

// 路径全部交给自动发现（discover.js：~/.local/bin → PATH → npm 全局 → 常见安装位置）。
// 工作目录默认当前目录；需要按席位分开时，在 ~/.dsh/ai-panel-config.json 里写 claudeCwd 等。
apply(ctx, {
  autoDiscover: true,
  idleTimeoutMs: 0,
  cwd: HOME_DIR,
  claudeCwd: HOME_DIR,
  mcodeCwd: HOME_DIR,
  // 六席全部本地可见
  healthAgents: ['claude', 'mcode', 'codex', 'pi', 'opencode', 'kimi'],
  // 各家 CLI 用它自己的配置，派塔台不改写 claude/settings.json
  claudeWriteModel: false,
  // 产物接口额外允许只读的根目录（默认空；由 PI_TOWER_EXTRA_ARTIFACT_ROOTS 提供）
  extraArtifactRoots: EXTRA_ARTIFACT_ROOTS,
  // 内置飞书的配置与共享线程放数据目录：ai-panel-im.json / ai-panel-threads.json
  feishuHome: DATA_DIR,
  // 模型枢纽管理面：页内直接读写的模型枢纽地址与令牌文件（只给管理面用，不改模型中心行为）
  hubAdminBaseUrl: UPSTREAM.origin,
  hubAdminTokenFile: HUB_ADMIN_TOKEN_FILE,
})

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' }
const FILES = {
  '/': path.join(HERE, 'host.html'),
  '/standalone/host.js': path.join(HERE, 'host.js'),
  '/standalone/host.css': path.join(HERE, 'host.css'),
  '/standalone/vendor/react.production.min.js': path.join(HERE, 'vendor/react.production.min.js'),
  '/standalone/vendor/react-dom.production.min.js': path.join(HERE, 'vendor/react-dom.production.min.js'),
  '/client.js': path.join(ROOT, 'client.js'),
  '/sw.js': path.join(HERE, 'sw.js'),
  '/standalone/manifest.webmanifest': path.join(HERE, 'manifest.webmanifest'),
  '/standalone/icon-192.png': path.join(HERE, 'icon-192.png'),
  '/standalone/icon-180.png': path.join(HERE, 'icon-180.png'),
  '/standalone/icon-512.png': path.join(HERE, 'icon-512.png'),
  '/standalone/icon-maskable-512.png': path.join(HERE, 'icon-maskable-512.png'),
}

/** 反代到内网 apihub：原样透传方法/头/体，流式（SSE）边读边写。 */
function proxy(req, res, overridePath) {
  const headers = { ...req.headers, host: UPSTREAM.host }
  const p = http.request({
    hostname: UPSTREAM.hostname,
    port: Number(UPSTREAM.port || 80),
    method: req.method,
    path: overridePath ?? req.url,
    headers,
  }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers)
    up.pipe(res)
  })
  p.on('error', (e) => {
    if (!res.headersSent) res.statusCode = 502
    res.end('apihub upstream error: ' + e.message)
  })
  req.pipe(p)
}

/**
 * 静态文件响应：gzip + ETag(304) + 按 mtime/size 缓存压缩结果。
 * 只在内容大到值得压缩（>1KB）且客户端接受 gzip 时压缩。
 */
const STATIC_CACHE = new Map(); // pathname -> { key, raw, gz, etag, type }
function serveStatic(req, res, pathname, file) {
  fs.stat(file, (err, stat) => {
    if (err) { res.statusCode = 404; res.end('not found'); return; }
    const key = `${stat.size}:${Math.round(stat.mtimeMs)}`;
    let entry = STATIC_CACHE.get(pathname);
    if (!entry || entry.key !== key) {
      fs.readFile(file, (readErr, buf) => {
        if (readErr) { res.statusCode = 404; res.end('not found'); return; }
        // 版本号唯一来源 package.json：宿主页里的占位符在这里替换，改版本不用改 html。
        if (pathname === '/') buf = Buffer.from(buf.toString('utf8').replaceAll('__PI_TOWER_VERSION_VALUE__', VERSION), 'utf8');
        const type = MIME[path.extname(file)] || 'application/octet-stream';
        const compressible = /^(text\/|application\/(json|manifest\+json)|image\/svg)/.test(type) && buf.length > 1024;
        const gz = compressible ? zlib.gzipSync(buf, { level: 6 }) : null;
        const etag = `"${createHash('sha1').update(buf).digest('hex').slice(0, 16)}"`;
        entry = { key, raw: buf, gz, etag, type };
        STATIC_CACHE.set(pathname, entry);
        send();
      });
      return;
    }
    send();
    function send() {
      res.setHeader('Content-Type', entry.type);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('ETag', entry.etag);
      if (req.headers['if-none-match'] === entry.etag) { res.statusCode = 304; res.end(); return }
      if (entry.gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', entry.gz.length);
        res.end(entry.gz);
        return;
      }
      res.setHeader('Content-Length', entry.raw.length);
      res.end(entry.raw);
    }
  });
}

const srv = http.createServer((req, res) => {
  const u = new URL(req.url ?? '/', 'http://localhost')
  // 访问鉴权：/login 与 /dsh-ai-panel/auth/* 自处理；其余先放行或拦下（本机免登录）
  if (auth.handle(req, res, u)) return
  if (!auth.allow(req, res, u)) return
  const f = FILES[u.pathname]
  if (f) {
    // 静态资源 gzip + ETag(304)：client.js 515KB→142KB，手机首屏快 3 倍
    serveStatic(req, res, u.pathname, f)
    return
  }
  const h = routes.get(u.pathname)
  if (!h) {
    // apihub 旧管理页（模型池 / 席位权限 / 用量）只在它的 "/" 提供 —— 在这里改写到 "/"
    if (u.pathname === '/apihub-admin' || u.pathname.startsWith('/apihub-admin/')) { proxy(req, res, '/'); return }
    proxy(req, res); return
  }
  Promise.resolve(h(req, res)).catch((e) => {
    console.error('[route error]', u.pathname, e)
    if (!res.headersSent) res.statusCode = 500
    res.end('error')
  })
})
// 长 SSE 连接：不要让 Node 默认的请求超时影响聊天/终端流（心跳由路由每 15 秒发）
srv.requestTimeout = 0
srv.keepAliveTimeout = 65000
srv.headersTimeout = 66000
srv.listen(PORT, '0.0.0.0', () => console.log(`linux-pi-tower ${VERSION} on :${PORT}, routes=${routes.size}, upstream=${UPSTREAM.origin}`))
