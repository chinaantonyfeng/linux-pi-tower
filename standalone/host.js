/* 派塔台独立宿主：替代 DSH 客户端容器的三件事
   ① window.__ModuleLoader__.load  ② require('react'/'react-dom')  ③ ctx.slots 的 inject/register
   然后自己画一个最简「左侧席位栏 + 主面板」布局把 7 个面板挂起来。 */
(function () {
  var captured = null;
  window.__ModuleLoader__ = { load: function (def) { captured = def; } };
  window.require = function (name) {
    if (name === 'react') return window.React;
    if (name === 'react-dom') return window.ReactDOM;
    throw new Error('linux-pi-tower: unsupported require ' + name);
  };

  // 会话过期 / 口令被改：任何接口回 401（needLogin）就把整页带去登录页，别让界面空转。
  (function installLoginRedirect() {
    if (typeof window.fetch !== 'function') return;
    var raw = window.fetch.bind(window);
    var jumping = false;
    window.fetch = function (input, init) {
      return raw(input, init).then(function (response) {
        try {
          if (response && response.status === 401 && !jumping) {
            var url = typeof input === 'string' ? input : (input && input.url) || '';
            if (url.indexOf('/auth/') < 0) {
              response.clone().json().then(function (data) {
                if (data && data.needLogin && !jumping) {
                  jumping = true;
                  location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search + location.hash);
                }
              }).catch(function () {});
            }
          }
        } catch (e) { /* ignore */ }
        return response;
      });
    };
  })();

  // 手机浏览器识别：给 <html> 加 is-mobile / is-touch 类，CSS 和 client.js 都能用。
  (function detectMobile() {
    try {
      var ua = String(navigator.userAgent || '');
      var mobile = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
      var root = document.documentElement;
      if (mobile) root.classList.add('is-mobile');
      if (window.matchMedia && window.matchMedia('(pointer:coarse)').matches) root.classList.add('is-touch');
    } catch (e) { /* ignore */ }
  })();

  // 手机地址栏/软键盘会改变可视视口（visualViewport），100dvh 不一定跟得上：
  // 把真实可视高度写进 CSS 变量 --pt-app-height，壳与面板高度都用它，避免键盘顶起
  // 后底部留出半屏黑块。
  // ★ 2027-01-01（bug：iPhone 点输入框后全是黑屏、打的字看不见）：
  //   iOS 软键盘弹出时不只是「高度变小」，还会把可视视口往下滚（vv.offsetTop > 0，
  //   布局视口不动）。只改高度不改顶部偏移 ⇒ 壳还贴在布局视口顶部，可视区看到的是壳下面
  //   的空区（黑屏），输入框被滚到可视区上方（打的字看不到）。所以顶部偏移也要跟：
  //   写 --pt-app-top，.pt-shell 用 position:fixed; top:var(--pt-app-top)。
  (function installViewportFix() {
    var vv = window.visualViewport;
    function apply() {
      var h = vv ? vv.height : window.innerHeight;
      if (!h || h < 200) return;
      var top = vv && typeof vv.offsetTop === 'number' ? Math.max(0, Math.round(vv.offsetTop)) : 0;
      document.documentElement.style.setProperty('--pt-app-height', Math.round(h) + 'px');
      document.documentElement.style.setProperty('--pt-app-top', top + 'px');
    }
    apply();
    if (vv) { vv.addEventListener('resize', apply); vv.addEventListener('scroll', apply); }
    window.addEventListener('resize', apply);
    // 键盘收起后 iOS 有时还留着旧的 offsetTop：失焦/再次 focus 时再校一次
    document.addEventListener('focusout', function () { setTimeout(apply, 60); });
    window.addEventListener('orientationchange', function () { setTimeout(apply, 250); });
  })();

  function boot() {
    try { bootInner() } catch (e) {
      document.title = 'ERR: ' + (e && e.message);
      console.error(e);
    }
  }

  function bootInner() {
    if (!captured) { console.error('pi-tower: client.js 未加载'); return; }
    var mod = captured.factory(window.require);
    var entries = [];
    var mains = {};
    var trailings = {};
    var ctx = {
      effect: function (fn) { try { var d = fn(); if (typeof d === 'function') return d; } catch (e) { console.error(e); } return function () {}; },
      slots: {
        inject: function (name, cb) { try { return cb(); } catch (e) { console.error(e); } },
        register: function (desc, comp) {
          if (desc && desc.name === 'sidebar.panellist') entries.push({ id: desc.id, label: desc.label, icon: comp, order: desc.order || 0 });
          else if (desc && desc.name === 'main') mains[desc.key] = comp;
          else if (desc && desc.name === 'sidebar.panellist.trailing') trailings[desc.id] = comp;
          return function () {};
        }
      }
    };
    mod.apply(ctx);
    // 侧栏只用 CLI 的产品名（「智脑N号」是内部席位代号，不面向用户）。
    var SEATS = [
      { id: 'ai-claude', label: 'Claude Code', order: 1 },
      { id: 'ai-mcode', label: 'MiniMax Code', order: 2 },
      { id: 'ai-codex', label: 'Codex', order: 3 },
      { id: 'ai-pi', label: 'Pi', order: 4 },
      { id: 'ai-opencode', label: 'OpenCode', order: 5 },
      { id: 'ai-kimi', label: 'Kimi Code', order: 6 },
      { id: 'ai-hub', label: '模型枢纽', order: 9 },
      { id: 'ai-auth', label: '设备授权', order: 10 },
    ];
    var kept = [];
    for (var i = 0; i < SEATS.length; i++) {
      var hit = entries.filter(function (e) { return e.id === SEATS[i].id; })[0];
      if (hit) { hit.label = SEATS[i].label; hit.order = SEATS[i].order; kept.push(hit); }
    }
    entries = kept;
    entries.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });

    var React = window.React, ReactDOM = window.ReactDOM, h = React.createElement;

    // ── 访问口令（2027-01-01）──────────────────────────────────────────────
    // 本机打开时后端直接放行；局域网/远程需要先在 /login 登录（cookie）。这里只是
    // 给已登录用户一个「改口令 / 退出」的入口；没登录的页面根本到不了这里。
    function readAuthInfo() {
      var out = {};
      try { out = JSON.parse(sessionStorage.getItem('pt-auth') || '{}') || {}; } catch (e) { out = {}; }
      return out;
    }
    function AuthDialog(props) {
      var view = React.useState('menu');
      var mode = view[0], setMode = view[1];
      var msgv = React.useState('');
      var msg = msgv[0], setMsg = msgv[1];
      var tout = React.useState(false);
      var showing = tout[0], setShowing = tout[1];
      var c1 = React.useState('');
      var cur1 = c1[0], setCur1 = c1[1];
      var n1 = React.useState('');
      var next1 = n1[0], setNext1 = n1[1];
      var n2 = React.useState('');
      var next2 = n2[0], setNext2 = n2[1];
      var busyv = React.useState(false);
      var busy = busyv[0], setBusy = busyv[1];
      var info = props.info || {};
      function close() { props.onClose(); }
      function doLogout() {
        setBusy(true);
        fetch('/dsh-ai-panel/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          .catch(function () {})
          .then(function () { location.href = '/login'; });
      }
      function doChange() {
        setMsg('');
        if (next1 !== next2) { setMsg('两次输入的新口令不一致'); return; }
        if (next1.trim().length < 4) { setMsg('新口令至少 4 位'); return; }
        setBusy(true);
        fetch('/dsh-ai-panel/auth/password', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ current: cur1.trim(), next: next1.trim() }),
        }).then(function (r) { return r.json().catch(function () { return { ok: false }; }); })
          .then(function (d) {
            setBusy(false);
            if (d && d.ok) { setMsg('已修改口令；其它设备上的登录已全部失效。'); setMode('done'); }
            else setMsg((d && d.error) || '修改失败');
          })
          .catch(function (e) { setBusy(false); setMsg('请求失败：' + (e && e.message ? e.message : e)); });
      }
      var body;
      if (mode === 'menu') {
        body = h(React.Fragment, null,
          h('h2', null, '访问保护'),
          h('p', null, '派塔台现在要求「先授权设备、再输访问口令」（本机 127.0.0.1 免登录免授权）。新设备第一次访问要先在内网批准（侧栏「设备授权」面板，或本机打开 /devices）；没授权的设备即使知道口令也进不来。口令自动生成并保存在服务端数据目录（data/ai-panel-auth.json），改口令后其它已登录设备会被要求重新登录（设备授权保留）。'),
          h('div', { className: 'pt-auth-row' },
            h('button', { type: 'button', className: 'pt-auth-btn', onClick: close }, '关闭'),
            info.lan || info.loopback ? h('a', { className: 'pt-auth-btn', href: '/devices', target: '_blank', rel: 'noopener' }, '设备授权管理') : null,
            h('button', { type: 'button', className: 'pt-auth-btn', disabled: !info.loopback && !info.authed, onClick: function () { setMsg(''); setMode('change'); } }, '改访问口令'),
            info.loopback && info.enabled ? null : h('button', { type: 'button', className: 'pt-auth-btn pri', disabled: busy, onClick: doLogout }, '退出登录')));
      } else if (mode === 'change') {
        body = h(React.Fragment, null,
          h('h2', null, '修改访问口令'),
          msg ? h('div', { className: 'pt-auth-msg' }, msg) : null,
          h('label', null, '当前口令'), h('input', { type: 'password', value: cur1, onChange: function (e) { setCur1(e.target.value); }, autoFocus: true }),
          h('label', null, '新口令'), h('input', { type: 'password', value: next1, onChange: function (e) { setNext1(e.target.value); }, placeholder: '4~64 位，不含空格' }),
          h('label', null, '再输一次新口令'), h('input', { type: 'password', value: next2, onChange: function (e) { setNext2(e.target.value); } }),
          h('div', { className: 'pt-auth-row' },
            h('button', { type: 'button', className: 'pt-auth-btn', onClick: function () { setMode('menu'); setMsg(''); } }, '返回'),
            h('button', { type: 'button', className: 'pt-auth-btn pri', disabled: busy || !cur1.trim() || !next1.trim() || !next2.trim(), onClick: doChange }, busy ? '正在保存…' : '保存')));
      } else {
        body = h(React.Fragment, null,
          h('h2', null, '口令已修改'),
          h('div', { className: 'pt-auth-msg ok' }, msg || '已完成'),
          h('div', { className: 'pt-auth-row' }, h('button', { type: 'button', className: 'pt-auth-btn pri', onClick: function () { setMode('menu'); setMsg(''); } }, '好')));
      }
      return h('div', { className: 'pt-auth-dlg', onMouseDown: function (e) { if (e.target === e.currentTarget) close(); } },
        h('div', { className: 'pt-auth-card', role: 'dialog', 'aria-label': '访问保护' }, body));
    }

    function App() {
      var routerV = React.useState(function () { try { return location.hash || ''; } catch (e) { return ''; } });
      var routerHash = routerV[0], setRouterHash = routerV[1];
      React.useEffect(function () {
        function onHash() { setRouterHash(location.hash || ''); }
        window.addEventListener('hashchange', onHash);
        return function () { window.removeEventListener('hashchange', onHash); };
      }, []);
      var seatId = null;
      if (routerHash.indexOf('#seat=') === 0) {
        var wanted = decodeURIComponent(routerHash.slice(6));
        seatId = entries.some(function (e) { return e.id === wanted; }) ? wanted : null;
      }
      var cur = seatId || (entries.length ? entries[0].id : null);
      function setCur(id) {
        try { history.replaceState(null, '', '#seat=' + encodeURIComponent(id)); } catch (e) { /* 老浏览器退回内存态 */ }
        setRouterHash('#seat=' + encodeURIComponent(id));
      }
      var Main = cur ? mains[cur] : null;
      var authV = React.useState(readAuthInfo);
      var authInfo = authV[0], setAuthInfo = authV[1];
      var dlgV = React.useState(false);
      var showDlg = dlgV[0], setShowDlg = dlgV[1];
      React.useEffect(function () {
        fetch('/dsh-ai-panel/auth/status').then(function (r) { return r.json(); }).then(function (d) {
          if (d && d.ok) {
            var next = { enabled: !!d.enabled, authed: !!d.authed, loopback: !!d.loopback, lan: !!d.lan };
            try { sessionStorage.setItem('pt-auth', JSON.stringify(next)); } catch (e) { /* ignore */ }
            setAuthInfo(next);
          }
        }).catch(function () {});
      }, []);
      return h('div', { className: 'pt-shell' },
        h('div', { className: 'pt-side' },
          h('h1', null, 'Linux PI TOWER'),
          entries.map(function (e) {
            var Ico = e.icon;
            var Trailing = trailings[e.id];
            var items = [h('span', { className: 'pt-ico', key: 'i' }, Ico ? h(Ico, { size: 16 }) : null),
                         h('span', { className: 'pt-label', key: 't' }, e.label)];
            if (Trailing) items.push(h(Trailing, { wide: false, key: 'u' }));
            return h('button', {
              key: e.id,
              type: 'button',
              className: 'pt-item' + (e.id === cur ? ' on' : ''),
              'aria-current': e.id === cur ? 'page' : undefined,
              onClick: function () { setCur(e.id) },
            }, items);
          }),
          h('div', { className: 'pt-foot', key: 'foot' },
            h('span', { className: 'pt-foot-name' }, 'Linux PI TOWER'),
            h('span', { className: 'pt-foot-actions' },
              h('button', {
                type: 'button', className: 'pt-foot-btn', title: '访问保护：改访问口令 / 退出登录',
                onClick: function () { setShowDlg(true); },
              }, '访问保护'),
              h('span', { className: 'pt-foot-ver' }, window.__PI_TOWER_VERSION__ || '')))
        ),
        h('div', { className: 'pt-main' }, Main ? h(Main, { key: cur }) : h('div', { className: 'pt-missing' }, '选左边一个席位')),
        showDlg ? h(AuthDialog, { info: authInfo, onClose: function () { setShowDlg(false); } }) : null
      );
    }
    ReactDOM.createRoot(document.getElementById('root')).render(h(App));
    console.log('[linux-pi-tower] entries=', entries.map(function (e) { return e.id; }).join(','));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else setTimeout(boot, 0);
})();
