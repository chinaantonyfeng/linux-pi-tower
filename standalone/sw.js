/* 派塔台 service worker：只缓存「外壳」静态资源（HTML / 壳 JS+C / React / 图标），
   让手机「添加到主屏幕」后秒开、离线也能看到外壳；所有 /dsh-ai-panel/* 的 API 请求
   永远走网络，不缓存、不拦截（SSE / 流式接口不能被 SW 改道）。
   策略：网络优先、失败回落缓存（network-first）—— 更新版本时不用清缓存也能拿到新壳。 */
const CACHE = 'pi-tower-shell-v2';
const SHELL = [
  '/',
  '/standalone/host.css',
  '/standalone/host.js',
  '/standalone/manifest.webmanifest',
  '/standalone/icon-192.png',
  '/standalone/icon-180.png',
  '/standalone/icon-512.png',
  '/standalone/vendor/react.production.min.js',
  '/standalone/vendor/react-dom.production.min.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // API / SSE / 反代一律不碰
  if (url.pathname.startsWith('/dsh-ai-panel/') || url.pathname.startsWith('/v1/')
    || url.pathname.startsWith('/admin/') || url.pathname.startsWith('/apihub-admin')
    || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/login')) return;
  // 只接外壳与静态资源
  const isShell = url.pathname === '/' || url.pathname === '/client.js'
    || url.pathname.startsWith('/standalone/') || url.pathname === '/sw.js';
  if (!isShell) return;
  event.respondWith(
    fetch(req)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(req).then((hit) => hit || Response.error()))
  );
});
