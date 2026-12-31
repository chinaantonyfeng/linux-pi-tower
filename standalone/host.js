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
    // 侧栏只用 CLI 的产品名。
    var SEATS = [
      { id: 'ai-claude', label: 'Claude Code', order: 1 },
      { id: 'ai-mcode', label: 'MiniMax Code', order: 2 },
      { id: 'ai-codex', label: 'Codex', order: 3 },
      { id: 'ai-pi', label: 'Pi', order: 4 },
      { id: 'ai-opencode', label: 'OpenCode', order: 5 },
      { id: 'ai-kimi', label: 'Kimi Code', order: 6 },
      { id: 'ai-hub', label: '模型枢纽', order: 9 },
    ];
    var kept = [];
    for (var i = 0; i < SEATS.length; i++) {
      var hit = entries.filter(function (e) { return e.id === SEATS[i].id; })[0];
      if (hit) { hit.label = SEATS[i].label; hit.order = SEATS[i].order; kept.push(hit); }
    }
    entries = kept;
    entries.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });

    var React = window.React, ReactDOM = window.ReactDOM, h = React.createElement;

    function App() {
      var st = React.useState(entries.length ? entries[0].id : null);
      var cur = st[0], setCur = st[1];
      var Main = cur ? mains[cur] : null;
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
            h('span', { className: 'pt-foot-ver' }, window.__PI_TOWER_VERSION__ || ''))
        ),
        h('div', { className: 'pt-main' }, Main ? h(Main, { key: cur }) : h('div', { className: 'pt-missing' }, '选左边一个席位'))
      );
    }
    ReactDOM.createRoot(document.getElementById('root')).render(h(App));
    console.log('[linux-pi-tower] entries=', entries.map(function (e) { return e.id; }).join(','));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else setTimeout(boot, 0);
})();
