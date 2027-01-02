/**
 * Browser half: two left-sidebar entries (Claude / Codex) and their chat panels.
 *
 * Streams the CLI's events as they arrive: assistant text, tool activity, and a
 * resumable session id. Same shape for both CLIs; the host normalizes them.
 */

window.__ModuleLoader__.load({
  id: '@local/ai-panel',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    // 轮询/请求统一超时：浏览器对同一站点只有 6 个连接槽，任何一条 fetch 卡住不返回
    // 都会一直占着槽（刷新/模型枢纽就会转圈）。所有轮询请求必须带超时，超时即释放。
    const fetchTimeout = (url, opts = {}, ms = 15000) => {
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && !opts.signal) {
        return fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
      }
      return fetch(url, opts);
    };

    // 面板版本号：唯一来源 package.json，由服务端 /dsh-ai-panel/version 给出。
    // 顶栏与左下角都读它；改版本只改 package.json 一处。
    const VERSION_HUB = (() => {
      let snapshot = { version: '', edition: 'Linux PI TOWER' };
      const listeners = new Set();
      let started = false;
      const load = () => {
        if (started) return;
        started = true;
        if (typeof fetch !== 'function') return;
        fetchTimeout('/dsh-ai-panel/version', {}, 8000)
          .then((response) => response.json())
          .then((data) => {
            if (!data || !data.ok) return;
            const next = { version: String(data.version || ''), edition: String(data.edition || snapshot.edition) };
            if (next.version === snapshot.version && next.edition === snapshot.edition) return;
            snapshot = next;
            for (const notify of listeners) notify();
          })
          .catch(() => { started = false; });
      };
      const subscribe = (notify) => {
        listeners.add(notify);
        load();
        return () => listeners.delete(notify);
      };
      return {
        get: () => snapshot,
        subscribe,
      };
    })();

    /**
     * Brand marks, drawn as monochrome line art so they sit next to the host's
     * own icons: Claude's twelve-ray starburst, and Codex as the interlocking
     * three-loop blossom (the official OpenAI mark reduced to 16px strokes).
     */
    function ClaudeMark({ size = 16 }) {
      const rays = [];
      for (let i = 0; i < 12; i += 1) {
        const angle = (i / 12) * Math.PI * 2;
        const long = i % 2 === 0 ? 7 : 5;
        rays.push(h('line', {
          key: i,
          x1: 12 + Math.cos(angle) * 1.6, y1: 12 + Math.sin(angle) * 1.6,
          x2: 12 + Math.cos(angle) * long, y2: 12 + Math.sin(angle) * long,
        }));
      }
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true,
        style: { display: 'block', pointerEvents: 'none' },
      }, h('g', { stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }, rays));
    }

    function CodexMark({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true,
        style: { display: 'block', pointerEvents: 'none' },
      },
      h('g', {
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round',
      },
      [0, 60, 120].map((angle) => h('rect', {
        key: angle,
        x: 6.1, y: 9.1, width: 11.8, height: 5.8, rx: 2.9,
        transform: `rotate(${angle} 12 12)`,
      }))));
    }

    /**
     * Line-art stand-ins. They are only a safety net now: the sidebar shows each
     * agent's real logo (see Icon below), and these appear only when that file
     * cannot be loaded — a missing icon file must never leave a broken image.
     */
    function DrawnMark({ cli }) {
      if (cli === 'pi') {
        // Pi: the letter itself, drawn with strokes.
        return h('svg', {
          viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': true,
          style: { display: 'block', pointerEvents: 'none' },
        },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' },
          h('path', { d: 'M5 8h14M8.5 8v9M15.5 8v9' })));
      }
      if (cli === 'opencode') {
        // OpenCode: the terminal-prompt glyph (▌▌ caret over a chevron).
        return h('svg', {
          viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': true,
          style: { display: 'block', pointerEvents: 'none' },
        },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('path', { d: 'M4 6h4M4 10h4M4 14h4M4 18h4' }),
          h('path', { d: 'M11 8l5 4-5 4' }),
          h('path', { d: 'M18 8v8' })));
      }
      if (cli === 'kimi') {
        // Kimi Code: a simple K mark inside a rounded square.
        return h('svg', {
          viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': true,
          style: { display: 'block', pointerEvents: 'none' },
        },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('rect', { x: 3.5, y: 3.5, width: 17, height: 17, rx: 5 }),
          h('path', { d: 'M9 8v8M15 8l-4.5 4 4.5 4' })));
      }
      if (cli === 'mcode') {
        // No drawn stand-in for MiniMax Code: a neutral letter mark, so a failed
        // load can never show another vendor's logo in its place.
        return h('svg', {
          viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': true,
          style: { display: 'block', pointerEvents: 'none' },
        },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('rect', { x: 3.5, y: 3.5, width: 17, height: 17, rx: 5 }),
          h('path', { d: 'M8 16V8l4 5 4-5v8' })));
      }
      return cli === 'claude' ? h(ClaudeMark) : h(CodexMark);
    }

    /**
     * Sidebar icon: the agent's own logo, the same file the panel header and the
     * "谁在飞" float already show, so the outside of the panel and the inside
     * always agree. Served by the host icon route from icons/<cli>.png.
     */
    function Icon({ cli }) {
      const [failed, setFailed] = React.useState(false);
      if (failed) return h(DrawnMark, { cli });
      return h('img', {
        src: `/dsh-ai-panel/icon?cli=${cli}`,
        alt: '',
        width: 16,
        height: 16,
        'aria-hidden': true,
        draggable: false,
        onError: () => setFailed(true),
        style: { display: 'block', width: 16, height: 16, pointerEvents: 'none', objectFit: 'contain' },
      });
    }

    const label = (cli) => (cli === 'claude' ? 'Claude Code'
      : cli === 'pi' ? 'Pi'
        : cli === 'opencode' ? 'OpenCode'
          : cli === 'kimi' ? 'Kimi Code'
          : cli === 'mcode' ? 'MiniMax Code'
            : 'Codex');

    /** 手机/触屏界面：提示文案和桌面不同（手机键盘没有 Shift+Enter，发送用「发送」键）。 */
    const isMobileUi = () => {
      try {
        const root = document.documentElement;
        if (root.classList.contains('is-mobile') || root.classList.contains('is-touch')) return true;
        return Boolean(window.matchMedia && window.matchMedia('(pointer:coarse)').matches);
      } catch { return false; }
    };

    /* ── 入门向导（D7）：让第一次打开的人不用先学概念就能用起来 ──────────────
       全部是「点一下就有东西」的东西：一句话说明它擅长什么、三个点一下就填进
       输入框的示例、不会写提示词时的起手式、以及把英文报错翻成人话。 */

    /** 每家一句话「它擅长什么」+ 三个点一下就能发的示例（不预设工作目录）。 */
    const BRIEF = {
      claude: {
        good: '读整个项目、边改边验证；动文件前先问你',
        examples: [
          '读一下当前项目，用三句话告诉我它是干什么的',
          '我这里有个报错，先帮我找出原因，别改文件',
          '把这个函数改成异步的，行为保持不变',
        ],
      },
      codex: {
        good: '动手改代码、跑命令验证；默认只读，放行后才改',
        examples: [
          '给这个项目加一个 .gitignore，按我的语言习惯来',
          '把这个脚本改成支持传入参数，并给我一个例子',
          '检查一下这个文件有没有明显的 bug',
        ],
      },
      pi: {
        good: '轻快、便宜，适合小改动和问一句话就能答的问题',
        examples: [
          '用一句话解释这段代码在做什么',
          '帮我把这个正则写出来：匹配邮箱',
          '这段话帮我改得更通顺一点',
        ],
      },
      opencode: {
        good: '擅长多文件改动与跑测试；动文件前会问你',
        examples: [
          '帮我看看这个项目怎么启动，把步骤列出来',
          '把这个功能补完，改完跑一下测试',
          '找出这个项目里所有 TODO，列个清单',
        ],
      },
      kimi: {
        good: 'Kimi Code 编程 agent；长上下文、带子 Agent 分工',
        examples: [
          '读一下当前项目，用三句话告诉我它是干什么的',
          '这个报错先帮我找原因，别改文件',
          '把这个函数改成异步的，行为保持不变',
        ],
      },
      mcode: {
        good: 'MiniMax 自家编程 agent；会话能接着聊',
        examples: [
          '读一下当前项目，用三句话告诉我它是干什么的',
          '这个报错先帮我找原因，别改文件',
          '把这个函数改成异步的，行为保持不变',
        ],
      },
    };

    /** 模型名旁边的人话备注（只给认识的模型，不认识就留空）。 */
    const modelHint = (name) => {
      const id = String(name || '');
      if (/M4/i.test(id)) return '最新，推理强';
      if (/M3\.1/i.test(id)) return '快';
      if (/deepseek/i.test(id)) return '快、便宜，日常首选';
      return '';
    };

    /** 网络/流断开（不是 CLI 报错，也不是用户点停止）：这一轮服务端多半还在跑。 */
    const isConnectionDrop = (error) => {
      if (!error) return false;
      const text = String(error.message || error);
      return text === 'terminated'
        || /network error|TypeError: terminated|failed to fetch|ERR_NETWORK|ECONNRESET|socket hang up|Load failed/i.test(text);
    };

    /**
     * 报错词典：把原始报错翻成「发生了什么 + 你该做什么」。
     * 认不出来就原样返回，绝不编造。
     */
    function humanError(raw) {
      const text = String(raw ?? '').trim();
      if (!text) return null;
      const table = [
        // 连接被掐断时浏览器只给一句 `network error` / `terminated`，看不出
        // 发生了什么：这几乎都是「页面刷新 / 插件重载 / 网络中断」把 SSE 断了，
        // 而不是 CLI 报错（CLI 那边的报错会带 4xx/5xx 或 exit 码）。
        [/network error|TypeError: terminated|failed to fetch|ERR_NETWORK/i,
          '与面板的连接断了', '如果这一轮还在跑，面板会自动接回它的结果；长时间没恢复再重发一次。'],
        // codex 的只读沙箱会直接拒绝「创建进程」，它自己会说成
        // 「the approval layer is failing」—— 用户看不出这是权限设置。
        [/blocked by policy|rejected by the sandbox|approval layer|approval_policy/i,
          '权限是「只读」，它没能执行命令', '把下方「权限」改成「完全放行」再发一次（只读模式下 codex 连 echo 都跑不了）。'],
        [/401|authentication_error|invalid[\s_]?api[\s_]?key|login fail|unauthorized/i,
          '密钥没读到或不对', '点右上角「体检」看这一格；或检查环境变量里的密钥是否填对。'],
        [/402|insufficient balance|quota exceeded|余额|额度/i,
          '账号额度不够了', '去对应平台充值，或在下方模型下拉里换一家。'],
        [/429|rate.?limit|too many requests/i,
          '发得太快，被限流了', '等一两分钟再发一次就行。'],
        [/当前内容暂时无法处理|req_vt_/i,
          '上游模型服务拒收了这一轮内容', '不是派塔台的问题：模型服务这轮拒绝了这段对话（常见于上下文里带大图/超长内容）。点下方「新对话」换个会话或清掉图片再发；原样重发大概率还是会被拒。'],
        [/502|upstream_failed|所有渠道都失败|上游返回空响应/i,
          '上游模型服务临时抽风（网关 502）', '不是派塔台的问题：模型服务这轮返回了空响应或断流。重发一次通常就好；连续出现就等一两分钟再试。'],
        [/invalid_request_error|HTTP 400|\b400\b/i,
          '请求被对方拒绝了（参数不合它的要求）', '先在下方模型下拉里换一个模型再试；原始报错在下面。'],
        [/model.*not.*found|404/i,
          '对方没有这个模型名', '在下方模型下拉里换一个模型。'],
        [/cwd-missing|working directory|ENOENT.*(cwd|dir)|no such file or directory.*cwd/i,
          '它的工作目录不存在', '在配置里把这个 agent 的工作目录改成真实存在的文件夹。'],
        [/ENOENT|not recognized|不是内部或外部命令|command not found|spawn .* EACCES/i,
          '这个 agent 没装好，或路径不对', '点右上角「体检」，它会告诉你缺了哪一个。'],
        [/ETIMEDOUT|timeout|deadline exceeded|ECONNREFUSED|ENOTFOUND|socket hang up|fetch failed/i,
          '网络没通或对方没响应', '检查代理是否开着，然后重发一次。'],
        [/already has an active writer/i,
          '上一轮进程还占着这个会话', '已经自动切成新会话，本面板的历史都在，重发一次就行。'],
        [/exit(ed)?( with)? code \d+|\bexit \d+\b/i,
          '它中途退出了（多半是被中断或环境问题）', '重发一次；还不行就点右上角「终端」看原始输出。'],
      ];
      for (const [pattern, title, fix] of table) {
        if (pattern.test(text)) return { title, fix, raw: text };
      }
      return { title: '出了点问题', fix: '', raw: text };
    }

    /** 报错气泡：人话结论 + 你该做什么，原始报错折叠在下面。 */
    function ErrBlock({ raw }) {
      const info = humanError(raw);
      if (!info) return null;
      return h('div', { className: 'ap-err' },
        h('div', { className: 'ap-err-title' }, info.title),
        info.fix ? h('div', { className: 'ap-err-fix' }, info.fix) : null,
        h('details', { className: 'ap-err-raw' },
          h('summary', null, '原始报错'),
          h('pre', null, info.raw)));
    }

    /** Line-level diff (LCS). Bounded so a huge rewrite degrades instead of freezing. */
    function diffLines(before, after) {
      const a = before ? String(before).split('\n') : [];
      const b = after ? String(after).split('\n') : [];
      if (a.length * b.length > 60000) {
        return [{ type: 'same', text: '（改动过大，已省略逐行对比）' }];
      }
      const n = a.length;
      const m = b.length;
      const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
        }
      }
      const rows = [];
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (a[i] === b[j]) { rows.push({ type: 'same', text: a[i] }); i++; j++; }
        else if (table[i + 1][j] >= table[i][j + 1]) { rows.push({ type: 'del', text: a[i] }); i++; }
        else { rows.push({ type: 'add', text: b[j] }); j++; }
      }
      while (i < n) rows.push({ type: 'del', text: a[i++] });
      while (j < m) rows.push({ type: 'add', text: b[j++] });
      return rows;
    }

    /** Cache finished messages' rendered output so re-renders do not rebuild the DOM. */
    const markdownCache = new Map();
    function renderMarkdownCached(text) {
      const hit = markdownCache.get(text);
      if (hit) return hit;
      const blocks = renderMarkdown(text);
      if (markdownCache.size > 60) markdownCache.clear();
      markdownCache.set(text, blocks);
      return blocks;
    }

    /** One file change: header with counts, collapsed body, click to expand. */
    function DiffBlock({ diff }) {
      const [open, setOpen] = React.useState(false);
      const rows = React.useMemo(() => {
        if (typeof diff.patch === 'string') {
          return diff.patch.split('\n').map((line) => ({
            type: line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'same',
            text: line.slice(1),
          }));
        }
        return diffLines(diff.before, diff.after);
      }, [diff]);
      const added = rows.filter((row) => row.type === 'add').length;
      const removed = rows.filter((row) => row.type === 'del').length;
      const PREVIEW = 22;
      const shown = open ? rows : rows.slice(0, PREVIEW);
      return h('div', { className: 'ap-diff' },
      h('div', { className: 'ap-diff-head', onClick: () => setOpen(!open) },
        h('span', { className: 'ap-act-chevron' }, open ? '▾' : '▸'),
        h('span', { className: 'ap-diff-path', title: diff.path }, diff.path || '（未报告文件名）'),
        h('span', { className: 'ap-diff-stat' }, `+${added} −${removed}`),
        h('span', { className: 'ap-diff-toggle' }, open ? '收起' : `展开 ${rows.length} 行`)),
      open ? h('pre', { className: 'ap-diff-body' },
        shown.map((row, index) => h('div', {
          key: index,
          className: `ap-diff-line is-${row.type}`,
        }, `${row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' '} ${row.text === '' ? ' ' : row.text}`))) : null);
    }

    /** Read a File as a data URL. */
    function readAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error ?? new Error('read failed'));
        reader.readAsDataURL(file);
      });
    }

    /** Downscale an image so one screenshot does not turn into a 20 MB request. */
    async function shrinkImage(file, max = 1200) {
      const url = URL.createObjectURL(file);
      try {
        const image = await new Promise((resolve, reject) => {
          const element = new Image();
          element.onload = () => resolve(element);
          element.onerror = () => reject(new Error('图片解码失败'));
          element.src = url;
        });
        const scale = Math.min(1, max / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(2, Math.round(image.width * scale));
        canvas.height = Math.max(2, Math.round(image.height * scale));
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.85);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    /** Neither CLI accepts video: take a few stills and send those as images. */
    async function videoFrames(file, count = 3) {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.src = url;
      video.muted = true;
      video.playsInline = true;
      try {
        await new Promise((resolve, reject) => {
          video.onloadedmetadata = () => resolve();
          video.onerror = () => reject(new Error('视频解码失败'));
        });
        const duration = Number.isFinite(video.duration) ? video.duration : 0;
        const frames = [];
        for (let index = 0; index < count; index += 1) {
          const at = duration > 0 ? (duration * (index + 0.5)) / count : 0;
          await new Promise((resolve) => {
            video.onseeked = () => resolve();
            video.currentTime = at;
          });
          const scale = Math.min(1, 960 / Math.max(video.videoWidth || 1, video.videoHeight || 1));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(2, Math.round((video.videoWidth || 2) * scale));
          canvas.height = Math.max(2, Math.round((video.videoHeight || 2) * scale));
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
          frames.push(canvas.toDataURL('image/jpeg', 0.82));
        }
        return frames;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    /** A stored tool entry is `{name, detail}`; older threads stored a single string. */
    const toolLabel = (tool) => {
      if (tool && typeof tool === 'object') {
        return tool.detail ? `${tool.name}: ${tool.detail}` : String(tool.name ?? '');
      }
      return String(tool ?? '');
    };
    const toolParts = (tool) => {
      if (tool && typeof tool === 'object') {
        return { name: String(tool.name ?? 'tool'), detail: String(tool.detail ?? ''), args: tool.args };
      }
      const text = String(tool ?? '');
      const at = text.indexOf(': ');
      return at > 0 ? { name: text.slice(0, at), detail: text.slice(at + 2) } : { name: 'tool', detail: text };
    };

    /** Pull a checklist out of a TodoWrite / plan-style tool call, if it is one. */
    const TODO_TOOL = /todo|update_plan|plan\b/i;
    const parseTodos = (tool) => {
      if (!tool || !TODO_TOOL.test(tool.name || '')) return null;
      let parsed = null;
      for (const raw of [tool.args, tool.detail]) {
        if (!raw || typeof raw !== 'string') continue;
        try { parsed = JSON.parse(raw); break } catch { /* not json */ }
      }
      if (!parsed || typeof parsed !== 'object') return null;
      const list = parsed.todos ?? parsed.items ?? parsed.plan ?? parsed.steps ?? parsed.tasks;
      if (!Array.isArray(list) || list.length === 0) return null;
      return list.map((entry) => (typeof entry === 'string'
        ? { content: entry, status: 'pending' }
        : {
          content: String(entry.content ?? entry.step ?? entry.title ?? entry.text ?? ''),
          status: String(entry.status ?? entry.state ?? 'pending'),
        })).filter((entry) => entry.content);
    };

    const TODO_MARK = {
      completed: '✓', done: '✓', in_progress: '▸', inprogress: '▸', active: '▸', pending: '○',
    };

    /** The plan the agent is working through, shown the way its own client does. */
    function TodoCard({ todos }) {
      const done = todos.filter((todo) => /completed|done/i.test(todo.status)).length;
      return h('div', { className: 'ap-todo' },
        h('div', { className: 'ap-todo-head' },
          h('span', { className: 'ap-todo-title' }, '计划'),
          h('span', { className: 'ap-todo-count' }, `${done}/${todos.length}`)),
        todos.map((todo, index) => h('div', {
          key: index,
          className: `ap-todo-item is-${/completed|done/i.test(todo.status) ? 'done'
            : /progress|active/i.test(todo.status) ? 'doing' : 'todo'}`,
        },
        h('span', { className: 'ap-todo-mark' }, TODO_MARK[String(todo.status).toLowerCase()] ?? '○'),
        h('span', { className: 'ap-todo-text' }, todo.content))));
    }

    /** A quiet glyph per tool family, the way native clients badge each call. */
    const toolGlyph = (name) => {
      const n = String(name || '').toLowerCase();
      if (/bash|shell|exec|command/.test(n)) return '›_';
      if (/read|view|cat/.test(n)) return '▤';
      if (/edit|write|patch|apply/.test(n)) return '✎';
      if (/grep|search|find|glob/.test(n)) return '⌕';
      if (/todo|plan/.test(n)) return '☑';
      if (/web|fetch|http/.test(n)) return '⇗';
      if (/task|agent/.test(n)) return '⧉';
      return '•';
    };

    /** The label of the "use whatever the config says" option. */
    const modelDefaultLabel = (models) => (models.current ? `默认（${models.current}）` : '默认');

    /** Models the CLI config names, minus the configured one (already the default). */
    const modelChoices = (models) => [...new Set((models.options || [])
      .filter((name) => name && name !== models.current))];

    /**
     * Native terminal tab: loads the vendored xterm.js once, spawns the CLI's
     * own TUI through the host PTY and pipes bytes both ways. The panel supplies
     * only the glass — every key, prompt and screen comes from the CLI itself.
     */
    let xtermLoader = null;
    const loadXterm = () => {
      if (window.Terminal) return Promise.resolve(window.Terminal);
      if (xtermLoader) return xtermLoader;
      xtermLoader = new Promise((resolve, reject) => {
        if (!document.querySelector('link[data-ap-xterm]')) {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = '/dsh-ai-panel/static?file=xterm.css';
          link.dataset.apXterm = '1';
          document.head.appendChild(link);
        }
        // The fit addon is what makes the screen actually fill the pane: without
        // it xterm keeps its default 24 rows no matter how tall the container is
        // (that was the "terminal only uses the top half" report).
        const fit = document.createElement('script');
        fit.src = '/dsh-ai-panel/static?file=addon-fit.js';
        fit.onload = () => {};
        fit.onerror = () => {};
        document.head.appendChild(fit);
        const script = document.createElement('script');
        script.src = '/dsh-ai-panel/static?file=xterm.js';
        script.onload = () => (window.Terminal ? resolve(window.Terminal) : reject(new Error('xterm 未就绪')));
        script.onerror = () => reject(new Error('xterm 下载失败'));
        document.head.appendChild(script);
      });
      return xtermLoader;
    };
    // ── Markdown 增强用的两个 vendored 库（2026-12-31，离线随包分发）───────────────
    //   KaTeX      → 数学公式（$…$ / $$…$$）
    //   highlight.js → 代码块语法高亮
    // 都是 /dsh-ai-panel/static 路由发的同源静态文件，首次需要时再加载；没加载成功
    // 就退回纯文本 / 纯 MathML，绝不阻塞消息渲染。
    let katexLoader = null;
    let hljsLoader = null;
    const loadKatex = () => {
      if (window.katex) return Promise.resolve(window.katex);
      if (katexLoader) return katexLoader;
      katexLoader = new Promise((resolve, reject) => {
        if (!document.querySelector('link[data-ap-katex]')) {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = '/dsh-ai-panel/static?file=katex/katex.css';
          link.dataset.apKatex = '1';
          document.head.appendChild(link);
        }
        const script = document.createElement('script');
        script.src = '/dsh-ai-panel/static?file=katex/katex.min.js';
        script.onload = () => (window.katex ? resolve(window.katex) : reject(new Error('katex 未就绪')));
        script.onerror = () => { katexLoader = null; reject(new Error('katex 下载失败')); };
        document.head.appendChild(script);
      }).catch(() => null);
      return katexLoader;
    };
    const loadHljs = () => {
      if (window.hljs) return Promise.resolve(window.hljs);
      if (hljsLoader) return hljsLoader;
      hljsLoader = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/dsh-ai-panel/static?file=highlight.min.js';
        script.onload = () => (window.hljs ? resolve(window.hljs) : reject(new Error('hljs 未就绪')));
        script.onerror = () => { hljsLoader = null; reject(new Error('hljs 下载失败')); };
        document.head.appendChild(script);
      }).catch(() => null);
      return hljsLoader;
    };
    // 两个库加载完就通知整个面板重画一次（渲染结果依赖它们是否就绪）。
    const MD_VENDOR = { katex: false, hljs: false, listeners: new Set() };
    const subscribeMdVendor = (fn) => { MD_VENDOR.listeners.add(fn); return () => MD_VENDOR.listeners.delete(fn); };
    const mdVendorVersion = () => (MD_VENDOR.katex ? 1 : 0) + (MD_VENDOR.hljs ? 2 : 0);
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      // 页面空闲时预加载（不挡首屏渲染）
      const preload = () => {
        void loadKatex().then((k) => {
          if (!k) return;
          MD_VENDOR.katex = true;
          markdownCache.clear(); // 已经按「没有公式支持」渲染过的消息要重算
          for (const fn of MD_VENDOR.listeners) { try { fn(); } catch { /* ignore */ } }
        });
        void loadHljs().then((h) => {
          if (!h) return;
          MD_VENDOR.hljs = true;
          markdownCache.clear();
          for (const fn of MD_VENDOR.listeners) { try { fn(); } catch { /* ignore */ } }
        });
      };
      if (document.readyState === 'complete') setTimeout(preload, 800);
      else document.addEventListener('DOMContentLoaded', () => setTimeout(preload, 800), { once: true });
    }

    const toB64 = (text) => btoa(unescape(encodeURIComponent(text)));

    /* 终端 TUI 一旦切到备用屏（`?1049h`），xterm 的滚动缓冲就不再生效 ——
       这是终端本身的行为，不是面板的 bug。为了还能往回看，面板同时在
       客户端留一份**去掉转义序列的纯文本**（上限 40000 字符），用「回看」
       切过去就是可自由滚动的日志。 */
    const stripAnsi = (text) => String(text)
      .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
      .replace(/\u001b[PX^_][^\u001b]*\u001b\\/g, '')
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      .replace(/\u001b[()*+][A-Za-z0-9]/g, '')
      .replace(/\u001b[=>]/g, '');

    function PtyTerminal({ cli, session, model, thinking }) {
      const store = STORES[cli];
      const hostRef = React.useRef(null);
      const [status, setStatus] = React.useState('连接中…');
      const [logOpen, setLogOpen] = React.useState(false);
      const [logText, setLogText] = React.useState('');
      const [ptyId, setPtyId] = React.useState(null);
      const codexSidRef = React.useRef(null);
      const logRef = React.useRef({ raw: '', text: '' });
      React.useEffect(() => {
        let term = null;
        let source = null;
        let id = null;
        setPtyId(null);
        codexSidRef.current = null;
        let disposed = false;
        let observer = null;
        // Telemetry: the pane reports its own state to the host so a stuck
        // "连接中…" can be diagnosed from numbers instead of a screenshot.
        let frames = 0;
        const report = (patch) => fetch('/dsh-ai-panel/term-geom', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cli, session: session || '', frames, ...patch }),
        }).catch(() => {});
        (async () => {
          try {
            const Terminal = await loadXterm();
            if (disposed || !hostRef.current) return;
            term = new Terminal({
              cursorBlink: true,
              fontSize: 12.5,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              scrollback: 5000,
              theme: {
                background: '#0e1015', foreground: '#ededed', cursor: '#ededed',
                selectionBackground: 'rgba(237,237,237,.35)',
              },
            });
            term.open(hostRef.current);
            report({ stage: 'opened', cols: term.cols, rows: term.rows });
            // Size the screen to the pane before the PTY starts, then keep it
            // fitted on every resize (panel width drag, details rail toggle,
            // window resize). Both halves of the loop must move together: the
            // renderer (term.resize) and the CLI (pty-resize), or the TUI draws
            // a screen the real pty does not have.
            let fitAddon = null;
            if (window.FitAddon && window.FitAddon.FitAddon) {
              fitAddon = new window.FitAddon.FitAddon();
              term.loadAddon(fitAddon);
              try { fitAddon.fit(); } catch { /* container not measured yet */ }
            }
            const cols = Math.max(40, term.cols || Math.floor((hostRef.current.clientWidth || 800) / 7.6));
            const rows = Math.max(10, term.rows || Math.floor((hostRef.current.clientHeight || 400) / 17));
            term.onData((data) => {
              if (!id) return;
              fetch('/dsh-ai-panel/pty-input', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ id, b64: toB64(data) }),
              }).catch(() => {});
            });
            source = new EventSource(`/dsh-ai-panel/pty?cli=${encodeURIComponent(cli)}&cols=${cols}&rows=${rows}${session ? `&session=${encodeURIComponent(session)}` : ''}${model ? `&model=${encodeURIComponent(model)}` : ''}${thinking ? `&thinking=${encodeURIComponent(thinking)}` : ''}`);
            source.onmessage = (event) => {
              let payload;
              try { payload = JSON.parse(event.data); } catch { return; }
              if (payload.id) id = payload.id;
              if (payload.kind === 'data' && payload.b64) {
                const bytes = Uint8Array.from(atob(payload.b64), (c) => c.charCodeAt(0));
                term.write(bytes);
                const decoded = { text: new TextDecoder().decode(bytes) };
                frames += 1;
                if (frames === 1 || frames === 5) report({ stage: 'streaming', rows: term.rows, cols: term.cols });
                // 同时攒一份纯文本回看（TUI 用备用屏时 xterm 的缓冲不生效）
                {
                  const chunk = String(decoded.text ?? '');
                  logRef.current.raw = `${logRef.current.raw}${chunk}`.slice(-60000);
                  const text = stripAnsi(logRef.current.raw).replace(/\r/g, '')
                    .split('\n').map((line) => line.replace(/[ \t]+\n$/g, ''))
                    .join('\n');
                  logRef.current.text = text.slice(-40000);
                  setLogText(logRef.current.text);
                }
                setStatus((now) => (now === '运行中' ? now : '运行中'));
              } else if (payload.kind === 'started') {
                if (payload.id) setPtyId(payload.id);
                report({ stage: 'started' });
              } else if (payload.kind === 'info') {
                report({ stage: 'info', text: payload.text });
                setStatus(payload.text || '');
              } else if (payload.kind === 'exit') {
                report({ stage: 'exit', code: payload.code });
                setStatus(payload.code
                  ? `已退出（${payload.code}）：若是刚重载过插件或按过停止，重开这个页签即可`
                  : '已退出（正常结束）');
              } else if (payload.kind === 'error') {
                report({ stage: 'error', text: payload.error });
                setStatus(payload.error);
              }
            };
            source.onerror = () => {
              report({ stage: 'sse-error', readyState: source ? source.readyState : null });
              setStatus('连接中断');
            };
            // A resize must reach both sides: the renderer redraws, the CLI
            // re-lays-out its TUI. Only then does the whole pane get used.
            const refit = () => {
              if (disposed || !hostRef.current) return;
              if (fitAddon) {
                try { fitAddon.fit(); } catch { return; }
              }
              if (!id) return;
              fetch('/dsh-ai-panel/pty-resize', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ id, cols: term.cols, rows: term.rows }),
              }).catch(() => {});
            };
            observer = new window.ResizeObserver(refit);
            observer.observe(hostRef.current);
            // Retry the fit a few times: the first one runs before the browser
            // has finished laying the pane out (the body was just hidden), so
            // it can compute a screen much shorter than the box — that is what
            // "the terminal only fills the top half" looks like.
            [0, 60, 200, 600, 1200].forEach((delay) => setTimeout(refit, delay));
            // Report the measured geometry back to the host so a wrong pane can
            // be diagnosed from numbers instead of a screenshot.
            setTimeout(() => {
              const host = hostRef.current;
              if (!host || disposed) return;
              const wrap = host.closest('.ap-body-wrap');
              const pane = host.closest('.ap-term');
              fetch('/dsh-ai-panel/term-geom', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  cli,
                  wrapH: wrap ? wrap.getBoundingClientRect().height : null,
                  paneH: pane ? pane.getBoundingClientRect().height : null,
                  hostH: host.getBoundingClientRect().height,
                  hostW: host.getBoundingClientRect().width,
                  rows: term.rows,
                  cols: term.cols,
                  winH: window.innerHeight,
                }),
              }).catch(() => {});
            }, 1500);
            // If nothing paints for a while, say so instead of leaving the user
            // on an eternal "连接中…": some TUIs only redraw on first keystroke.
            setTimeout(() => {
              if (disposed || frames > 0) return;
              report({ stage: 'silent' });
              setStatus('已连上但没有输出（按一下回车试试）');
            }, 8000);
          } catch (error) {
            setStatus(String((error && error.message) || error));
          }
        })();
        return () => {
          disposed = true;
          try { if (observer) observer.disconnect(); } catch { /* already gone */ }
          try { if (source) source.close(); } catch { /* closed */ }
          if (id) {
            fetch('/dsh-ai-panel/pty-close', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id }),
            }).catch(() => {});
          }
          try { if (term) term.dispose(); } catch { /* disposed */ }
        };
      }, [cli, session, model, thinking]);
      return h('div', { className: 'ap-term' },
        h('div', { className: 'ap-term-bar' },
          h('span', { className: 'ap-term-dot' }),
          h('span', null, `${label(cli)} 原生终端 · ${status}`),
          h('span', { className: 'ap-spacer' }),
          h('button', {
            type: 'button',
            className: `ap-chip${logOpen ? ' is-on' : ''}`,
            title: 'TUI 用备用屏时鼠标滚不动，这里是可以自由滚动的纯文本回看',
            onClick: () => setLogOpen((value) => !value),
          }, logOpen ? '回到终端' : '回看'),
          (() => {
              const canSync = (cli === 'claude' && Boolean(session)) || (cli === 'codex' && Boolean(ptyId));
              return h('button', {
                type: 'button',
                className: 'ap-chip',
                title: cli === 'claude'
                  ? '把终端里这段会话的最新对话同步进上面的聊天（终端与聊天是同一个 CLI 会话）'
                  : cli === 'codex'
                    ? '把终端里这条 codex 会话的最新对话同步进上面的聊天（终端页签打开的已经是同一个会话，这里用于刷新补齐）'
                    : '这个 agent 的转写格式还没适配，暂时只能同步 claude / codex',
                disabled: !canSync,
                onClick: async () => {
                  try {
                    const query = cli === 'codex'
                      ? (codexSidRef.current
                        ? `cli=codex&id=${encodeURIComponent(codexSidRef.current)}`
                        : (session
                          ? `cli=codex&id=${encodeURIComponent(session)}`
                          : `cli=codex&pty=${encodeURIComponent(ptyId)}`))
                      : `cli=${encodeURIComponent(cli)}&id=${encodeURIComponent(session)}`;
                    const response = await fetch(`/dsh-ai-panel/session?${query}`);
                    const data = await response.json();
                    if (!data.ok) { setStatus(data.error || '同步失败'); return; }
                    if (cli === 'codex' && data.id) codexSidRef.current = data.id;
                    const incoming = (data.messages || [])
                      .filter((message) => message && ((message.text || '').trim() || (message.thinking || '').trim() || (message.tools || []).length))
                      .map((message) => ({
                        role: message.role === 'user' ? 'user' : 'assistant',
                        text: message.text || '',
                        ...(message.thinking ? { thinking: message.thinking } : {}),
                        ...(Array.isArray(message.tools) && message.tools.length ? { tools: message.tools } : {}),
                        done: true,
                        fromTerminal: true,
                      }));
                    if (!incoming.length) { setStatus('终端会话里还没有可同步的对话'); return; }
                    let added = 0;
                    // ★ 2026-12-30 统帅反馈「同步后新消息跑到前面去了」：
                    //   ① 同步进来的消息以前没有 id/ts ⇒ 每次上传都被服务端造新 id、堆重复，
                    //      还把气泡顶到最前面。现在带内容指纹 id + 此刻的时间；
                    //   ② 配对的 user/assistant 按原文对齐，不再只比前 80 个字。
                    const keyed = incoming.map((message) => {
                      const withMeta = { ...message, origin: 'desktop' };
                      return { ...withMeta, id: messageContentId(withMeta) };
                    });
                    store.patchThread((thread) => {
                      const seen = new Set(thread.messages.map((message) => `${message.role}:${(message.text || '').trim()}`));
                      const fresh = keyed.filter((message) => {
                        const key = `${message.role}:${(message.text || '').trim()}`;
                        if (seen.has(key)) return false;
                        seen.add(key);
                        return true;
                      });
                      added = fresh.length;
                      // 同步进来的消息统一按「现在」的时间戳落在最后，不再排到历史前面。
                      const lastTs = Number(thread.messages[thread.messages.length - 1]?.ts) || 0;
                      const startTs = Math.max(Date.now(), lastTs + 1);
                      const fixed = fresh.map((message, index) => ({ ...message, ts: startTs + index }));
                      return fresh.length ? { ...thread, messages: [...thread.messages, ...fixed] } : thread;
                    });
                    // 同步完滚到底：统帅要看到的是「刚同步进来的对话」，不是停在上面的旧位置。
                    setTimeout(() => {
                      try {
                        const node = document.querySelector('.ap-body');
                        if (node) node.scrollTop = node.scrollHeight;
                      } catch { /* not mounted */ }
                    }, 80);
                    setStatus(added
                      ? `已把终端里 ${added} 条新对话同步过来（共 ${incoming.length} 条）`
                      : '没有新对话（终端里的内容已经同步过了）');
                  } catch (error) {
                    setStatus(`同步失败：${String((error && error.message) || error)}`);
                  }
                },
              }, '同步到对话');
            })(),
          h('button', {
            type: 'button',
            className: 'ap-chip',
            title: '把这段终端文本复制出来',
            onClick: () => {
              const text = logRef.current.text;
              if (!text) return;
              if (navigator.clipboard?.writeText) { void navigator.clipboard.writeText(text); return; }
              const area = document.createElement('textarea');
              area.value = text;
              document.body.appendChild(area);
              area.select();
              try { document.execCommand('copy') } catch { /* ignore */ }
              area.remove();
            },
          }, '复制')),
        // ★ 终端容器必须一直挂着（display:none 可以），否则 xterm 的 DOM 被卸载，
        //   切回来就变成一个空白的终端实例。
        h('div', { className: 'ap-term-host', ref: hostRef, style: logOpen ? { display: 'none' } : undefined }),
        logOpen
          ? h('div', { className: 'ap-term-log' }, logText || '（还没有输出）')
          : null);
    }

    /**
     * Everything the CLI did on the way to the answer — tool calls, thinking,
     * edits — folded into one row. The answer itself stays outside: this is
     * process, the user reads the result.
     */
    function ActivityBlock({ message, live }) {
      const [open, setOpen] = React.useState(false);
      const tools = (message.tools || []).map(toolParts);
      const diffs = message.diffs || [];
      const todos = tools.map(parseTodos).filter(Boolean).pop() || null;
      if (tools.length === 0 && diffs.length === 0 && !todos) return null;

      const summary = [];
      if (tools.length) {
        // Name the work the way the host UI does ("Bash ×3 · Read ×2"), capped
        // so a long run still fits on one line.
        const counts = new Map();
        for (const tool of tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
        const named = [...counts.entries()].slice(0, 3)
          .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name));
        if (counts.size > 3) named.push('…');
        summary.push(named.join(' · '));
      }
      if (diffs.length) summary.push(`${diffs.length} 处改动`);
      const latest = tools[tools.length - 1];

      return h('div', null,
      todos ? h(TodoCard, { todos }) : null,
      h('div', { className: 'ap-act' },
      h('button', {
        type: 'button',
        className: `ap-act-head${open ? ' is-open' : ''}`,
        onClick: () => setOpen(!open),
        'aria-expanded': open,
        title: open ? '收起过程' : '展开过程（工具调用 / 思考 / 改动）',
      },
      h('span', { className: 'ap-act-chevron' }, open ? '▾' : '▸'),
      h('span', { className: 'ap-act-summary' }, summary.join(' · ')),
      live && latest
        ? h('span', { className: 'ap-act-live' }, `${latest.name}${latest.detail ? ` · ${latest.detail}` : ''}`)
        : null),
      open
        ? h('div', { className: 'ap-act-body' },
          tools.length
            ? h('div', { className: 'ap-act-tools' },
              tools.map((tool, index) => h('div', { key: index, className: 'ap-tool-row' },
                h('span', { className: 'ap-tool-glyph' }, toolGlyph(tool.name)),
                h('span', { className: 'ap-tool-name' }, tool.name),
                h('span', { className: 'ap-tool-detail' }, tool.detail || '（无参数）'))))
            : null,
          diffs.length
            ? h('div', { className: 'ap-diffs' },
              diffs.map((diff, index) => h(DiffBlock, { key: index, diff })))
            : null)
        : null));
    }

    /**
     * A real permission gate: the CLI is not guessing, it is waiting. Pending
     * cards carry the two buttons; answered ones collapse to one line of verdict.
     */
    function ApprovalCard({ item, onDecide }) {
      const decided = item.decided;
      if (decided) {
        const verdict = decided === 'allow' ? '已允许' : decided === 'timeout' ? '超时未回应（按拒绝）' : '已拒绝';
        return h('div', { className: `ap-approval is-${decided}` },
          h('span', { className: 'ap-approval-mark' }, decided === 'allow' ? '✓' : '✕'),
          h('span', { className: 'ap-approval-detail' }, item.detail),
          h('span', { className: 'ap-approval-state' }, verdict));
      }
      return h('div', { className: 'ap-approval is-pending' },
        h('div', { className: 'ap-approval-head' },
          h('span', { className: 'ap-approval-mark' }, '?'),
          h('span', { className: 'ap-approval-title' }, `${item.tool} 请求执行`)),
        h('div', { className: 'ap-approval-detail' }, item.detail),
        item.args
          ? h('details', { className: 'ap-approval-args' },
            h('summary', null, '完整参数'),
            h('pre', null, item.args))
          : null,
        h('div', { className: 'ap-approval-actions' },
          h('button', {
            type: 'button', className: 'ap-approval-btn is-allow', onClick: () => onDecide(item.id, true),
          }, '允许'),
          h('button', {
            type: 'button', className: 'ap-approval-btn is-deny', onClick: () => onDecide(item.id, false),
          }, '拒绝')));
    }

    /**
     * Reasoning, on demand. Closed by default (the answer is what you read),
     * one click to read how it got there — including while it is still running,
     * where the header carries the live signal instead of a bare "…".
     */
    function ThinkBlock({ text, live }) {
      const [open, setOpen] = React.useState(false);
      const value = String(text || '');
      if (!value && !live) return null;
      const chars = value.replace(/\s+/g, '').length;
      const head = !value
        ? '正在思考…'
        : live ? `思考中 · ${chars} 字` : `思考过程 · ${chars} 字`;
      return h('div', { className: 'ap-think-block' },
        h('button', {
          type: 'button',
          className: `ap-think-head${open ? ' is-open' : ''}`,
          onClick: () => setOpen(!open),
          'aria-expanded': open,
          title: open ? '收起思考过程' : '展开思考过程',
        },
        h('span', { className: 'ap-think-chevron' }, open ? '▾' : '▸'),
        h('span', null, head),
        live ? h('span', { className: 'ap-think-live' }, '· · ·') : null),
        open && value ? h('div', { className: 'ap-think-body' }, value) : null);
    }

    // ── Minimal Markdown ────────────────────────────────────────────────────
    // Both CLIs answer in Markdown (tables, code fences, lists). Dumped as raw
    // text a table is unreadable, and a Client plugin may not import Harness or
    // third-party packages, so this is a small self-contained block parser.
    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    const RULE = '1px solid var(--dsw-border, rgba(237,237,237,0.28))';
    const FAINT = 'var(--dsw-text-muted, #8e8e93)';

    /** 复制文本兜底：局域网 HTTP 不是安全上下文，navigator.clipboard 往往不存在，退回 execCommand。 */
    const fallbackCopyText = (value) => {
      try {
        const area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
      } catch { return false; }
    };
    const copyText = (text) => {
      const value = String(text ?? '');
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          return navigator.clipboard.writeText(value).then(() => true, () => fallbackCopyText(value));
        }
      } catch { /* 退回 execCommand */ }
      return Promise.resolve(fallbackCopyText(value));
    };

/**
 * Per-turn actions are icon-only and muted, the way the harness's own turn
 * actions look: they sit right under the answer, so anything coloured or
 * wordy competes with the text the user is actually reading.
 */
const TURN_ACTION_ICONS = {
  retry: [
    h('path', { key: 'a', d: 'M21 12a9 9 0 1 1-3-6.7' }),
    h('path', { key: 'b', d: 'M21 3v6h-6' }),
  ],
  fork: [
    h('path', { key: 'a', d: 'M6 3v18' }),
    h('path', { key: 'b', d: 'M6 9h6a4 4 0 0 1 4 4v6' }),
    h('circle', { key: 'c', cx: 6, cy: 21, r: 1.6 }),
    h('circle', { key: 'd', cx: 16, cy: 19, r: 1.6 }),
  ],
  copy: [
    h('rect', { key: 'a', x: 9, y: 9, width: 12, height: 12, rx: 2 }),
    h('path', { key: 'b', d: 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1' }),
  ],
}

function turnActionIcon(name) {
  return h('svg', {
    viewBox: '0 0 24 24',
    width: 15,
    height: 15,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }, TURN_ACTION_ICONS[name])
}

/**
 * Row icons of the composer's 「＋」 menu: the same quiet line style as the
 * turn actions, one glyph per kind of thing the menu can do.
 */
const MENU_ICONS = {
  image: [
    h('rect', { key: 'a', x: 3, y: 4.5, width: 18, height: 15, rx: 2.5 }),
    h('circle', { key: 'b', cx: 8.5, cy: 9.5, r: 1.6 }),
    h('path', { key: 'c', d: 'M21 15.5l-4.6-4.6L6.5 20' }),
  ],
  box: [
    h('path', { key: 'a', d: 'M21 8l-9-5-9 5v8l9 5 9-5V8z' }),
    h('path', { key: 'b', d: 'M3.4 8L12 12.8 20.6 8' }),
    h('path', { key: 'c', d: 'M12 12.8V21' }),
  ],
  compact: [
    h('path', { key: 'a', d: 'M4 9h16M4 15h16' }),
    h('path', { key: 'b', d: 'M9 4l3 3 3-3' }),
    h('path', { key: 'c', d: 'M9 20l3-3 3 3' }),
  ],
  stop: [
    h('rect', { key: 'a', x: 6.5, y: 6.5, width: 11, height: 11, rx: 2 }),
  ],
  cost: [
    h('circle', { key: 'a', cx: 12, cy: 12, r: 9 }),
    h('path', { key: 'b', d: 'M15 9.2c-.4-.9-1.5-1.5-3-1.5-1.7 0-3 .8-3 2s1.2 1.8 3 2.1 3 .9 3 2.2-1.3 2-3 2c-1.6 0-2.8-.7-3.1-1.8' }),
    h('path', { key: 'c', d: 'M12 6v12' }),
  ],
  help: [
    h('circle', { key: 'a', cx: 12, cy: 12, r: 9 }),
    h('path', { key: 'b', d: 'M9.6 9.3a2.5 2.5 0 1 1 3.6 2.3c-.7.4-1.2 1-1.2 1.9' }),
    h('path', { key: 'c', d: 'M12 17h.01' }),
  ],
  new: [
    h('path', { key: 'a', d: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H12l-4.5 4v-4H5.5A1.5 1.5 0 0 1 4 14.5z' }),
    h('path', { key: 'b', d: 'M12 7.5v5M9.5 10h5' }),
  ],
  history: [
    h('circle', { key: 'a', cx: 12, cy: 12, r: 9 }),
    h('path', { key: 'b', d: 'M12 7v5l3.2 2' }),
  ],
  export: [
    h('path', { key: 'a', d: 'M12 4v11' }),
    h('path', { key: 'b', d: 'M7.5 11l4.5 4.5 4.5-4.5' }),
    h('path', { key: 'c', d: 'M5 19.5h14' }),
  ],
}

function menuIcon(name) {
  return h('svg', {
    viewBox: '0 0 24 24',
    width: 16,
    height: 16,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }, MENU_ICONS[name] || [])
}

    // ── 数学公式（KaTeX）──────────────────────────────────────────────────────
    // 只在明确成对时才当公式：$…$ 行内、$$…$$ 块级。
    // 规则（同 pandoc）：开 $ 后不能是空白，闭 $ 前不能是空白、闭 $ 后不能紧跟数字
    // （这样 "$5 和 $10" 这种金额不会被吞成公式）。KaTeX 没加载好就原样显示。
    const mdMathHtml = (tex, displayMode) => {
      const katex = window.katex;
      if (!katex || typeof katex.renderToString !== 'function') return null;
      try {
        return katex.renderToString(String(tex), { displayMode, throwOnError: false, strict: 'ignore', trust: false });
      } catch { return null; }
    };
    /** 找行内 $…$ 的闭合位置。找不到返回 -1。 */
    function findInlineMathClose(text, from) {
      let i = from;
      while (i < text.length) {
        const ch = text[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === '\n') return -1;           // 行内公式不跨行
        if (ch === '$') {
          const before = text[i - 1];
          const after = text[i + 1];
          if (before && !/\s/.test(before) && !(after && /[0-9]/.test(after))) return i;
        }
        i += 1;
      }
      return -1;
    }

    /** 代码块：右上角带「复制」，比手动拖选整段代码方便。 */
    function CodeBlock({ text, lang }) {
      const [note, setNote] = React.useState('');
      // ★ 2026-12-31：语法高亮（highlight.js，离线 vendored）。没就绪 / 语言不认识
      //   就退回纯文本；高亮出来的 HTML 是 hljs 自己转义生成的，不含用户原始标签。
      const hljsVersion = React.useSyncExternalStore(subscribeMdVendor, mdVendorVersion, mdVendorVersion);
      const highlighted = React.useMemo(() => {
        const hljs = window.hljs;
        if (!hljs || typeof hljs.highlight !== 'function') return null;
        const language = String(lang || '').trim().split(/\s+/)[0].toLowerCase();
        const registered = language && (hljs.getLanguage ? hljs.getLanguage(language) : null);
        try {
          if (registered) return hljs.highlight(text, { language, ignoreIllegals: true }).value;
          return hljs.highlightAuto(text).value;
        } catch { return null; }
      }, [text, lang, hljsVersion]);
      const timerRef = React.useRef(null);
      React.useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
      const copy = (event) => {
        if (event) event.stopPropagation();
        const done = (message) => {
          setNote(message);
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => setNote(''), 1600);
        };
        try {
          copyText(text).then((ok) => done(ok ? '已复制' : '复制失败'));
        } catch { done('复制失败'); }
      };
      return h('div', { className: 'ap-code' },
        lang ? h('div', { className: 'ap-code-lang' }, lang) : null,
        h('button', {
          type: 'button',
          className: `ap-code-copy${note === '已复制' ? ' is-done' : ''}`,
          onClick: copy,
          title: '复制这段代码',
          'aria-label': '复制代码',
        }, note || '复制'),
        h('pre', {
          style: {
            padding: '8px 10px', borderRadius: '6px', overflowX: 'auto',
            background: 'rgba(237,237,237,0.14)', border: RULE,
            fontFamily: MONO, fontSize: '12px', lineHeight: '18px',
          },
        }, highlighted !== null
          ? h('code', {
            className: 'hljs',
            style: { fontFamily: 'inherit' },
            dangerouslySetInnerHTML: { __html: highlighted },
          })
          : h('code', { style: { fontFamily: 'inherit' } }, text)));
    }

    // ── Markdown 渲染器（2026-12-31 重写：补齐 CLI 输出常见的写法）─────────────────
    const INLINE_LIMIT = 100000;

    const MD_ENTITIES = {
      amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
      copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
      laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
      times: '×', divide: '÷', plusmn: '±', deg: '°', middot: '·', bull: '•',
      larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', check: '✓', cross: '✗',
    };
    const decodeEntities = (s) => s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, name) => {
      if (name[0] === '#') {
        const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      const hit = MD_ENTITIES[name.toLowerCase()];
      return hit !== undefined ? hit : whole;
    });

    const MD_INLINE_TAGS = {
      b: 'strong', strong: 'strong', i: 'em', em: 'em', u: 'u', s: 's', strike: 's', del: 's',
      ins: 'u', mark: 'mark', sup: 'sup', sub: 'sub', small: 'small', kbd: 'kbd', code: 'code',
    };
    const MD_ESCAPABLE = '\\`*_{}[]()#+-.!|~<>"\'$';
    const mdSafeHref = (raw) => {
      const href = String(raw || '').trim();
      if (/^(https?:|mailto:|tel:|data:image\/|\/|\.{0,2}\/|#)/i.test(href)) return href;
      return '';
    };

    /** 找强调闭合位置（*斜体* 的结尾）。内容不能以空白开头/结尾。找不到返回 -1。 */
    function findEmphasisClose(text, from, delim) {
      let idx = from;
      while (idx < text.length) {
        const hit = text.indexOf(delim, idx);
        if (hit < 0) return -1;
        if (hit > 0 && text[hit - 1] === '\\') { idx = hit + 1; continue; }
        const content = text.slice(from, hit);
        if (content && !/^\s/.test(content) && !/\s$/.test(content)) return hit;
        idx = hit + 1;
      }
      return -1;
    }

    /** 读一个括起来的链接目标：start 指向 '(' 之后。支持平衡圆括号、<url>、可选标题。 */
    function readLinkTarget(text, start) {
      let i = start;
      while (i < text.length && /\s/.test(text[i])) i += 1;
      let href = '';
      if (text[i] === '<') {
        const close = text.indexOf('>', i + 1);
        if (close < 0) return null;
        href = text.slice(i + 1, close);
        i = close + 1;
      } else {
        let depth = 0;
        const begin = i;
        for (; i < text.length; i += 1) {
          const ch = text[i];
          if (ch === '\\') { i += 1; continue; }
          if (ch === '(') { depth += 1; continue; }
          if (ch === ')') { if (depth === 0) break; depth -= 1; continue; }
          if (/\s/.test(ch) && depth === 0) break;
        }
        href = text.slice(begin, i).replace(/\\([()])/g, '$1');
      }
      while (i < text.length && /\s/.test(text[i])) i += 1;
      let title = '';
      if (text[i] === '"' || text[i] === "'" || text[i] === '(') {
        const quote = text[i] === '(' ? ')' : text[i];
        const close = text.indexOf(quote, i + 1);
        if (close > 0) { title = text.slice(i + 1, close); i = close + 1; }
      }
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (text[i] !== ')') return null;
      return { href, title, end: i };
    }

    /** 行内渲染：返回节点数组。ctx 带引用链接表 refs 与脚注 footnotes。 */
    function renderInline(text, keyBase, ctx = {}) {
      const source = String(text ?? '');
      if (source.length > INLINE_LIMIT) return [source];
      const nodes = [];
      const linkStyle = { color: 'inherit', textDecoration: 'underline', wordBreak: 'break-all' };
      const codeStyle = {
        fontFamily: MONO, fontSize: '12px', padding: '1px 4px', borderRadius: '4px',
        background: 'rgba(237,237,237,0.18)',
      };
      let i = 0;
      let k = 0;
      const key = () => `${keyBase}-i${k++}`;
      const push = (node) => { if (node !== null && node !== undefined && node !== '') nodes.push(node); };

      while (i < source.length) {
        const ch = source[i];

        // 反斜杠转义（含行尾反斜杠换行 = 硬换行）
        if (ch === '\\') {
          if (source[i + 1] === '\n') { push(h('br', { key: key() })); i += 2; continue; }
          if (i + 1 < source.length && MD_ESCAPABLE.includes(source[i + 1])) {
            push(source[i + 1]);
            i += 2;
            continue;
          }
        }

        // 换行：行尾两空格 / 反斜杠 = 硬换行，否则软换行按一个空格（同浏览器默认）
        if (ch === '\n') {
          if (/ {2,}$/.test(source.slice(Math.max(0, i - 2), i))) {
            push(h('br', { key: key() }));
          } else if (i > 0 && source[i - 1] !== ' ') {
            push(' ');
          }
          i += 1;
          continue;
        }

        // 行内代码：成串反引号配对（`` a `b` c ``）
        if (ch === '`') {
          let run = 1;
          while (source[i + run] === '`') run += 1;
          const fence = '`'.repeat(run);
          let close = i + run;
          let found = -1;
          while ((close = source.indexOf(fence, close)) >= 0) {
            const before = source[close - 1];
            const after = source[close + run];
            if (before !== '`' && after !== '`') { found = close; break; }
            close += run;
          }
          if (found >= 0) {
            let code = source.slice(i + run, found);
            if (/^ .* $/.test(code) && !/^ $/.test(code)) code = code.slice(1, -1);
            push(h('code', { key: key(), style: codeStyle }, code));
            i = found + run;
            continue;
          }
          push(fence);
          i += run;
          continue;
        }

        // 图片 ![alt](src)
        if (ch === '!' && source[i + 1] === '[') {
          const altClose = source.indexOf(']', i + 2);
          if (altClose > 0 && source[altClose + 1] === '(') {
            const target = readLinkTarget(source, altClose + 2);
            if (target) {
              const src = mdSafeHref(target.href);
              if (src) {
                push(h('img', {
                  key: key(), src, alt: source.slice(i + 2, altClose), title: target.title || undefined,
                  loading: 'lazy',
                  style: { maxWidth: '100%', borderRadius: '6px', display: 'block', margin: '4px 0' },
                }));
                i = target.end + 1;
                continue;
              }
            }
          }
          push('!');
          i += 1;
          continue;
        }

        // 脚注引用 [^1] / 链接 [文字](url) / [文字][ref] / [ref]
        if (ch === '[') {
          if (source[i + 1] === '^') {
            const close = source.indexOf(']', i + 2);
            if (close > 0) {
              const id = source.slice(i + 2, close).trim();
              const def = ctx.footnotes?.get(id);
              push(h('sup', {
                key: key(), title: def || `脚注 ${id}`,
                style: { fontSize: '11px', padding: '0 2px', color: FAINT },
              }, `[${id}]`));
              i = close + 1;
              continue;
            }
          }
          const close = source.indexOf(']', i + 1);
          if (close > 0) {
            const label = source.slice(i + 1, close);
            if (source[close + 1] === '(') {
              const target = readLinkTarget(source, close + 2);
              if (target) {
                const href = mdSafeHref(target.href);
                if (href) {
                  push(h('a', {
                    key: key(), href, title: target.title || undefined, target: '_blank', rel: 'noreferrer',
                    style: linkStyle,
                  }, renderInline(label, key(), ctx)));
                } else {
                  push(renderInline(label, key(), ctx));
                }
                i = target.end + 1;
                continue;
              }
            }
            let refId = null;
            let end = close + 1;
            if (source[close + 1] === '[') {
              const close2 = source.indexOf(']', close + 2);
              if (close2 > 0) {
                refId = source.slice(close + 2, close2) || label;
                end = close2 + 1;
              }
            } else if (ctx.refs?.has(label.trim().toLowerCase())) {
              refId = label;
            }
            if (refId !== null && ctx.refs?.has(refId.trim().toLowerCase())) {
              const def = ctx.refs.get(refId.trim().toLowerCase());
              const href = mdSafeHref(def.href);
              push(h('a', {
                key: key(), href, title: def.title || undefined, target: '_blank', rel: 'noreferrer',
                style: linkStyle,
              }, renderInline(label, key(), ctx)));
              i = end;
              continue;
            }
          }
          push('[');
          i += 1;
          continue;
        }

        // 自动链接 <https://…>、<user@host> 与行内 HTML 标签（<br>、<b>…</b> 等）
        if (ch === '<') {
          const close = source.indexOf('>', i + 1);
          if (close > i + 1 && close - i < 256) {
            const inner = source.slice(i + 1, close);
            if (/^[a-zA-Z][a-zA-Z0-9+.-]{1,20}:[^\s<>]+$/.test(inner)) {
              push(h('a', {
                key: key(), href: inner, target: '_blank', rel: 'noreferrer', style: linkStyle,
              }, inner));
              i = close + 1;
              continue;
            }
            if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(inner)) {
              push(h('a', {
                key: key(), href: `mailto:${inner}`, target: '_blank', rel: 'noreferrer', style: linkStyle,
              }, inner));
              i = close + 1;
              continue;
            }
            const tagMatch = inner.match(/^(\/?)([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*)?(\/?)$/);
            if (tagMatch) {
              const closing = tagMatch[1] === '/';
              const name = tagMatch[2].toLowerCase();
              if (name === 'br') { push(h('br', { key: key() })); i = close + 1; continue; }
              if (name === 'hr') {
                push(h('hr', { key: key(), style: { border: 'none', borderTop: RULE, margin: '10px 0' } }));
                i = close + 1;
                continue;
              }
              const mapped = MD_INLINE_TAGS[name];
              if (mapped && !closing && !tagMatch[4]) {
                const closeTag = new RegExp(`</${name}\\s*>`, 'i').exec(source.slice(close + 1));
                if (closeTag) {
                  const innerText = source.slice(close + 1, close + 1 + closeTag.index);
                  const props = { key: key() };
                  if (mapped === 'code') props.style = codeStyle;
                  push(h(mapped, props, renderInline(innerText, props.key, ctx)));
                  i = close + 1 + closeTag.index + closeTag[0].length;
                  continue;
                }
              }
            }
          }
          push('<');
          i += 1;
          continue;
        }

        // 数学公式：$…$ 行内 / $$…$$ 块级（★ 2026-12-31，KaTeX）
        if (ch === '$') {
          const display = source[i + 1] === '$';
          const delim = display ? '$$' : '$';
          const bodyStart = i + delim.length;
          // 开 $ 后不能紧跟空白（"$ 5" 不是公式）
          if (source[bodyStart] && !/\s/.test(source[bodyStart])) {
            const close = display
              ? source.indexOf('$$', bodyStart)
              : findInlineMathClose(source, bodyStart);
            if (close > bodyStart && !/\s$/.test(source.slice(bodyStart, close))) {
              const after = source[close + delim.length];
              // 闭合后不能紧跟数字（"$5 和 $10" 的第二个 $ 不是公式闭合）
              if (!(after && /[0-9]/.test(after))) {
                const html = mdMathHtml(source.slice(bodyStart, close), display);
                if (html !== null) {
                  push(h('span', {
                    key: key(),
                    className: display ? 'ap-katex ap-katex-block' : 'ap-katex',
                    style: display ? { display: 'block', overflowX: 'auto', margin: '6px 0' } : undefined,
                    dangerouslySetInnerHTML: { __html: html },
                  }));
                  i = close + delim.length;
                  continue;
                }
              }
            }
          }
          // 不是公式：原样输出整段 $ 串
          let run = 1;
          while (source[i + run] === '$') run += 1;
          push(source.slice(i, i + run));
          i += run;
          continue;
        }

        // 强调：**粗**、__粗__、~~删~~、*斜*、_斜_（_ 要词边界，避免 some_var_name 与 2 * 3 * 4）
        if (ch === '*' || ch === '_' || ch === '~') {
          let run = 1;
          while (source[i + run] === ch) run += 1;
          const delim = ch.repeat(run >= 2 ? 2 : 1);
          const before = i > 0 ? source[i - 1] : ' ';
          const wordOk = ch !== '_' || !/[A-Za-z0-9_]/.test(before);
          // `*` 后面紧跟空白 / 逗号的不是强调（如 2 * 3 * 4）
          const next = source[i + delim.length] || '';
          const openOk = wordOk && next && !/\s/.test(next) && !(ch === '~' && delim.length === 1);
          if (openOk) {
            const closeAt = findEmphasisClose(source, i + delim.length, delim);
            if (closeAt > i + delim.length) {
              const afterClose = source[closeAt + delim.length] || ' ';
              const closeOk = ch !== '_' || !/[A-Za-z0-9_]/.test(afterClose);
              if (closeOk) {
                const tag = delim.length === 2 ? (ch === '~' ? 's' : 'strong') : (ch === '~' ? 's' : 'em');
                push(h(tag, { key: key() }, renderInline(source.slice(i + delim.length, closeAt), key(), ctx)));
                i = closeAt + delim.length;
                continue;
              }
            }
          }
          push(ch.repeat(run));
          i += run;
          continue;
        }

        // HTML 实体
        if (ch === '&') {
          const m = /^&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/.exec(source.slice(i, i + 14));
          if (m) {
            push(decodeEntities(m[0]));
            i += m[0].length;
            continue;
          }
          push('&');
          i += 1;
          continue;
        }

        // 裸 URL
        if ((ch === 'h' || ch === 'H') && /^https?:\/\/[^\s<>"']+/i.test(source.slice(i))) {
          const m = /^https?:\/\/[^\s<>"'）)】》，。；、]+/i.exec(source.slice(i));
          let url = m ? m[0] : '';
          const tail = url.match(/[.,;:!?。，；：！？]+$/);
          if (tail) url = url.slice(0, -tail[0].length);
          push(h('a', { key: key(), href: url, target: '_blank', rel: 'noreferrer', style: linkStyle }, url));
          i += url.length;
          continue;
        }

        // 普通字符：一次吞到下一个特殊字符
        let j = i + 1;
        while (j < source.length) {
          const c = source[j];
          if ('\\`![]<*_~&$\n'.includes(c)) break;
          if ((c === 'h' || c === 'H') && /^https?:\/\//i.test(source.slice(j))) break;
          j += 1;
        }
        push(source.slice(i, j));
        i = j;
      }
      return nodes;
    }


    /** 表格：按未转义、且不在行内代码里的 | 切分。 */
    function splitTableRow(line) {
      const text = String(line).trim().replace(/^\|/, '').replace(/\|$/, '');
      const cells = [];
      let cur = '';
      let inCode = false;
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === '\\' && text[i + 1] === '|') { cur += '|'; i += 1; continue; }
        if (ch === '`') { inCode = !inCode; cur += ch; continue; }
        if (ch === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
        cur += ch;
      }
      cells.push(cur.trim());
      return cells;
    }
    const isTableSeparator = (line) => typeof line === 'string' && /\|/.test(line)
      && /^[\s:|-]+$/.test(line) && /-/.test(line)
      && splitTableRow(line).every((cell) => /^:?-+:?$/.test(cell));
    const tableAlignsOf = (line) => splitTableRow(line).map((cell) => (/^:-+:$/.test(cell)
      ? 'center' : /-+:$/.test(cell) ? 'right' : 'left'));

    /** 把整篇文本里的引用式链接定义与脚注定义摘出来（返回清洗后的行）。 */
    function extractDefinitions(lines) {
      const refs = new Map();
      const footnotes = new Map();
      const kept = [];
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const footnote = line.match(/^\[\^([^\]\s]+)\]:\s*(.*)$/);
        if (footnote) {
          const body = [footnote[2]];
          let j = i + 1;
          while (j < lines.length && (/^\s{2,}\S/.test(lines[j]) || !lines[j].trim())) {
            if (!lines[j].trim() && !(lines[j + 1] && /^\s{2,}\S/.test(lines[j + 1]))) break;
            body.push(lines[j].trim());
            j += 1;
          }
          footnotes.set(footnote[1], body.join(' ').trim());
          i = j - 1;
          continue;
        }
        const ref = line.match(/^\s{0,3}\[([^\]^][^\]]*)\]:\s*(\S+)(?:\s+["'(]([^"')]*)["')])?\s*$/);
        if (ref) {
          refs.set(ref[1].trim().toLowerCase(), { href: ref[2].replace(/^<|>$/g, ''), title: ref[3] || '' });
          continue;
        }
        kept.push(line);
      }
      return { refs, footnotes, lines: kept };
    }

    function renderMarkdown(source) {
      const text = String(source ?? '').replace(/\r\n/g, '\n');
      // A pathological answer must never be able to wedge the renderer.
      if (text.length > 200000) {
        return [h('pre', {
          key: 'raw',
          style: { margin: 0, whiteSpace: 'pre-wrap', fontFamily: MONO, fontSize: '12px' },
        }, text.slice(0, 200000))];
      }
      const defs = extractDefinitions(text.split('\n'));
      const lines = defs.lines;
      const ctx = { refs: defs.refs, footnotes: defs.footnotes };

      const fenceOf = (line) => {
        const m = line.match(/^(\s{0,3})(`{3,}|~{3,})\s*([^`\s]*)\s*$/);
        if (!m) return null;
        return { indent: m[1].length, marker: m[2], lang: (m[3] || '').trim() };
      };
      const headingOf = (line) => {
        const atx = line.match(/^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/);
        if (atx) return { level: atx[1].length, text: atx[2] || '' };
        return null;
      };
      const isHr = (line) => /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
      const isSetext = (index) => index + 1 < lines.length && lines[index].trim()
        && /^\s{0,3}(=+|-+)\s*$/.test(lines[index + 1])
        && !headingOf(lines[index]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[index]);
      const isQuote = (line) => /^\s{0,3}>/.test(line);
      const isListItem = (line) => /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.test(line);
      const isTableAt = (index) => /\|/.test(lines[index] || '') && isTableSeparator(lines[index + 1]);
      const isIndentedCode = (line) => /^( {4}|\t)\S/.test(line);

      const startsBlock = (index) => {
        const line = lines[index];
        if (line === undefined) return true;
        if (fenceOf(line)) return true;
        if (headingOf(line)) return true;
        if (isHr(line)) return true;
        if (isQuote(line)) return true;
        if (isListItem(line)) return true;
        if (isTableAt(index)) return true;
        if (isSetext(index)) return true;
        if (/^\s*\$\$/.test(line)) return true;   // 块级数学公式打断段落
        return false;
      };

      const cellStyle = (header, align) => ({
        border: RULE, padding: '4px 8px', textAlign: align || 'left', verticalAlign: 'top',
        ...(header ? { fontWeight: 600, background: 'rgba(237,237,237,0.12)', whiteSpace: 'nowrap' } : null),
      });

      const blocks = [];
      let index = 0;
      let key = 0;
      const blockKey = () => `b${key++}`;

      while (index < lines.length) {
        if (blocks.length > 600) {
          blocks.push(h('p', { key: 'truncated', style: { margin: 0, color: FAINT } }, '…（内容过长，其余已折叠）'));
          break;
        }
        const line = lines[index];
        if (!line.trim()) { index += 1; continue; }

        // 块级数学公式：$$ … $$ （可跨行）—— ★ 2026-12-31
        if (/^\s*\$\$/.test(line)) {
          const afterOpen = line.trim().slice(2);
          const collected = [];
          let cursor = index;
          let first = true;
          let finished = false;
          while (cursor < lines.length) {
            const cur = lines[cursor];
            let rest = first ? afterOpen : cur;
            first = false;
            const closeAt = rest.indexOf('$$');
            if (closeAt >= 0) {
              collected.push(rest.slice(0, closeAt));
              cursor += 1;
              finished = true;
              break;
            }
            collected.push(rest);
            cursor += 1;
          }
          if (finished) {
            const html = mdMathHtml(collected.join('\n').trim(), true);
            if (html !== null) {
              blocks.push(h('div', {
                key: blockKey(),
                className: 'ap-katex ap-katex-block',
                style: { display: 'block', overflowX: 'auto', margin: '6px 0' },
                dangerouslySetInnerHTML: { __html: html },
              }));
              index = cursor;
              continue;
            }
          }
        }

        // 缩进代码块（4 空格 / Tab）
        if (isIndentedCode(line)) {
          const body = [];
          while (index < lines.length && (isIndentedCode(lines[index]) || !lines[index].trim())) {
            body.push(lines[index].replace(/^( {4}|\t)/, ''));
            index += 1;
          }
          while (body.length && !body[body.length - 1].trim()) body.pop();
          blocks.push(h(CodeBlock, { key: blockKey(), text: body.join('\n'), lang: '' }));
          continue;
        }

        // 围栏代码块（``` 或 ~~~，3 个以上；内容里的同种围栏按长度配对）
        const fence = fenceOf(line);
        if (fence) {
          const markerChar = fence.marker[0];
          const markerLen = fence.marker.length;
          const closeRe = new RegExp(`^\\s{0,3}${markerChar === '`' ? '`' : '~'}{${markerLen},}\\s*$`);
          const body = [];
          index += 1;
          while (index < lines.length && !closeRe.test(lines[index])) {
            body.push(fence.indent ? lines[index].replace(new RegExp(`^ {0,${fence.indent}}`), '') : lines[index]);
            index += 1;
          }
          index += 1; // 吃掉闭合行
          blocks.push(h(CodeBlock, { key: blockKey(), text: body.join('\n'), lang: fence.lang }));
          continue;
        }

        // ATX 标题
        const heading = headingOf(line);
        if (heading) {
          const level = Math.min(heading.level + 2, 6);
          blocks.push(h(`h${level}`, {
            key: blockKey(),
            style: { margin: '10px 0 6px', fontSize: level <= 3 ? '15px' : '14px', fontWeight: 700 },
          }, renderInline(heading.text, `b${key - 1}`, ctx)));
          index += 1;
          continue;
        }

        // Setext 标题（下一行 === / ---）
        if (isSetext(index)) {
          const level = /^\s{0,3}=+/.test(lines[index + 1]) ? 3 : 4;
          blocks.push(h(`h${level}`, {
            key: blockKey(),
            style: { margin: '10px 0 6px', fontSize: level <= 3 ? '15px' : '14px', fontWeight: 700 },
          }, renderInline(line.trim(), `b${key - 1}`, ctx)));
          index += 2;
          continue;
        }

        // 分隔线
        if (isHr(line)) {
          blocks.push(h('hr', { key: blockKey(), style: { border: 'none', borderTop: RULE, margin: '10px 0' } }));
          index += 1;
          continue;
        }

        // 表格
        if (isTableAt(index)) {
          const head = splitTableRow(line);
          const aligns = tableAlignsOf(lines[index + 1]);
          index += 2;
          const rows = [];
          while (index < lines.length && lines[index].trim() && /\|/.test(lines[index])) {
            rows.push(splitTableRow(lines[index]));
            index += 1;
          }
          const tableKey = blockKey();
          blocks.push(h('div', { key: tableKey, style: { overflowX: 'auto', margin: '0 0 8px' } },
            h('table', { style: { borderCollapse: 'collapse', fontSize: '12px', minWidth: '100%' } },
              h('thead', null, h('tr', null, head.map((cell, cellIndex) => h('th', {
                key: cellIndex, style: cellStyle(true, aligns[cellIndex]),
              }, renderInline(cell, `${tableKey}-h${cellIndex}`, ctx))))),
              h('tbody', null, rows.map((row, rowIndex) => h('tr', { key: rowIndex },
                row.map((cell, cellIndex) => h('td', {
                  key: cellIndex, style: cellStyle(false, aligns[cellIndex]),
                }, renderInline(cell, `${tableKey}-${rowIndex}-${cellIndex}`, ctx)))))))));
          continue;
        }

        // 引用（可嵌套）
        if (isQuote(line)) {
          const body = [];
          while (index < lines.length && isQuote(lines[index])) {
            body.push(lines[index].replace(/^\s{0,3}>\s?/, ''));
            index += 1;
          }
          blocks.push(h('blockquote', {
            key: blockKey(),
            style: { margin: '0 0 8px', paddingLeft: '10px', borderLeft: `3px solid ${FAINT}`, color: FAINT },
          }, renderMarkdown(body.join('\n'))));
          continue;
        }

        // 列表（有序 / 无序 / 嵌套 / 任务列表 / 列表内的段落与代码块）
        if (isListItem(line)) {
          const listKey = blockKey();
          const root = { children: [] };
          const stack = [{ indent: -1, node: root }];
          let ordered = null;
          while (index < lines.length) {
            const cur = lines[index];
            if (!cur.trim()) {
              // 空行之后还跟着列表项 / 缩进续行才继续
              const nxt = lines[index + 1];
              if (nxt && (isListItem(nxt) || /^\s{2,}\S/.test(nxt))) { index += 1; continue; }
              break;
            }
            const itemMatch = cur.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
            if (itemMatch) {
              const indent = itemMatch[1].length;
              const isOrdered = /^\d/.test(itemMatch[2]);
              // 同一层级上「有序 ↔ 无序」切换 = 新开一个列表
              if (ordered !== null && isOrdered !== ordered) break;
              if (ordered === null) ordered = isOrdered;
              while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
              const taskMatch = itemMatch[3].match(/^\[([ xX])\]\s*(.*)$/);
              const node = {
                ordered: isOrdered,
                text: taskMatch ? taskMatch[2] : itemMatch[3],
                indent,
                task: taskMatch ? /x/i.test(taskMatch[1]) : null,
                children: [],
              };
              stack[stack.length - 1].node.children.push(node);
              stack.push({ indent, node });
              index += 1;
              continue;
            }
            // 列表项内的续行 / 段落 / 围栏代码块（缩进属于上一项）
            const fenceIn = fenceOf(cur);
            if (fenceIn) {
              const body = [];
              const markerChar = fenceIn.marker[0];
              const markerLen = fenceIn.marker.length;
              const closeRe = new RegExp(`^\\s*${markerChar === '`' ? '`' : '~'}{${markerLen},}\\s*$`);
              index += 1;
              while (index < lines.length && !closeRe.test(lines[index])) { body.push(lines[index].trim()); index += 1; }
              index += 1;
              stack[stack.length - 1].node.extra = [
                ...(stack[stack.length - 1].node.extra || []),
                { type: 'code', lang: fenceIn.lang, text: body.join('\n') },
              ];
              continue;
            }
            if (/^\s+\S/.test(cur)) {
              const node = stack[stack.length - 1].node;
              node.extra = [...(node.extra || []), { type: 'text', text: cur.trim() }];
              index += 1;
              continue;
            }
            break;
          }
          const renderNodes = (nodes, nodeKey) => h(nodes[0]?.ordered ? 'ol' : 'ul', {
            key: nodeKey, style: { margin: '0 0 8px', paddingLeft: '20px' },
          }, nodes.map((node, nodeIndex) => h('li', {
            key: `${nodeKey}-${nodeIndex}`, style: { marginBottom: '2px' },
          },
            node.task !== null
              ? h('span', { style: { marginRight: '6px', opacity: node.task ? 1 : 0.55 } }, node.task ? '☑' : '☐')
              : null,
            renderInline(node.text, `${nodeKey}-${nodeIndex}`, ctx),
            (node.extra || []).map((part, partIndex) => (part.type === 'code'
              ? h(CodeBlock, { key: `${nodeKey}-${nodeIndex}-c${partIndex}`, text: part.text, lang: part.lang })
              : h('div', { key: `${nodeKey}-${nodeIndex}-t${partIndex}`, style: { marginTop: 2 } },
                renderInline(part.text, `${nodeKey}-${nodeIndex}-t${partIndex}`, ctx)))),
            node.children.length ? renderNodes(node.children, `${nodeKey}-${nodeIndex}-sub`) : null)));
          blocks.push(renderNodes(root.children, listKey));
          continue;
        }

        // 段落
        const paragraph = [];
        while (index < lines.length && lines[index].trim() && !(paragraph.length && startsBlock(index))) {
          paragraph.push(lines[index]);
          index += 1;
        }
        const paragraphKey = blockKey();
        blocks.push(h('p', { key: paragraphKey, style: { margin: '0 0 8px' } },
          renderInline(paragraph.join('\n'), paragraphKey, ctx)));
      }
      return blocks;
    }

    /** Render any panel failure visibly instead of a blank main area. */
    class Boundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: '' };
      }

      static getDerivedStateFromError(error) {
        return { error: String((error && error.message) || error) };
      }

      render() {
        if (this.state.error) {
          return h('div', { style: { padding: '20px', color: '#e5484d', fontSize: '13px' } },
            `AI 面板出错：${this.state.error}`);
        }
        return this.props.children;
      }
    }

    /**
     * Conversation state lives OUTSIDE the component, keyed by CLI.
     *
     * The main column is a keyed slot: switching to another panel unmounts this
     * one, so React state would be thrown away and coming back would look like
     * the chat vanished. A module-level store survives the unmount (and, through
     * localStorage, a page reload), so a conversation is never lost by navigating.
     */
    /** One conversation: `key` is panel-local, `sessionId` is the CLI's own id. */
    function newThread(sessionId = null, title = '') {
      return {
        key: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        sessionId, title, updatedAt: Date.now(), messages: [],
      };
    }
    let messageSeq = 0;
    /** 每条消息一个稳定 id：共享线程靠它去重合并（旧消息没有 id，按 legacy 规则兼容）。 */
    function makeMessageId(prefix = 'm') {
      messageSeq += 1;
      return `${prefix}-${Date.now().toString(36)}-${messageSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    }
    /**
     * ★ 2026-12-30：没有 id 的旧消息用「内容指纹」当 id（不含下标与时间）。
     * 以前服务端用「下标 + ts」造 legacy id，而上传时 ts 是 Date.now() ⇒ 每上传一次
     * 就是一条新 id，同一段对话在同一个线程里堆了几十遍（claude 线程 200 条里 156 条
     * 是重复）。指纹只由内容决定，重传多少次都是同一个 id。
     */
    function messageContentId(message) {
      // 与服务端 desktop-state.js 的 contentMessageId 同算法 + 同口径裁剪
      // （thinking 只留后 8000、tools 只留后 24 —— 上传镜像时也是这么裁的），
      // 保证同一段对话两边算出同一个 id。
      const thinking = String(message?.thinking ?? '').slice(-8000);
      const tools = Array.isArray(message?.tools) ? message.tools.slice(-24) : [];
      const text = [message?.role || '', String(message?.text ?? ''), thinking, JSON.stringify(tools)].join('|');
      let hash = 5381;
      for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
      return `hc-${hash.toString(36)}-${text.length.toString(36)}`;
    }

    /**
     * ★ pi 是唯一一个「面板自己发号」的 agent：它的 rpc 事件流不报会话 id
     * （官方 docs/json.md 事件表里没有 session 事件），而 `--session-id` 的语义是
     * 「有就续、没有就建」。所以 pi 的对话一出生就带一个面板生成的 UUID，对话轮次
     * 与终端页签从一开始就指向同一个会话 —— 否则终端只能另开一个空会话。
     */
    function newThreadFor(cli, sessionId = null, title = '') {
      const generated = () => {
        try {
          if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
        } catch { /* fall through */ }
        return `pi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      };
      return newThread(sessionId ?? (cli === 'pi' ? generated() : null), title);
    }

    function createConversationStore(cli) {
      const STORAGE_KEY = `dsh-ai-panel:${cli}`;
      const MAX_THREADS = 24;
      const MAX_MESSAGES = 200;
      const isSharedThread = (thread) => typeof thread?.key === 'string' && thread.key.startsWith('im:');
      const sharedText = (value) => (typeof value === 'string' ? value : '');
      const longerText = (left, right) => (sharedText(right).length >= sharedText(left).length ? right : left);
      const longerArray = (left, right) => {
        const a = Array.isArray(left) ? left : [];
        const b = Array.isArray(right) ? right : [];
        return b.length >= a.length ? b : a;
      };
      /**
       * 合并同一 id 的两份消息（本地 vs 服务端）。
       * 共享线程同步不能「本地 desktop 永远获胜」（那样第二个浏览器会停在旧快照，
       * 刷新后也接不回新内容）；按字段取更新的一份：文本取更长、数组取更全、done 取或。
       */
      const mergeSharedMessage = (local, server) => {
        const text = longerText(local?.text, server?.text);
        const error = sharedText(server?.error) || sharedText(local?.error);
        const thinking = sharedText(longerText(local?.thinking || '', server?.thinking || ''));
        const tools = longerArray(local?.tools, server?.tools);
        const artifacts = longerArray(local?.artifacts, server?.artifacts);
        const diffs = longerArray(local?.diffs, server?.diffs);
        const notices = longerArray(local?.notices, server?.notices);
        const approvals = longerArray(local?.approvals, server?.approvals);
        const usage = server?.usage || local?.usage || null;
        const cost = server?.cost ?? local?.cost ?? null;
        const turns = server?.turns ?? local?.turns ?? null;
        const startedAt = local?.startedAt || server?.startedAt || null;
        const endedAt = server?.endedAt || local?.endedAt || null;
        const deliveryError = sharedText(server?.deliveryError) || sharedText(local?.deliveryError);
        const proactive = Boolean(local?.proactive || server?.proactive);
        const merged = {
          ...(local || {}), ...(server || {}),
          id: server?.id || local?.id,
          role: server?.role === 'assistant' ? 'assistant' : (local?.role || server?.role),
          origin: server?.origin === 'feishu' ? 'feishu' : (local?.origin || server?.origin || 'desktop'),
          ts: local?.ts || server?.ts || Date.now(),
          text: sharedText(text),
          done: Boolean(local?.done || server?.done),
          tools,
        };
        if (error) merged.error = error; else delete merged.error;
        if (thinking) merged.thinking = thinking; else delete merged.thinking;
        if (artifacts.length) merged.artifacts = artifacts; else delete merged.artifacts;
        if (diffs.length) merged.diffs = diffs; else delete merged.diffs;
        if (notices.length) merged.notices = notices; else delete merged.notices;
        if (approvals.length) merged.approvals = approvals; else delete merged.approvals;
        if (usage) merged.usage = usage; else delete merged.usage;
        if (cost != null) merged.cost = cost; else delete merged.cost;
        if (turns != null) merged.turns = turns; else delete merged.turns;
        if (startedAt) merged.startedAt = startedAt; else delete merged.startedAt;
        if (endedAt) merged.endedAt = endedAt; else delete merged.endedAt;
        if (deliveryError) merged.deliveryError = deliveryError; else delete merged.deliveryError;
        if (proactive) merged.proactive = true; else delete merged.proactive;
        if (!local?.images?.length && server?.images?.length) merged.images = server.images;
        return merged;
      };
      /** 固定字段顺序的序列化，用来判断合并结果是否真的比本地新（避免每 2.5 秒空转重渲染）。 */
      const canonicalMessages = (list) => JSON.stringify((Array.isArray(list) ? list : []).map((m) => ({
        id: m?.id ?? '', role: m?.role ?? '', text: m?.text ?? '', origin: m?.origin ?? '', ts: m?.ts ?? 0,
        done: m?.done === true, error: m?.error ?? '', tools: m?.tools ?? [],
        thinking: m?.thinking ?? '', artifacts: m?.artifacts ?? [], diffs: m?.diffs ?? [],
        notices: m?.notices ?? [], approvals: m?.approvals ?? [],
        usage: m?.usage ?? null, cost: m?.cost ?? null, turns: m?.turns ?? null,
        steps: m?.steps ?? null, model: m?.model ?? '', sessionCost: m?.sessionCost ?? null,
        costCumulative: m?.costCumulative === true ? true : (m?.costCumulative === false ? false : null),
        startedAt: m?.startedAt ?? null, endedAt: m?.endedAt ?? null,
        deliveryError: m?.deliveryError ?? '', proactive: m?.proactive === true,
      })));
      const hydrateSharedThread = (remote) => ({
        key: remote.key,
        sessionId: remote.sessionId ?? null,
        title: remote.title || '飞书会话',
        updatedAt: remote.updatedAt || Date.now(),
        origin: 'feishu',
        feishu: remote.feishu || null,
        messages: (Array.isArray(remote.messages) ? remote.messages : []).map((message) => ({
          ...message,
          done: message.done !== false,
          tools: Array.isArray(message.tools) ? message.tools : [],
        })),
      });
      const dedupeLocalMessages = (messages) => {
        const seen = new Set();
        const out = [];
        for (const message of (Array.isArray(messages) ? messages : [])) {
          if (!message || typeof message !== 'object') continue;
          const key = [message.role || '', message.ts || '', String(message.text || '').slice(0, 2000), String(message.thinking || '').slice(0, 2000), JSON.stringify(message.tools || [])].join('|');
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(message);
        }
        return out;
      };
      /**
       * ★ 2026-12-30：旧版「同步到对话」/历史会话/压缩导入消息时没给 id（也没给 ts），
       * 服务端按「下标+ts」造 legacy id ⇒ 反复上传会无限堆重复。恢复/合并时给这类消息
       * 补一个内容指纹 id；内容完全相同的旧 legacy 消息只留第一条。
       */
      const stableMessageId = (message) => {
        if (message && typeof message.id === 'string' && message.id && !/^legacy-/.test(message.id)) return message.id;
        return messageContentId(message);
      };
      const normalizeMessages = (messages) => {
        const seen = new Set();
        const out = [];
        for (const message of (Array.isArray(messages) ? messages : [])) {
          if (!message || typeof message !== 'object') continue;
          const legacy = !message.id || /^legacy-/.test(String(message.id));
          const next = legacy ? { ...message, id: stableMessageId(message) } : message;
          if (legacy) {
            const key = [next.id, String(next.text || '').slice(0, 200), String(next.thinking || '').slice(0, 200)].join('|');
            if (seen.has(key)) continue;
            seen.add(key);
          }
          out.push(next);
        }
        return out;
      };
      const settle = (thread) => ({
        ...thread,
        messages: normalizeMessages(dedupeLocalMessages(thread.messages)).slice(-MAX_MESSAGES).map((message) => ({ ...message, done: true })),
      });
      const blank = () => {
        const thread = newThreadFor(cli);
        return { threads: [thread], activeKey: thread.key, input: '', busy: false, runningThread: null, runs: {}, model: '', permission: '', thinking: '', defaultModel: '', defaultThinking: '', queue: [] };
      };
      const restore = () => {
        try {
          const raw = window.localStorage.getItem(STORAGE_KEY);
          if (!raw) return blank();
          const saved = JSON.parse(raw);
          // Older builds stored one conversation flat; migrate it into a thread.
          if (Array.isArray(saved.messages)) {
            const thread = settle({ ...newThreadFor(cli, saved.sessionId || null), messages: saved.messages });
            return { threads: [thread], activeKey: thread.key, input: '', busy: false, runningThread: null, runs: {}, model: '', permission: '', thinking: '', defaultModel: '', defaultThinking: '', queue: [] };
          }
          const threads = (Array.isArray(saved.threads) ? saved.threads : [])
            .filter((thread) => thread && Array.isArray(thread.messages))
            .slice(0, MAX_THREADS)
            .map((thread) => settle({
              key: typeof thread.key === 'string' && thread.key ? thread.key : newThread().key,
              sessionId: thread.sessionId ?? null,
              title: thread.title ?? '',
              updatedAt: thread.updatedAt ?? Date.now(),
              messages: thread.messages,
              ...(typeof thread.origin === 'string' ? { origin: thread.origin } : {}),
              ...(thread.feishu && typeof thread.feishu === 'object' ? { feishu: thread.feishu } : {}),
            }));
          if (threads.length === 0) return blank();
          const activeKey = threads.some((thread) => thread.key === saved.activeKey)
            ? saved.activeKey : threads[0].key;
          const runningThread = typeof saved.runningThread === 'string'
            && threads.some((thread) => thread.key === saved.runningThread) ? saved.runningThread : null;
          // ★ 2026-12-31：同一席位可以多条会话同时跑 → runs 按 threadKey 记（重刷页面后
          //   真正在跑的以 /models 的 runs 数组为准，这里只留旧字段做兼容起步）。
          const runs = {};
          if (runningThread) runs[runningThread] = { turnId: null, startedAt: null };
          return {
            threads,
            activeKey,
            input: '',
            busy: false,
            runningThread,
            runs,
            model: typeof saved.model === 'string' ? saved.model : '',
            permission: typeof saved.permission === 'string' ? saved.permission : '',
            thinking: typeof saved.thinking === 'string' ? saved.thinking : '',
            defaultModel: typeof saved.defaultModel === 'string' ? saved.defaultModel : '',
            defaultThinking: typeof saved.defaultThinking === 'string' ? saved.defaultThinking : '',
            queue: Array.isArray(saved.queue) ? saved.queue.filter((item) => item && typeof item.text === 'string').slice(-20) : [],
          };
        } catch {
          return blank();
        }
      };

      const derive = (current) => {
        const active = current.threads.find((thread) => thread.key === current.activeKey) ?? current.threads[0];
        const runKeys = Object.keys(current.runs || {});
        return {
          threads: current.threads,
          activeKey: active.key,
          input: current.input,
          // busy = 这个席位有任意一条会话在跑；viewBusy 由 runs[activeKey] 判断。
          busy: runKeys.length > 0,
          runningThread: current.runningThread || runKeys[0] || null,
          runs: current.runs || {},
          model: current.model,
          permission: current.permission,
          thinking: current.thinking,
          defaultModel: current.defaultModel || '',
          defaultThinking: current.defaultThinking || '',
          queue: current.queue,
          messages: active.messages,
          sessionId: active.sessionId,
          title: active.title,
        };
      };

      let state = restore();
      let snapshot = derive(state);
      const listeners = new Set();
      // What the last write to localStorage held. The draft and the busy flag are
      // never persisted, so a change that leaves every field below untouched skips
      // the write: otherwise every keystroke re-serialised every conversation of
      // this agent, which is what made the box lag once a thread got long.
      const persisted = (current) => ({
        threads: current.threads,
        activeKey: current.activeKey,
        runningThread: current.runningThread || null,
        runs: current.runs || {},
        model: current.model,
        permission: current.permission,
        thinking: current.thinking,
        defaultModel: current.defaultModel || '',
        defaultThinking: current.defaultThinking || '',
        queue: current.queue,
      });
      // What is in storage right now is what restore() read (or a blank start), so
      // the first keystroke has nothing to write either.
      let written = persisted(state);
      let uploadTimer = null;
      let uploadRetryTimer = null;
      let applyingRemote = false;
      /** 只有「本会话真的被改动」的共享线程才上传（打字等只改 draft 的 commit 不再整份重传）。 */
      const dirtyShared = new Set();
      const uploadShared = () => {
        if (typeof fetch !== 'function') return;
        const keys = [...dirtyShared];
        dirtyShared.clear();
        const shared = state.threads.filter((thread) => isSharedThread(thread) && (keys.length === 0 || keys.includes(thread.key)));
        if (!shared.length) return;
        const threads = shared.map((thread) => ({
          key: thread.key,
          sessionId: thread.sessionId || null,
          title: thread.title || '',
          updatedAt: thread.updatedAt || Date.now(),
          feishu: thread.feishu || null,
          messages: (thread.messages || []).map((message) => ({
            id: message.id,
            role: message.role === 'assistant' ? 'assistant' : 'user',
            text: typeof message.text === 'string' ? message.text : '',
            origin: message.origin || 'desktop',
            ts: message.ts || message.startedAt || Date.now(),
            done: message.done === true,
            ...(message.error ? { error: String(message.error).slice(0, 2000) } : {}),
            ...(Array.isArray(message.tools) && message.tools.length ? { tools: message.tools.slice(-24) } : {}),
            ...(typeof message.thinking === 'string' && message.thinking ? { thinking: message.thinking.slice(-8000) } : {}),
            ...(Array.isArray(message.artifacts) && message.artifacts.length ? { artifacts: message.artifacts.slice(0, 12) } : {}),
            ...(Array.isArray(message.diffs) && message.diffs.length ? { diffs: message.diffs.slice(-24) } : {}),
            ...(Array.isArray(message.notices) && message.notices.length ? { notices: message.notices.slice(-12) } : {}),
            ...(Array.isArray(message.approvals) && message.approvals.length ? { approvals: message.approvals.slice(-12) } : {}),
            ...(message.usage ? { usage: message.usage } : {}),
            ...(message.cost != null ? { cost: message.cost } : {}),
            ...(message.turns != null ? { turns: message.turns } : {}),
            ...(message.steps != null ? { steps: message.steps } : {}),
            ...(message.model ? { model: message.model } : {}),
            ...(message.sessionCost != null ? { sessionCost: message.sessionCost } : {}),
            ...(message.costCumulative === true ? { costCumulative: true } : (message.costCumulative === false ? { costCumulative: false } : {})),
            ...(message.deliveryError ? { deliveryError: String(message.deliveryError).slice(0, 2000) } : {}),
            ...(message.proactive ? { proactive: true } : {}),
            ...(message.startedAt ? { startedAt: message.startedAt } : {}),
            ...(message.endedAt ? { endedAt: message.endedAt } : {}),
          })),
        }));
        fetch('/dsh-ai-panel/shared-threads', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cli, threads }),
        }).then((response) => {
          if (response && response.ok === false) throw new Error('shared upload failed');
        }).catch(() => {
          /* 宿主暂时不在：把脏标记放回去，稍后重试；下次本地改动也会再同步 */
          for (const thread of shared) dirtyShared.add(thread.key);
          if (!uploadRetryTimer) {
            uploadRetryTimer = setTimeout(() => { uploadRetryTimer = null; scheduleUpload(0); }, 5000);
            if (typeof uploadRetryTimer.unref === 'function') uploadRetryTimer.unref();
          }
        });
      };
      const scheduleUpload = (delay = 500) => {
        if (!dirtyShared.size) return;
        if (uploadTimer) return;
        uploadTimer = setTimeout(() => { uploadTimer = null; uploadShared(); }, delay);
        if (typeof uploadTimer.unref === 'function') uploadTimer.unref();
      };

      // ── 桌面会话与每席设置的服务端镜像（v101）────────────────────────────
      // localStorage 只属于当前浏览器 / 当前 origin：换浏览器、清站点数据、
      // 用另一个地址打开（127.0.0.1 ↔ 局域网 IP）都会丢。这里把非飞书线程与
      // model / permission / thinking 同步到服务端 data/ai-panel-desktop.json，
      // 打开页面时「本地优先、服务端补齐」合并回来 —— 20/21/22 号没有飞书
      // 共享线程兜底，以前关掉页面再打开会话和模型选择就全没了。
      const pendingRemoved = new Set();
      let desktopTimer = null;
      let desktopRetryTimer = null;
      const desktopPayload = () => ({
        cli,
        threads: state.threads.filter((thread) => !isSharedThread(thread)).map((thread) => ({
          key: thread.key,
          sessionId: thread.sessionId ?? null,
          title: thread.title || '',
          updatedAt: thread.updatedAt || Date.now(),
          messages: (thread.messages || []).map((message) => ({
            id: message.id,
            role: message.role === 'assistant' ? 'assistant' : 'user',
            text: typeof message.text === 'string' ? message.text : '',
            ...(message.origin ? { origin: message.origin } : {}),
            ts: message.ts || message.startedAt || Date.now(),
            done: message.done === true,
            ...(message.error ? { error: String(message.error).slice(0, 2000) } : {}),
            ...(Array.isArray(message.tools) && message.tools.length ? { tools: message.tools.slice(-24) } : {}),
            ...(typeof message.thinking === 'string' && message.thinking ? { thinking: message.thinking.slice(-8000) } : {}),
            ...(Array.isArray(message.artifacts) && message.artifacts.length ? { artifacts: message.artifacts.slice(0, 12) } : {}),
            ...(Array.isArray(message.diffs) && message.diffs.length ? { diffs: message.diffs.slice(-24) } : {}),
            ...(Array.isArray(message.notices) && message.notices.length ? { notices: message.notices.slice(-12) } : {}),
            ...(Array.isArray(message.approvals) && message.approvals.length ? { approvals: message.approvals.slice(-12) } : {}),
            ...(message.usage ? { usage: message.usage } : {}),
            ...(message.cost != null ? { cost: message.cost } : {}),
            ...(message.turns != null ? { turns: message.turns } : {}),
            ...(message.steps != null ? { steps: message.steps } : {}),
            ...(message.model ? { model: message.model } : {}),
            ...(message.sessionCost != null ? { sessionCost: message.sessionCost } : {}),
            ...(message.costCumulative === true ? { costCumulative: true } : (message.costCumulative === false ? { costCumulative: false } : {})),
            ...(message.deliveryError ? { deliveryError: String(message.deliveryError).slice(0, 2000) } : {}),
            ...(message.proactive ? { proactive: true } : {}),
            ...(message.startedAt ? { startedAt: message.startedAt } : {}),
            ...(message.endedAt ? { endedAt: message.endedAt } : {}),
            ...(message.fromTerminal ? { fromTerminal: true } : {}),
            ...(Array.isArray(message.images) && message.images.length ? { images: message.images } : {}),
          })),
        })),
        activeKey: state.activeKey,
        model: state.model,
        permission: state.permission,
        thinking: state.thinking,
        defaultModel: state.defaultModel || '',
        defaultThinking: state.defaultThinking || '',
        removed: [...pendingRemoved],
      });
      const uploadDesktop = () => {
        if (typeof fetch !== 'function') return;
        const payload = desktopPayload();
        fetch('/dsh-ai-panel/desktop-state', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }).then((response) => {
          if (!response || response.ok === false) throw new Error('desktop state upload failed');
          for (const key of payload.removed) pendingRemoved.delete(key);
        }).catch(() => {
          if (!desktopRetryTimer) {
            desktopRetryTimer = setTimeout(() => { desktopRetryTimer = null; scheduleDesktopUpload(0); }, 5000);
            if (typeof desktopRetryTimer.unref === 'function') desktopRetryTimer.unref();
          }
        });
      };
      const scheduleDesktopUpload = (delay = 400) => {
        if (desktopTimer) return;
        desktopTimer = setTimeout(() => { desktopTimer = null; uploadDesktop(); }, delay);
        if (typeof desktopTimer.unref === 'function') desktopTimer.unref();
      };
      const applyRemoteDesktopState = (remote, uploadLocal = false) => {
        if (!remote || typeof remote !== 'object') return;
        const hydrateRemoteThread = (raw) => ({
          key: raw.key,
          sessionId: raw.sessionId ?? null,
          title: raw.title || '',
          updatedAt: Number(raw.updatedAt) || Date.now(),
          messages: (Array.isArray(raw.messages) ? raw.messages : []).map((message) => ({
            ...message,
            done: message.done !== false,
            tools: Array.isArray(message.tools) ? message.tools : [],
          })),
        });
        const remoteThreads = (Array.isArray(remote.threads) ? remote.threads : [])
          .filter((thread) => thread && typeof thread.key === 'string' && !isSharedThread(thread))
          .map(hydrateRemoteThread);
        const localHasContent = state.threads.some((thread) => (thread.messages || []).length > 0);
        let nextThreads = state.threads;
        if (remoteThreads.length) {
          if (!localHasContent) {
            const sharedThreads = state.threads.filter((thread) => isSharedThread(thread));
            nextThreads = sharedThreads.length ? [...sharedThreads, ...remoteThreads] : remoteThreads;
          } else {
            // ★ 2027-01-01 手机端「顿」的根因：以前每次轮询合并都产生全新数组/对象，
            //   nextThreads !== state.threads 永远成立 ⇒ commit() 每 5 秒重写一次
            //   localStorage（claude 是 725KB）并触发全部监听者重渲染整棵面板。
            //   现在只有内容真的变了才替换线程对象；全都没变就保持 state 原引用，
            //   后面的 changed 判定会为 false，什么都不做。
            let threadsChanged = false;
            const merged = [...state.threads];
            for (const incoming of remoteThreads) {
              const index = merged.findIndex((thread) => thread.key === incoming.key);
              if (index < 0) {
                merged.push(incoming);
                threadsChanged = true;
                continue;
              }
              const local = merged[index];
              const localById = new Map((local.messages || []).map((message) => [message.id, message]));
              const incomingById = new Map(incoming.messages.map((message) => [message.id, message]));
              const messages = (local.messages || []).map((message) => {
                const fromServer = incomingById.get(message.id);
                if (!fromServer) return message;
                // 飞书来源的消息以服务端为准（服务端飞书回合写进来的），本地不能覆盖
                if (message.origin === 'feishu' || fromServer.origin === 'feishu') return fromServer;
                return mergeSharedMessage(message, fromServer);
              });
              for (const message of incoming.messages) {
                if (!localById.has(message.id)) messages.push(message);
              }
              messages.sort((a, b) => (Number(a.ts || a.startedAt) || 0) - (Number(b.ts || b.startedAt) || 0));
              const next = {
                ...local,
                sessionId: local.sessionId || incoming.sessionId || null,
                title: local.title || incoming.title || '',
                updatedAt: Math.max(local.updatedAt || 0, incoming.updatedAt || 0),
                messages: messages.slice(-MAX_MESSAGES),
              };
              const same = next.sessionId === (local.sessionId ?? null)
                && next.title === (local.title || '')
                && next.updatedAt === (local.updatedAt || 0)
                && next.messages.length === (local.messages || []).length
                && canonicalMessages(next.messages) === canonicalMessages(local.messages)
                && JSON.stringify(next.images || []) === JSON.stringify(local.images || []);
              if (!same) {
                merged[index] = next;
                threadsChanged = true;
              }
            }
            if (threadsChanged) {
              merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
              nextThreads = merged.slice(0, MAX_THREADS);
            }
          }
        }
        const hasThread = (key) => typeof key === 'string' && nextThreads.some((thread) => thread.key === key);
        let nextActive = state.activeKey;
        if (!localHasContent && hasThread(remote.activeKey)) nextActive = remote.activeKey;
        else if (!hasThread(nextActive)) {
          nextActive = hasThread(remote.activeKey) ? remote.activeKey : (nextThreads[0]?.key || nextActive);
        }
        const nextModel = state.model.trim() ? state.model : (typeof remote.model === 'string' ? remote.model : '');
        const nextPermission = state.permission.trim() ? state.permission : (typeof remote.permission === 'string' ? remote.permission : '');
        const nextThinking = state.thinking.trim() ? state.thinking : (typeof remote.thinking === 'string' ? remote.thinking : '');
        // 席位默认（设为默认）同样本地优先、服务端补齐
        const nextDefaultModel = (state.defaultModel || '').trim()
          ? state.defaultModel : (typeof remote.defaultModel === 'string' ? remote.defaultModel : '');
        const nextDefaultThinking = (state.defaultThinking || '').trim()
          ? state.defaultThinking : (typeof remote.defaultThinking === 'string' ? remote.defaultThinking : '');
        const changed = nextThreads !== state.threads || nextActive !== state.activeKey
          || nextModel !== state.model || nextPermission !== state.permission || nextThinking !== state.thinking
          || nextDefaultModel !== (state.defaultModel || '') || nextDefaultThinking !== (state.defaultThinking || '');
        if (changed) {
          applyingRemote = true;
          state = {
            ...state,
            threads: nextThreads,
            activeKey: nextActive,
            model: nextModel,
            permission: nextPermission,
            thinking: nextThinking,
            defaultModel: nextDefaultModel,
            defaultThinking: nextDefaultThinking,
          };
          try { commit(); } finally { applyingRemote = false; }
        }
        // 本地有内容的（升级前浏览器里的旧历史 / 离线那次写入的）补传一次，让服务端跟上。
        if (localHasContent && uploadLocal) scheduleDesktopUpload();
      };
      const syncDesktopState = async (uploadLocal = false) => {
        if (typeof fetch !== 'function') return;
        try {
          const response = await fetch(`/dsh-ai-panel/desktop-state?cli=${encodeURIComponent(cli)}`);
          if (!response.ok) return;
          const data = await response.json();
          if (data && data.ok && data.state) applyRemoteDesktopState(data.state, uploadLocal);
        } catch { /* 宿主暂时不可达：下次打开再同步 */ }
      };
      const commit = () => {
        snapshot = derive(state);
        const next = persisted(state);
        const prev = written;
        const prevThreads = prev ? prev.threads : null;
        const threadsChanged = prevThreads !== next.threads;
        const settingsChanged = prev && (prev.model !== next.model
          || prev.permission !== next.permission || prev.thinking !== next.thinking
          || prev.defaultModel !== next.defaultModel || prev.defaultThinking !== next.defaultThinking);
        const activeChanged = prev && prev.activeKey !== next.activeKey;
        const unchanged = written
          && written.threads === next.threads
          && written.activeKey === next.activeKey
          && written.runningThread === next.runningThread
          && written.runs === next.runs
          && written.model === next.model
          && written.permission === next.permission
          && written.thinking === next.thinking
          && written.defaultModel === next.defaultModel
          && written.defaultThinking === next.defaultThinking
          && written.queue === next.queue;
        if (!unchanged) {
          written = next;
          try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
              threads: state.threads.map(({ key, sessionId, title, updatedAt, messages, origin, feishu }) => ({
                key, sessionId, title, updatedAt, messages,
                ...(origin ? { origin } : {}),
                ...(feishu ? { feishu } : {}),
              })),
              activeKey: state.activeKey,
              runningThread: state.runningThread || null,
              model: state.model,
              permission: state.permission,
              thinking: state.thinking,
              defaultModel: state.defaultModel || '',
              defaultThinking: state.defaultThinking || '',
              queue: state.queue,
            }));
          } catch {
            // A full or blocked storage only costs history, never the panel.
          }
        }
        if (!applyingRemote && threadsChanged) {
          for (const thread of state.threads) {
            if (!isSharedThread(thread)) continue;
            const before = prevThreads ? prevThreads.find((item) => item.key === thread.key) : null;
            if (before !== thread) dirtyShared.add(thread.key);
          }
          scheduleUpload();
        }
        if (!applyingRemote && (threadsChanged || settingsChanged || activeChanged)) {
          scheduleDesktopUpload();
        }
        for (const listener of listeners) listener();
      };
      // 页面加载后从服务端镜像恢复一次（本地空白时补全线程与模型 / 权限 / 思考设置）。
      if (typeof window !== 'undefined' && typeof fetch === 'function') {
        setTimeout(() => { void syncDesktopState(true); }, 80);
      }
      return {
        get: () => snapshot,
        set: (patch) => {
          state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
          commit();
        },
        /** Replace the open conversation from `fn(thread) -> thread`. */
        patchThread: (fn) => {
          state = {
            ...state,
            threads: state.threads.map((thread) => (thread.key === state.activeKey
              ? { ...fn(thread), updatedAt: Date.now() } : thread)),
          };
          commit();
        },
        /** 按 key 改指定会话（流式输出必须写回它出发的那条会话，而不是当前眼前这条）。 */
        patchThreadByKey: (key, fn) => {
          if (!state.threads.some((thread) => thread.key === key)) return;
          state = {
            ...state,
            threads: state.threads.map((thread) => (thread.key === key
              ? { ...fn(thread), updatedAt: Date.now() } : thread)),
          };
          commit();
        },
        startThread: () => {
          const thread = newThreadFor(cli);
          state = { ...state, threads: [thread, ...state.threads].slice(0, MAX_THREADS), activeKey: thread.key };
          commit();
        },
        addThread: (thread) => {
          state = { ...state, threads: [thread, ...state.threads].slice(0, MAX_THREADS), activeKey: thread.key };
          commit();
        },
        openThread: (key) => {
          state = { ...state, activeKey: key };
          commit();
        },
        /** Drop one conversation; the panel always keeps at least one open. */
        removeThread: (key) => {
          if (typeof key === 'string' && key && !key.startsWith('im:')) pendingRemoved.add(key);
          const left = state.threads.filter((thread) => thread.key !== key);
          if (left.length === 0) {
            const thread = newThreadFor(cli);
            state = { ...state, threads: [thread], activeKey: thread.key };
          } else {
            state = {
              ...state,
              threads: left,
              activeKey: state.activeKey === key ? left[0].key : state.activeKey,
            };
          }
          commit();
        },
        /**
         * 合并服务端共享线程（飞书写的消息、电脑端另一页写过的消息）。
         * 服务端消息按 id 去重；电脑端自己已有的 desktop 消息保留更丰富的本地 UI 元数据。
         * 只改 state、不触发再上传（applyingRemote 防回环）。
         */
        syncSharedThreads: (remotes) => {
          if (!Array.isArray(remotes) || !remotes.length) return false;
          let next = [...state.threads];
          let changed = false;
          const uploadKeys = [];
          for (const remote of remotes) {
            if (!remote || typeof remote.key !== 'string') continue;
            const incoming = hydrateSharedThread(remote);
            const index = next.findIndex((thread) => thread.key === incoming.key);
            if (index < 0) {
              next = [incoming, ...next];
              changed = true;
              continue;
            }
            const local = next[index];
            const localById = new Map((local.messages || []).filter((message) => message.id).map((message) => [message.id, message]));
            const serverById = new Map();
            let needsUpload = false;
            const ordered = incoming.messages.map((serverMessage) => {
              serverById.set(serverMessage.id, serverMessage);
              const localMessage = localById.get(serverMessage.id);
              if (!localMessage) return serverMessage;
              const merged = mergeSharedMessage(localMessage, serverMessage);
              if (canonicalMessages([merged]) !== canonicalMessages([serverMessage])) needsUpload = true;
              return merged;
            });
            const localOnly = (local.messages || []).filter((message) => message.id && !serverById.has(message.id));
            if (localOnly.length) needsUpload = true;
            const messages = [...ordered];
            for (const extra of localOnly) {
              const at = Number(extra.ts || extra.startedAt) || 0;
              let pos = messages.length;
              for (let i = 0; i < messages.length; i += 1) {
                const other = Number(messages[i].ts || messages[i].startedAt) || 0;
                if (other > at) { pos = i; break; }
              }
              messages.splice(pos, 0, extra);
            }
            if (needsUpload) uploadKeys.push(incoming.key);
            const sessionId = local.sessionId || incoming.sessionId || null;
            const title = incoming.title || local.title;
            const updatedAt = Math.max(local.updatedAt || 0, incoming.updatedAt || 0);
            if (canonicalMessages(messages) !== canonicalMessages(local.messages) || sessionId !== local.sessionId
              || title !== local.title || local.origin !== 'feishu') {
              next[index] = {
                ...local, sessionId, title, updatedAt, origin: 'feishu',
                feishu: incoming.feishu || local.feishu || null, messages,
              };
              changed = true;
            }
          }
          if (changed) {
            applyingRemote = true;
            state = { ...state, threads: next };
            try { commit(); } finally { applyingRemote = false; }
          }
          if (uploadKeys.length) {
            for (const key of uploadKeys) dirtyShared.add(key);
            scheduleUpload();
          }
          return changed;
        },
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        /** 拉一次服务端镜像（飞书回合写进桌面线程的消息靠它同步过来）。 */
        syncDesktop: () => syncDesktopState(false),
        /** 用已经拉到的 state 直接合并（批量拉全部席位时用，省掉每席再请求一次）。 */
        syncDesktopFrom: (remote) => { if (remote) applyRemoteDesktopState(remote, false); },
      };
    }

    const STORES = {
  claude: createConversationStore('claude'),
  codex: createConversationStore('codex'),
  pi: createConversationStore('pi'),
  opencode: createConversationStore('opencode'),
  kimi: createConversationStore('kimi'),
  mcode: createConversationStore('mcode'),
};

    // ── 内置飞书：电脑端与服务端共享线程同步 ─────────────────────────────
    // 服务端是共享线程的合并点：飞书来的消息与回复由服务端写入；电脑端在本线程里
    // 新发的消息由 store.commit 自动上传。这里定时把服务端新增的飞书消息拉进本地。
    const FEISHU_CLIENT_SEATS = ['claude', 'codex', 'pi', 'opencode', 'mcode', 'kimi'];
    let sharedPollBusy = false;
    const pollSharedThreads = async () => {
      if (sharedPollBusy || typeof fetch !== 'function') return;
      if (typeof document !== 'undefined' && document.hidden) return;
      sharedPollBusy = true;
      try {
        // v104：一次请求拿全部席位的共享线程（以前 5 个并发请求 × 每 2.5 秒，白占 5 个连接槽）。
        const response = await fetchTimeout('/dsh-ai-panel/shared-threads', {}, 12000);
        if (!response.ok) return;
        const data = await response.json();
        if (!data || !data.ok) return;
        const seats = data.seats && typeof data.seats === 'object' ? data.seats : {};
        for (const seat of FEISHU_CLIENT_SEATS) {
          const threads = seats[seat];
          if (!Array.isArray(threads) || !threads.length) continue;
          if (STORES[seat] && STORES[seat].syncSharedThreads(threads)) BUSY_HUB.refresh();
        }
      } catch { /* 宿主暂时不可达：下一轮再试 */ }
      finally { sharedPollBusy = false; }
    };
    // ★ v1.3 飞书跟随面板当前会话：飞书回合把消息写进桌面线程（服务端镜像），
    //   这里定时拉一次镜像，电脑端就能看到飞书里刚说的话（反之亦然）。
    let desktopPollBusy = false;
    const pollDesktopThreads = async () => {
      if (desktopPollBusy || typeof fetch !== 'function') return;
      if (typeof document !== 'undefined' && document.hidden) return;
      desktopPollBusy = true;
      try {
        const response = await fetchTimeout('/dsh-ai-panel/desktop-state?cli=all', {}, 12000);
        if (!response.ok) return;
        const data = await response.json();
        if (!data || !data.ok) return;
        const seats = data.seats && typeof data.seats === 'object' ? data.seats : {};
        for (const seat of FEISHU_CLIENT_SEATS) {
          if (STORES[seat] && typeof STORES[seat].syncDesktopFrom === 'function' && seats[seat]) STORES[seat].syncDesktopFrom(seats[seat]);
        }
      } catch { /* 宿主暂时不可达：下一轮再试 */ }
      finally { desktopPollBusy = false; }
    };
    if (typeof window !== 'undefined' && typeof document !== 'undefined' && typeof fetch === 'function') {
      // ★ 2027-01-01 手机端优化：手机上（触屏/窄屏）每 5~6 秒拉一次全量镜像，3G/4G + 手机
      //   JS 解析 323KB gzip 的 JSON 会明显发顿。手机上放宽到 12/15 秒；切回前台时
      //   （visibilitychange）立刻补拉一次，肉眼上并不觉得慢。
      const mobilePoll = (() => {
        try {
          const root = document.documentElement;
          if (root.classList.contains('is-mobile') || root.classList.contains('is-touch')) return true;
          const coarse = Boolean(window.matchMedia && window.matchMedia('(pointer:coarse)').matches);
          return coarse && window.innerWidth <= 850;
        } catch { return false; }
      })();
      const sharedEvery = mobilePoll ? 12000 : 6000;
      const desktopEvery = mobilePoll ? 15000 : 5000;
      setTimeout(() => { void pollSharedThreads(); }, 600);
      setInterval(() => { void pollSharedThreads(); }, sharedEvery);
      setTimeout(() => { void pollDesktopThreads(); }, 2500);
      setInterval(() => { void pollDesktopThreads(); }, desktopEvery);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) { void pollSharedThreads(); void pollDesktopThreads(); }
      });
    }

    /**
     * v85 及以前存下的旧消息里，工具调用前的「口播正文」和最终答复拼在同一条 text 里。
     * 用 CLI 会话原文（session 接口已把口播拆进 thinking）做一次后缀匹配修复：
     * 只有「旧正文以转录里的某条最终答复结尾」才拆，匹配不上的一律不动（绝不猜切分）。
     */
    const NARRATION_REPAIRED = new Set();
    const repairLegacyNarration = async (store, thread) => {
      const sessionId = String(thread?.sessionId || '').trim();
      if (!sessionId) return;
      const key = `${thread.key}:${sessionId}`;
      if (NARRATION_REPAIRED.has(key)) return;
      const suspicious = (message) => Boolean(message) && message.role === 'assistant' && !message.fromTerminal
        && (message.tools || []).length > 0 && typeof message.text === 'string'
        && message.text.trim().length > 200 && message.text.includes('\n\n');
      if (!(thread.messages || []).some(suspicious)) return;
      try {
        const response = await fetch(`/dsh-ai-panel/session?cli=claude&id=${encodeURIComponent(sessionId)}`);
        const data = await response.json();
        if (!data || !data.ok) return;
        NARRATION_REPAIRED.add(key);
        const finals = (data.messages || [])
          .filter((item) => item && item.role === 'assistant' && typeof item.text === 'string' && item.text.trim().length >= 40)
          .map((item) => item.text.trim())
          .sort((a, b) => b.length - a.length);
        if (!finals.length) return;
        const current = store.get().threads.find((item) => item.key === thread.key);
        if (!current) return;
        let changed = false;
        const messages = current.messages.map((message) => {
          if (!suspicious(message)) return message;
          const body = message.text.trim();
          const answer = finals.find((item) => item.length < body.length && body.endsWith(item));
          if (!answer) return message;
          const narration = body.slice(0, body.length - answer.length).trim();
          if (!narration) return message;
          changed = true;
          return {
            ...message,
            text: answer,
            thinking: ((message.thinking || '') + (message.thinking ? '\n\n' : '') + narration).slice(-8000),
          };
        });
        if (changed) store.patchThread((item) => (item.key === thread.key ? { ...item, messages } : item));
      } catch { /* 修不了不影响使用 */ }
    };

    /**
     * ★ 全局样式（不跟面板走）。
     *
     * PANEL_CSS 是作为 <style> 元素渲染在**面板组件内部**的 ⇒ 面板不在（比如你点回
     * 主对话）它整份就跟着消失。而侧栏图标上的状态点、以及「谁在飞」浮标都活在面板
     * 之外 —— 一旦样式没了，它们就退化成没定位、没颜色的空 span，等于隐形
     * （这正是「点开某个面板/切到主对话就看不到谁在干活」的最后一块拼图：
     *  遥测里 .ap-side 的 computed display 是 `block` 而不是 `inline-flex`，
     *  说明当时应用的并不是我们这份 CSS）。
     *
     * 所以：凡是画在面板之外的东西，它的样式一律提到这里，注入到 document.head
     * 且只注入一次，跟面板的挂载/卸载无关。
     */
    const GLOBAL_CSS = `
.ap-side{position:relative;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px}
.ap-side.is-busy > svg, .ap-side.is-busy > img{animation:ap-pulse 1.1s ease-in-out infinite}
.ap-side-ring{position:absolute;right:-1px;top:-1px;width:7px;height:7px;border-radius:50%;background:#e0a83c;border:1px solid rgba(0,0,0,.6);box-shadow:0 0 0 2px #141415;animation:ap-pulse 1.1s ease-in-out infinite;pointer-events:none}
.ap-side-float{position:fixed;z-index:2147483000;width:14px;height:14px;border-radius:50%;border:1.8px solid transparent;border-top-color:#e0a83c;border-right-color:rgba(224,168,60,.45);animation:ap-spin .85s linear infinite;pointer-events:none;filter:drop-shadow(0 0 3px rgba(224,168,60,.55))}
.ap-hud{position:fixed;left:8px;bottom:48px;z-index:2147482000;display:none;flex-direction:column;gap:6px;align-items:flex-start;pointer-events:none;max-width:216px}
.ap-hud-chip{display:flex;align-items:center;gap:6px;padding:5px 9px;border-radius:8px;font-size:11px;line-height:1;color:var(--dsw-text-primary,#ededed);background:var(--dsw-bg-surface,#19191b);border:1px solid var(--dsw-border,rgba(237,237,237,.14));box-shadow:0 4px 12px rgba(0,0,0,.3);max-width:100%;box-sizing:border-box;white-space:nowrap;overflow:hidden}
.ap-hud-dot{width:8px;height:8px;border-radius:50%;border:1.6px solid rgba(224,168,60,.3);border-top-color:#e0a83c;animation:ap-spin .85s linear infinite}
.ap-hud-chip b{font-weight:600;letter-spacing:.02em}
.ap-hud-time{opacity:.62;font-variant-numeric:tabular-nums}
/* 手机（≤760px）：左下角「谁在飞」浮标会正好压在消息输入框/工具栏上（fixed bottom:48px
   与 composer 重叠）⇒ 手机上不画它。运行状态改由两处已有信息承担：
   ① 面板顶栏「运行中 · X 分 Y 秒」；② 顶部席位条上各席位图标的忙碌转圈（.ap-side-ring）。 */
@media (max-width:850px){.ap-hud{display:none!important}.ap-side-float{display:none!important}}
@keyframes ap-spin{to{transform:rotate(360deg)}}
@keyframes ap-pulse{0%,100%{opacity:.28}50%{opacity:.85}}
@media (prefers-reduced-motion: reduce){
.ap-work-spin,.ap-side.is-busy > svg,.ap-side.is-busy > img,.ap-side-ring,.ap-side-float,.ap-hud-dot,.ap-chip-dot.work,.ap-health-dot.is-work,.ap-think-live{animation:none!important}
.ap-side-ring,.ap-side-float,.ap-chip-dot.work,.ap-health-dot.is-work{opacity:1!important}
}
/* 产物灯箱：挂在 document.body 上（面板之外），所以样式必须在这里 */
.ap-art-lb{position:fixed;inset:0;z-index:2147483600;display:flex;flex-direction:column;background:rgba(0,0,0,.84)}
.ap-art-lb-bar{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:8px 12px;color:#ededed;font-size:12px;background:rgba(0,0,0,.55)}
.ap-art-lb-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-art-lb-btn{flex:0 0 auto;border:1px solid rgba(255,255,255,.3);border-radius:7px;background:none;color:#ededed;font:inherit;font-size:12px;line-height:1;padding:6px 9px;cursor:pointer;text-decoration:none}
.ap-art-lb-btn:hover{background:rgba(255,255,255,.16)}
.ap-art-lb-zoom{flex:0 0 auto;min-width:46px;text-align:center;font-variant-numeric:tabular-nums;opacity:.8}
.ap-art-lb-scroll{flex:1 1 auto;min-height:0;overflow:auto;display:flex;align-items:flex-start;justify-content:center;padding:12px;box-sizing:border-box}
.ap-art-lb-img{display:block;height:auto;cursor:zoom-out;background:rgba(255,255,255,.04)}
/* 「＋」菜单：挂在 document.body 上（面板之外），所以样式必须在这里 */
.ap-plus{position:fixed;z-index:2147483500;width:300px;max-width:calc(100vw - 16px);max-height:min(70vh,520px);overflow:auto;box-sizing:border-box;padding:6px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));border-radius:12px;background:var(--dsw-bg-surface,#19191b);box-shadow:0 12px 32px rgba(0,0,0,.38);color:var(--dsw-text-primary,#ededed);font-size:13px}
.ap-plus-sec{padding:7px 10px 4px;font-size:11px;letter-spacing:.04em;color:var(--dsw-text-muted,#8e8e93)}
.ap-plus-row{display:flex;align-items:center;gap:10px;width:100%;padding:7px 10px;border:none;border-radius:8px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.ap-plus-row:hover:not(:disabled),.ap-plus-row.is-on{background:rgba(237,237,237,.07)}
.ap-plus-row:disabled{opacity:.42;cursor:default}
.ap-plus-ico{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-plus-row:hover:not(:disabled) .ap-plus-ico,.ap-plus-row.is-on .ap-plus-ico{color:var(--dsw-text-primary,#ededed)}
.ap-plus-text{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
.ap-plus-name{line-height:1.3}
.ap-plus-hint{font-size:11px;line-height:1.35;color:var(--dsw-text-muted,#8e8e93)}
/* 模型 + 思考深度二合一选择器（v107）：挂在 document.body 上，样式必须在这里 */
.ap-mp{position:fixed;z-index:2147483500;width:340px;max-width:calc(100vw - 16px);max-height:min(76vh,560px);overflow:auto;box-sizing:border-box;padding:8px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));border-radius:12px;background:var(--dsw-bg-surface,#19191b);box-shadow:0 12px 32px rgba(0,0,0,.38);color:var(--dsw-text-primary,#ededed);font-size:13px}
.ap-mp-sec{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:6px 6px 4px;font-size:11px;letter-spacing:.04em;color:var(--dsw-text-muted,#8e8e93)}
.ap-mp-val{color:var(--dsw-text-secondary,#a1a1a6);letter-spacing:0}
.ap-mp-list{display:flex;flex-direction:column;gap:1px;max-height:260px;overflow:auto}
.ap-mp-row{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:none;border-radius:8px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.ap-mp-row:hover,.ap-mp-row.is-on{background:rgba(237,237,237,.07)}
.ap-mp-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ap-mp-hint{flex:0 0 auto;font-size:11px;color:var(--dsw-text-muted,#8e8e93)}
.ap-mp-check{flex:0 0 auto;color:var(--ap-tint,#a1a1a6);font-size:12px}
.ap-mp-custom{display:flex;gap:6px;padding:4px 4px 2px}
.ap-mp-input{flex:1 1 auto;min-width:0;padding:4px 8px;border-radius:7px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));background:var(--dsw-specific-input-major,rgba(237,237,237,.04));color:var(--dsw-text-primary,#ededed);font:inherit;font-size:12px}
.ap-mp-go{flex:0 0 auto;padding:4px 10px;border-radius:7px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));background:none;color:inherit;font:inherit;font-size:12px;cursor:pointer}
.ap-mp-go:disabled{opacity:.4;cursor:default}
.ap-mp-slide{padding:2px 6px 6px}
.ap-mp-range{width:100%;accent-color:var(--ap-tint,#a1a1a6);cursor:pointer}
.ap-mp-ticks{display:flex;justify-content:space-between;margin-top:2px;font-size:11px;color:var(--dsw-text-muted,#8e8e93)}
.ap-mp-tick{white-space:nowrap}
.ap-mp-tick.is-on{color:var(--dsw-text-primary,#ededed);font-weight:600}
.ap-mp-empty{padding:2px 6px 8px;font-size:11.5px;color:var(--dsw-text-muted,#8e8e93)}
.ap-mp-foot{display:flex;align-items:center;gap:8px;padding:6px 4px 2px;border-top:1px solid var(--dsw-border,rgba(237,237,237,.08));margin-top:4px}
.ap-mp-def{flex:0 0 auto;padding:4px 10px;border-radius:7px;border:1px solid var(--dsw-border,rgba(237,237,237,.14));background:rgba(237,237,237,.1);color:inherit;font:inherit;font-size:12px;cursor:pointer}
.ap-mp-def:hover{background:rgba(237,237,237,.2)}
.ap-mp-msg{flex:1 1 auto;min-width:0;font-size:11px;line-height:1.4;color:var(--dsw-text-muted,#8e8e93)}
/* 飞书接入抽屉里的按钮（.btn / .pri / .danger），只作用于抽屉自身 */
.ap-fs .btn{padding:5px 12px;border-radius:7px;border:1px solid rgba(237,237,237,.14);background:rgba(237,237,237,.1);color:inherit;cursor:pointer;font-size:12px}
.ap-fs .btn.pri{background:#e0a83c;border-color:#e0a83c;color:#141415}
.ap-fs .btn.danger{color:#f07075;border-color:rgba(240,112,117,.45)}
.ap-fs .btn:disabled{opacity:.45;cursor:default}
`;

    /**
     * 把 GLOBAL_CSS 注入 head，只注入一次。插件被卸载时宿主会连同 style 一起清掉，
     * 所以 apply() 每次都会调一遍（有 id 就跳过）。
     */
    function ensureGlobalCss() {
      if (typeof document === 'undefined' || !document.head) return
      let tag = document.getElementById('dsh-ai-panel-global-css')
      if (!tag) {
        tag = document.createElement('style')
        tag.id = 'dsh-ai-panel-global-css'
        document.head.appendChild(tag)
      }
      if (tag.textContent !== GLOBAL_CSS) tag.textContent = GLOBAL_CSS
    }

    /** 交付产物卡片的样式（跟着面板一起挂载 / 卸载）。 */
    const ARTIFACT_CSS = `
/* 2026-12-17 晚重做（照宿主 dsh-client-ui-deliverables 的 PresentedFileCard / ChangedFiles）：
   交付物 = 60px 高的卡片 —— 左边 40×40 类型图标块，中间两行字（13px/500 文件名 + 10px 类型·大小），
   右边幽灵图标按钮（下载 / 用系统程序打开）。整卡可点；悬停底色 card-fill-hover、副标题换成「点击查看」。
   圆角/颜色/字体全走宿主 --dsw-alias-* / --dsw-radius-* token（深色值写在括号里兜底）。
   视觉层次借鉴 cc-switch 的卡片：带类型色的图标块 + 粗标题 + 轻副标题，不再是 mono 文件名 + 三个描边按钮。 */
.ap-art-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:10px;margin:8px 0 2px;min-width:0}
.ap-art{display:flex;flex-direction:column;min-width:0;box-sizing:border-box;overflow:hidden;border:.5px solid var(--dsw-alias-border-l1,rgba(237,237,237,.06));border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-card-fill,#212123);color:var(--dsw-alias-label-primary,#ededed);transition:background-color .12s ease,border-color .12s ease}
.ap-art.is-wide{grid-column:1/-1}
.ap-art.is-click{cursor:pointer}
.ap-art.is-click:hover{background:var(--dsw-alias-card-fill-hover,#292929)}
.ap-art.is-click:focus-visible{outline:none;box-shadow:inset 0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d93f8))}
.ap-art-head{display:flex;align-items:center;gap:10px;min-width:0;height:60px;padding:8px 10px;box-sizing:border-box}
.ap-art-tile{flex:0 0 auto;display:grid;place-items:center;width:40px;height:40px;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l1,rgba(237,237,237,.07));border-radius:10px;background:var(--dsw-alias-card-tile-fill,rgba(237,237,237,.04));background:color-mix(in srgb,currentColor 10%,var(--dsw-alias-card-tile-fill,rgba(237,237,237,.04)));color:#5b9cf8}
.ap-art-tile svg{display:block;width:20px;height:20px}
.ap-art-tile.is-code{color:#9b8cfa}
.ap-art-tile.is-doc{color:#5b9cf8}
.ap-art-tile.is-sheet{color:#3fc57a}
.ap-art-tile.is-slides{color:#f2994a}
.ap-art-tile.is-pdf{color:#f26d6d}
.ap-art-tile.is-html{color:#e8a33d}
.ap-art-tile.is-image{color:#e879a5}
.ap-art-tile.is-video{color:#b18cff}
.ap-art-tile.is-audio{color:#38c6b4}
.ap-art-tile.is-archive{color:#e5b04a}
.ap-art-info{display:flex;flex:1 1 auto;flex-direction:column;justify-content:center;gap:2px;min-width:0}
.ap-art-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--dsw-font-family,inherit);font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary,#ededed)}
.ap-art-desc{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--dsw-font-family,inherit);font-size:11px;font-weight:400;line-height:16px;color:var(--dsw-alias-label-tertiary,#8e8e93);font-variant-numeric:tabular-nums}
.ap-art-desc-b{display:none}
.ap-art.is-click:hover .ap-art-desc-a{display:none}
.ap-art.is-click:hover .ap-art-desc-b{display:inline;color:var(--dsw-alias-label-secondary,#a1a1a6)}
@media (hover:none){.ap-art.is-click .ap-art-desc-a{display:none}.ap-art.is-click .ap-art-desc-b{display:inline}}
.ap-art-actions{display:inline-flex;flex:none;align-items:center;gap:2px}
.ap-art-ico{display:inline-grid;place-items:center;width:30px;height:30px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary,#8e8e93);font:inherit;line-height:0;text-decoration:none;cursor:pointer;opacity:.8;transition:background-color .12s ease,color .12s ease,opacity .12s ease}
.ap-art-ico svg{display:block;width:16px;height:16px}
.ap-art:hover .ap-art-ico{opacity:1}
.ap-art-ico:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#ededed)}
.ap-art-ico:focus-visible{outline:none;box-shadow:inset 0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d93f8))}
.ap-art-err{flex:0 0 auto;font-size:11px;color:var(--dsw-alias-state-error-primary,#f25a5a)}
.ap-art-body{display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.16);border-top:.5px solid var(--dsw-alias-border-l2,rgba(237,237,237,.06));max-height:360px;overflow:auto}
.ap-art-img{display:block;max-width:100%;max-height:340px;object-fit:contain;cursor:zoom-in}
.ap-art-video{display:block;max-width:100%;max-height:340px;background:#000}
.ap-art-audio{display:block;width:100%;padding:8px;box-sizing:border-box}
.ap-art-frame{display:block;width:100%;height:420px;border:none;background:#fff}
.ap-art-pre{margin:0;padding:10px 12px;max-height:300px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-all;width:100%;box-sizing:border-box}
.ap-art-more{display:block;width:100%;padding:5px;border:none;border-top:1px solid var(--dsw-border,rgba(237,237,237,.08));background:none;color:var(--ap-tint);font:inherit;font-size:11.5px;cursor:pointer}
.ap-art-missing{border-style:dashed;background:transparent}
.ap-art-missing .ap-art-tile{opacity:.55}
.ap-art-missing .ap-art-name{color:var(--dsw-alias-label-secondary,#b6b9be)}
.ap-art-desc-missing{color:var(--dsw-alias-state-error-primary,#f25a5a)}
.ap-art-view-body{flex:1 1 auto;min-height:0;overflow:auto;display:flex;align-items:flex-start;justify-content:center;padding:12px;box-sizing:border-box}
.ap-art-view-pre{margin:0;width:100%;max-width:1100px;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.65;color:#ededed;background:rgba(255,255,255,.05);border-radius:10px;padding:14px 16px;box-sizing:border-box}
.ap-art-view-frame{display:block;width:100%;max-width:1200px;height:100%;min-height:60vh;border:none;border-radius:10px;background:#fff}
.ap-art-view-img{display:block;max-width:100%;max-height:100%;object-fit:contain}
.ap-art-view-video{max-width:100%;max-height:100%;background:#000}
.ap-art-view-audio{width:100%;max-width:700px}
.ap-art-view-note{padding:24px;color:#a1a1a6;font-size:13px}
.ap-art-view-err{flex:0 0 auto;padding:8px 14px;color:#f0a3a6;font-size:12px}
.ap-art-drawer-head{padding:4px 0 8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8e8e93)}
/* 本轮产物（交付物卡片）：这一轮新写/改过的文件，点卡片即看。标题 = 「本轮产物 [2]  ……  点卡片即可查看」。 */
.ap-turn-arts{margin:12px 0 2px;min-width:0}
.ap-turn-arts-head{display:flex;align-items:center;gap:6px;padding:0 2px 6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8e8e93)}
.ap-turn-arts-title{color:var(--dsw-alias-label-secondary,#a1a1a6);font-weight:500}
.ap-turn-arts-count{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:9px;background:var(--dsw-alias-card-tile-fill,rgba(237,237,237,.06));color:var(--dsw-alias-label-tertiary,#8e8e93);font-size:11px;line-height:1;font-variant-numeric:tabular-nums}
.ap-turn-arts-tip{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary,#8e8e93)}
/* OpenUI 卡片（试点）：同源 iframe 装官方渲染器；高度由画框自己量好回传。 */
.ap-turn.has-openui .ap-col{flex:1 1 auto;width:100%;min-width:0}
.ap-openui{width:100%;margin:8px 0 2px;min-width:0}
.ap-openui-frame{display:block;width:100%;min-height:64px;border:none;border-radius:12px;background:transparent;overflow:hidden}
.ap-openui-note{margin-top:6px;font-size:11.5px;color:var(--dsw-text-muted,#8e8e93)}
.ap-openui-err{margin-bottom:6px;padding:8px 10px;border:1px solid rgba(255,120,140,.4);border-radius:9px;background:rgba(122,42,51,.25);color:#ffd7dc;font-size:11.5px;white-space:pre-wrap;word-break:break-word}
`;

    /** Panel styling. Rendered as a <style> element, so it leaves with the panel. */
    const PANEL_CSS = ARTIFACT_CSS + `
.ap-panel{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;height:100%;overflow:hidden;font-size:13px;color:var(--dsw-text-primary,#ededed)}
.ap-head{display:flex;align-items:center;gap:10px;padding:12px 18px;flex:0 0 auto;border-bottom:1px solid var(--dsw-border,rgba(237,237,237,.08));flex-wrap:wrap}
.ap-icon{width:22px;height:22px;border-radius:6px;object-fit:contain;flex:0 0 auto}
.ap-title{font-weight:650;font-size:13.5px;letter-spacing:.2px}
.ap-statusline{display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;width:calc(100% - 80px);max-width:calc(var(--ap-content,912px) - 80px);margin:0 auto 10px;padding:0;box-sizing:border-box;font-size:11px;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-status{font-size:11.5px;color:var(--dsw-text-secondary,#a1a1a6);padding:2px 8px;border-radius:6px;background:rgba(237,237,237,.06)}
.ap-ver{font-size:11px;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,monospace;opacity:1}
/* The console's own name: small and quiet, it is a signature, not a heading. */
.ap-brand{flex:0 0 auto;font-size:11px;letter-spacing:0;color:var(--dsw-text-muted,#8e8e93);opacity:1;padding:0;border:0;border-radius:0}
/* 体检：把「为什么这个 agent 用不了」说清楚，而不是甩一段报错。
   ★ 它是盖在对话上的一层浮层（.ap-body-wrap 是 relative），不是行内的一个
   flex 兄弟 —— 早先那样写会把它塞进横向 flex 里，直接把对话挤成一条窄栏。 */
.ap-health{position:absolute;top:6px;left:0;right:0;margin:0 auto;z-index:6;width:calc(100% - 80px);max-width:calc(var(--ap-content,912px) - 80px);box-sizing:border-box;padding:8px 10px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));border-radius:10px;background:var(--dsw-bg-surface,#19191b);box-shadow:0 10px 28px rgba(0,0,0,.35);display:flex;flex-direction:column;gap:4px;max-height:60%;overflow:auto}
.ap-health-line{font-size:11.5px;color:var(--dsw-text-muted,#8e8e93)}
.ap-health-line.is-bad{color:#f07075}
.ap-health-row{display:flex;align-items:baseline;gap:8px;font-size:11.5px;line-height:1.7;min-width:0}
.ap-health-dot{flex:0 0 auto;width:7px;height:7px;border-radius:50%;background:#8e8e93}
.ap-health-dot.is-ok{background:#4cc38a}
.ap-health-dot.is-bad{background:#e5484d}
.ap-health-dot.is-warn{background:#d9a441}
.ap-health-name{flex:0 0 auto;min-width:74px;color:var(--dsw-text-primary,#ededed)}
.ap-health-ver{flex:0 0 auto;min-width:64px;color:var(--dsw-text-secondary,#a1a1a6);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-health-hint{flex:1 1 auto;min-width:0;color:var(--dsw-text-muted,#8e8e93);word-break:break-word}
.ap-health-bot{flex:0 0 auto;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.ap-health-hint.is-bad{color:#e5484d}
.ap-health-mem{flex:0 0 auto;max-width:46%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:#e0a83c;opacity:.85}
.ap-health-row.is-self{background:rgba(237,237,237,.10);border-radius:6px;padding:0 4px;margin:0 -4px}
/* Chip badge: closed-state signal, so "someone is working / broken" needs no click. */
.ap-chip-dot{display:none;width:6px;height:6px;border-radius:50%;margin-right:5px;vertical-align:middle}
.ap-chip-dot.work{display:inline-block;background:#e0a83c;animation:ap-pulse 1.2s ease-in-out infinite}
.ap-chip-dot.bad{display:inline-block;background:#e5484d}
.ap-health-dot.is-work{background:#e0a83c;animation:ap-pulse 1.2s ease-in-out infinite}
/* L2：自动任务与主动汇报 */
.ap-bots{margin-top:6px;padding-top:6px;border-top:1px solid var(--dsw-border,rgba(237,237,237,.06));display:flex;flex-direction:column;gap:4px}
.ap-bots-head{display:flex;align-items:center;justify-content:space-between;font-size:11px;letter-spacing:.06em;color:var(--dsw-text-muted,#8e8e93)}
.ap-bot-row{display:flex;align-items:baseline;gap:8px;font-size:11.5px;min-width:0}
.ap-bot-actions{margin-left:auto;display:flex;gap:6px;flex:0 0 auto}
.ap-bot-inbox{margin-top:4px;display:flex;flex-direction:column;gap:2px}
/* L3：角色与记忆的编辑块 */
.ap-persona{margin-top:6px;padding-top:6px;border-top:1px solid var(--dsw-border,rgba(237,237,237,.06));display:flex;flex-direction:column;gap:5px}
.ap-persona-text{width:100%;box-sizing:border-box;resize:vertical;font:inherit;font-size:11.5px;line-height:1.6;color:var(--dsw-text-primary,#ededed);background:var(--dsw-specific-input-major,rgba(237,237,237,.10));border:1px solid var(--dsw-border,rgba(237,237,237,.1));border-radius:8px;padding:6px 8px;outline:none}
.ap-persona-text:focus{border-color:var(--ap-tint-line,rgba(237,237,237,.5))}
/* 主动汇报：它是它自己跑出来的，标一下，免得被误读成你问出来的。 */
.ap-proactive{display:inline-block;margin:0 0 6px;padding:1px 6px;border-radius:4px;border:1px solid rgba(224,168,60,.45);color:#e0a83c;font-size:11px;letter-spacing:0}
.ap-actions{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}
.ap-history-search{padding:4px 14px 6px}
.ap-history-search input{width:100%;box-sizing:border-box;padding:6px 10px;border-radius:8px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));background:var(--dsw-bg-surface,rgba(237,237,237,.035));color:inherit;font:inherit;font-size:12px;outline:none}
.ap-history-search input:focus{border-color:var(--ap-tint)}
.ap-chip{padding:4px 10px;border-radius:6px;border:1px solid var(--dsw-border,rgba(237,237,237,.1));background:transparent;color:var(--dsw-text-secondary,#a1a1a6);font:inherit;font-size:12px;cursor:pointer;transition:background .12s,color .12s,border-color .12s}
.ap-chip:hover{background:rgba(237,237,237,.06);color:var(--dsw-text-primary,#ededed)}
.ap-chip:active{background:rgba(237,237,237,.12)}
.ap-chip:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#e0a83c);outline-offset:2px}
.ap-link:active{color:var(--dsw-text-primary,#ededed)}
.btn:active:not(:disabled){filter:brightness(.9)}
.ap-chip.is-on{background:rgba(224,168,60,.12);border-color:rgba(224,168,60,.4);color:#e0a83c}
.ap-drawer{flex:0 0 auto;max-height:44%;overflow:auto;padding:6px 0 10px;border-bottom:1px solid var(--dsw-border,rgba(237,237,237,.08));background:rgba(237,237,237,.03)}
.ap-body-wrap{flex:1 1 0;min-height:0;position:relative;display:flex;overflow:hidden}
/* overflow-y:auto 时 overflow-x 的 visible 会被算成 auto ⇒ 任何一点点超宽（长工具名摘要、
   长行内 code）都在消息区冒横向滚动条；这里明确锁掉横向滚动，超宽内容自己内部滚动。 */
.ap-body{flex:1 1 0;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:22px 0;display:flex;flex-direction:column;gap:16px;overflow-anchor:none}
/* One readable column, like the host's chat. Every row of the transcript AND the
   composer below it use this exact same box (same width formula, same 16px
   side gutters, both centred in the same left column), so the message column and
   the input card can never drift apart whatever the rail or the window does. */
.ap-body > .ap-turn{width:calc(100% - 80px);max-width:calc(var(--ap-content,912px) - 80px);margin:0 auto;padding:0;box-sizing:border-box}
.ap-jump{position:absolute;right:18px;bottom:14px;padding:6px 12px;border-radius:8px;border:1px solid var(--ap-tint-line);background:var(--dsw-bg-elevated,#1f1f22);color:var(--dsw-text-primary,#ededed);font-size:12px;font-weight:500;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.3);z-index:2}
.ap-body::-webkit-scrollbar{width:9px}
.ap-body::-webkit-scrollbar-thumb{background:rgba(237,237,237,.12);border-radius:9px}
.ap-empty{margin:auto;text-align:center;color:var(--dsw-text-muted,#8e8e93);font-size:13px;padding:0 20px;width:100%;max-width:560px;box-sizing:border-box}
.ap-empty-title{font-weight:600;font-size:18px;color:var(--dsw-text-primary,#ededed);margin-bottom:8px}
.ap-empty-good{font-size:13px;line-height:1.75;margin-bottom:18px;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-ex-list{display:flex;flex-direction:column;gap:10px;align-items:stretch;margin:0 auto 16px}
.ap-ex{font:inherit;font-size:13.5px;line-height:1.6;text-align:left;padding:11px 14px;border-radius:10px;cursor:pointer;border:1px solid var(--dsw-border,rgba(237,237,237,.1));background:rgba(237,237,237,.07);color:var(--dsw-text-primary,#ededed)}
.ap-ex:hover{background:rgba(237,237,237,.15);border-color:var(--ap-tint-line,rgba(237,237,237,.5))}
.ap-empty-tip{font-size:11.5px;color:var(--dsw-text-muted,#8e8e93)}
/* 报错气泡：人话结论 + 建议，原始报错折叠 */
.ap-err-title{font-weight:600}
.ap-err-fix{margin-top:3px;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-err-raw{margin-top:5px}
.ap-err-raw summary{cursor:pointer;font-size:11px;opacity:.8}
.ap-err-raw pre{margin:4px 0 0;max-height:160px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:11px;line-height:1.55;opacity:.9}
/* 总览首页：每家各一张卡。上下各一个弹性占位，内容不足时把整块推到中间，
   内容超高时占位塌成 0（不会像 justify-content:center 那样把顶部裁掉）。 */
.ap-home{flex:1 1 0;min-width:0;overflow:auto;padding:20px 28px 32px;display:flex;flex-direction:column;gap:16px}
.ap-home::before,.ap-home::after{content:'';flex:0 0 0;min-height:0}
.ap-home-head{display:flex;align-items:flex-start;gap:16px;width:100%;max-width:1120px;margin:0 auto}
.ap-home-headtext{display:flex;flex-direction:column;gap:6px;min-width:0}
.ap-home-go{margin-left:auto;flex:0 0 auto}
.ap-home-title{font-size:20px;font-weight:600;color:var(--dsw-text-primary,#ededed)}
.ap-home-sub{font-size:13px;line-height:1.7;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-home-hint{padding:7px 10px;border-radius:8px;font-size:12px;border:1px solid rgba(229,72,77,.4);background:rgba(229,72,77,.1);color:#f0a3a6;width:100%;max-width:1120px;margin:0 auto;box-sizing:border-box}
.ap-home-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;width:100%;max-width:1120px;margin:0 auto}
@media (max-width:960px){.ap-home-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:620px){.ap-home-grid{grid-template-columns:1fr}}
.ap-home-card{display:flex;flex-direction:column;gap:8px;text-align:left;font:inherit;padding:16px;border-radius:10px;cursor:pointer;border:1px solid var(--dsw-border,rgba(237,237,237,.08));background:var(--dsw-bg-surface,#19191b);color:var(--dsw-text-primary,#ededed);transition:background .12s,border-color .12s}
.ap-home-card:hover{background:#232325;border-color:rgba(237,237,237,.16)}
.ap-home-card.is-self{border-color:rgba(224,168,60,.45);grid-column:span 2}
@media (max-width:850px){.ap-home-card.is-self{grid-column:auto}}
.ap-home-card.is-off{opacity:.92}
.ap-home-card-top{display:flex;align-items:center;gap:8px}
.ap-home-icon{flex:0 0 auto;width:20px;height:20px;border-radius:5px;object-fit:contain}
.ap-home-name{font-size:14px;font-weight:500}
.ap-home-state{margin-left:auto;font-size:11.5px;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-home-good{font-size:12.5px;line-height:1.7;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-home-bad{font-size:11.5px;line-height:1.6;color:#f0a3a6}
.ap-turn{display:flex}
.ap-col{display:flex;flex-direction:column;gap:4px;min-width:0;max-width:100%}
.ap-turn.is-user .ap-col{flex:1 1 100%;width:100%;align-items:flex-end}
.ap-turn.is-user{justify-content:flex-end}
.ap-bubble{border-radius:12px;padding:10px 13px;font-size:13px;line-height:1.68;word-break:break-word;overflow-wrap:anywhere}
.ap-bubble.is-user{max-width:92%;background:var(--ap-tint-soft);border:1px solid var(--ap-tint-line);white-space:pre-wrap}
.ap-bubble.is-assistant{max-width:93%;background:var(--dsw-bg-surface,rgba(237,237,237,.035));border:1px solid var(--dsw-border,rgba(237,237,237,.08))}
.ap-act{display:flex;flex-direction:column;gap:6px;margin:0 0 10px}
.ap-act-head{display:flex;align-items:center;gap:6px;width:100%;min-width:0;padding:4px 8px;border:1px solid var(--dsw-border,rgba(237,237,237,.06));border-radius:8px;background:rgba(237,237,237,.07);color:var(--dsw-text-secondary,#a1a1a6);font:inherit;font-size:11.5px;cursor:pointer;text-align:left}
.ap-act-head:hover{background:rgba(237,237,237,.06)}
.ap-act-head.is-open{border-color:var(--ap-tint-line,rgba(237,237,237,.4))}
.ap-act-chevron{flex:0 0 auto;width:10px;color:var(--ap-tint);font-size:11px;line-height:1}
/* 工具名摘要可能很长（mcp__zhinao__agent_browser_open · Bash ×29 …）：可收缩 + 省略号，
   不再把 .ap-body 撑出横向滚动条；手机上一行放不下也不会溢出屏幕。 */
.ap-act-summary{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ap-act-live{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.ap-act-body{display:flex;flex-direction:column;gap:8px;padding:6px 10px;border-left:1px solid var(--dsw-border,rgba(237,237,237,.08));margin-left:6px}
.ap-act-label{font-size:11px;letter-spacing:.04em;color:var(--dsw-text-muted,#8e8e93);margin-bottom:2px}
.ap-act-think-text{font-size:11.5px;line-height:1.7;color:var(--dsw-text-secondary,#a1a1a6);white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto}
.ap-act-tools{display:flex;flex-direction:column;gap:2px}
/* Reasoning: folded by default, readable in one click (its own row, not buried
   inside the tool fold, because "how did it think" is a different question). */
.ap-think-block{margin:0 0 8px}
.ap-think-head{display:flex;align-items:center;gap:6px;padding:2px 0;border:0;background:none;color:var(--dsw-text-muted,#8e8e93);font:inherit;font-size:11.5px;cursor:pointer;text-align:left}
.ap-think-head:hover,.ap-think-head.is-open{color:var(--dsw-text-secondary,#a1a1a6)}
.ap-think-chevron{flex:0 0 auto;width:10px;font-size:11px;line-height:1;color:var(--ap-tint)}
.ap-think-live{letter-spacing:2px;opacity:.7;animation:ap-pulse 1.4s ease-in-out infinite}
.ap-think-body{margin:4px 0 2px;padding:8px 10px;border-left:2px solid var(--ap-tint-line,rgba(237,237,237,.4));border-radius:0 8px 8px 0;background:rgba(237,237,237,.035);color:var(--dsw-text-secondary,#a1a1a6);font-size:12px;line-height:1.72;white-space:pre-wrap;word-break:break-word;max-height:340px;overflow:auto}
@keyframes ap-pulse{0%,100%{opacity:.28}50%{opacity:.85}}
/* Permission gate: the CLI is parked until this card is answered. */
.ap-approval{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin:0 0 8px;padding:8px 10px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));border-radius:10px;background:rgba(237,237,237,.04)}
.ap-approval.is-pending{border-color:var(--ap-tint-line,rgba(237,237,237,.5))}
.ap-approval-head{display:flex;align-items:center;gap:6px}
.ap-approval-mark{flex:0 0 auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;opacity:.9}
.ap-approval.is-allow .ap-approval-mark{color:#4cc38a}
.ap-approval.is-deny .ap-approval-mark,.ap-approval.is-timeout .ap-approval-mark{color:#e5484d}
.ap-approval-title{font-size:12px;font-weight:600;color:var(--dsw-text-primary,#ededed)}
.ap-approval-detail{flex:1 1 100%;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:var(--dsw-text-secondary,#a1a1a6);word-break:break-all}
.ap-approval-state{margin-left:auto;flex:0 0 auto;font-size:11px;color:var(--dsw-text-muted,#8e8e93)}
.ap-approval-args{flex:1 1 100%;font-size:11px;color:var(--dsw-text-muted,#8e8e93)}
.ap-approval-args summary{cursor:pointer;outline:none}
.ap-approval-args pre{margin:4px 0 0;max-height:180px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:11px;line-height:1.6}
.ap-approval-actions{display:flex;gap:8px;margin-left:auto}
.ap-approval-btn{font:inherit;font-size:11.5px;padding:3px 14px;border-radius:7px;cursor:pointer;border:1px solid var(--dsw-border,rgba(237,237,237,.16));background:rgba(237,237,237,.05);color:var(--dsw-text-primary,#ededed)}
.ap-approval-btn.is-allow:hover{background:rgba(76,195,138,.18);border-color:rgba(76,195,138,.5)}
.ap-approval-btn.is-deny:hover{background:rgba(229,72,77,.16);border-color:rgba(229,72,77,.5)}
/* Working indicator: in the panel header (next to the agent's name) and in the
   sidebar row's icon slot, which is the only part of that row a plugin owns. */
.ap-work-spin{flex:0 0 auto;width:11px;height:11px;border-radius:50%;border:1.6px solid rgba(237,237,237,.14);border-top-color:var(--dsw-text-primary,#ededed);animation:ap-spin .85s linear infinite}
.ap-side{position:relative;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px}
/* 忙碌时：图标本身呼吸 + 一枚实心亮点压在图标右上角。
   ★ 从「细弧线」改成「实心点 + 双向描边」：遥测得环确实在屏幕上（16×16、可见、没被盖），
     而选中那一行宿主会换底色/外观 ⇒ 青色细弧在那层底上等于消失。
     实心点配「暗描边 + 亮描边」，深底浅底都不会糊掉。 */
.ap-side.is-busy > svg, .ap-side.is-busy > img{animation:ap-pulse 1.1s ease-in-out infinite}
.ap-side-ring{position:absolute;right:-1px;top:-1px;width:7px;height:7px;border-radius:50%;background:#e0a83c;border:1px solid rgba(0,0,0,.6);box-shadow:0 0 0 2px #141415;animation:ap-pulse 1.1s ease-in-out infinite;pointer-events:none}
/* 兜底浮标：图标格被宿主换掉/裁成 0 可见面积时，转环改画到 body 上（fixed，锚定整行右侧），
   这样「点开该面板转圈就没」不再取决于宿主怎么渲染那一行。 */
.ap-side-float{position:fixed;z-index:2147483000;width:14px;height:14px;border-radius:50%;border:1.8px solid transparent;border-top-color:#e0a83c;border-right-color:rgba(224,168,60,.45);animation:ap-spin .85s linear infinite;pointer-events:none;filter:drop-shadow(0 0 3px rgba(224,168,60,.55))}
/* 塔台的「谁在飞」：不依赖侧栏那一行（那行归宿主，我们只借了个图标位），
   也不放在右下角（那里和输入框/状态栏挤在一起容易看不见）——
   放在左下角侧栏底部的空白处：不压页头品牌字、不盖对话正文，点进任何面板都看得见谁在干活。 */
.ap-hud{position:fixed;left:8px;bottom:48px;z-index:2147482000;display:none;flex-direction:column;gap:6px;align-items:flex-start;pointer-events:none;max-width:216px}
.ap-hud-chip{display:flex;align-items:center;gap:6px;padding:5px 9px;border-radius:8px;font-size:11px;line-height:1;color:var(--dsw-text-primary,#ededed);background:var(--dsw-bg-surface,#19191b);border:1px solid var(--dsw-border,rgba(237,237,237,.14));box-shadow:0 4px 12px rgba(0,0,0,.3);max-width:100%;box-sizing:border-box;white-space:nowrap;overflow:hidden}
.ap-hud-dot{width:8px;height:8px;border-radius:50%;border:1.6px solid rgba(224,168,60,.3);border-top-color:#e0a83c;animation:ap-spin .85s linear infinite}
.ap-hud-chip b{font-weight:600;letter-spacing:.02em}
.ap-hud-time{opacity:.62;font-variant-numeric:tabular-nums}
@keyframes ap-spin{to{transform:rotate(360deg)}}
.ap-tool-row{display:flex;gap:8px;font-size:11px;line-height:1.7;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;min-width:0}
/* Plan / to-do card: the agent's own checklist, in the panel's own skin. */
.ap-todo{border:1px solid var(--dsw-border,rgba(237,237,237,.08));border-radius:10px;background:rgba(237,237,237,.03);padding:8px 10px;margin:0 0 8px;display:flex;flex-direction:column;gap:3px}
.ap-todo-head{display:flex;align-items:center;justify-content:space-between;font-size:11px;letter-spacing:.06em;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;margin-bottom:2px}
.ap-todo-count{opacity:.8}
.ap-todo-item{display:flex;gap:7px;font-size:12px;line-height:1.65;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-todo-mark{flex:0 0 12px;text-align:center;color:var(--dsw-text-muted,#8e8e93)}
.ap-todo-item.is-doing{color:var(--dsw-text-primary,#ededed)}
.ap-todo-item.is-doing .ap-todo-mark{color:#d9a441}
.ap-todo-item.is-done{color:var(--dsw-text-muted,#8e8e93);text-decoration:line-through;text-decoration-color:rgba(237,237,237,.5)}
.ap-todo-item.is-done .ap-todo-mark{color:#4cc38a}
.ap-tool-glyph{flex:0 0 auto;width:16px;text-align:center;color:var(--dsw-text-muted,#8e8e93);opacity:.9}
.ap-tool-name{flex:0 0 auto;color:var(--ap-tint)}
.ap-tool-detail{flex:1 1 auto;min-width:0;color:var(--dsw-text-muted,#8e8e93);white-space:pre-wrap;word-break:break-all}
.ap-act-body .ap-diffs{margin-top:0}
.ap-err{margin-top:7px;font-size:11.5px;color:#e5484d}
.ap-notice{margin-top:6px;font-size:11px;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-foot{margin-top:7px;text-align:right;font-size:11px;color:var(--dsw-text-muted,#8e8e93)}
.ap-md>:first-child{margin-top:0}
.ap-md>:last-child{margin-bottom:0}
.ap-md a{color:var(--ap-tint)}
/* ★ 2026-12-31 数学公式（KaTeX）容器与一点留白；KaTeX 自己的样式由 katex.css 提供 */
.ap-katex{display:inline-block;vertical-align:middle;max-width:100%}
.ap-katex-block{display:block;margin:6px 0;overflow-x:auto;overflow-y:hidden}
.ap-katex .katex{font-size:1.02em}
.ap-katex-block .katex-display{margin:0}
@media (prefers-reduced-motion: reduce){.ap-work-spin,.ap-think-live,.ap-chip-dot.work,.ap-health-dot.is-work{animation:none!important}}
/* ★ 2026-12-31 代码高亮（highlight.js）：暗色主题配色，随面板深色底 */
.ap-code .hljs{background:transparent;color:#e6e6e6}
.ap-code .hljs-comment,.ap-code .hljs-quote{color:#7a7f8a;font-style:italic}
.ap-code .hljs-keyword,.ap-code .hljs-selector-tag,.ap-code .hljs-meta .hljs-keyword,.ap-code .hljs-doctag,.ap-code .hljs-name{color:#c792ea}
.ap-code .hljs-string,.ap-code .hljs-regexp,.ap-code .hljs-addition,.ap-code .hljs-attribute,.ap-code .hljs-meta .hljs-string{color:#a5d6a7}
.ap-code .hljs-number,.ap-code .hljs-literal,.ap-code .hljs-variable,.ap-code .hljs-template-variable,.ap-code .hljs-type,.ap-code .hljs-selector-attr,.ap-code .hljs-selector-pseudo{color:#f78c6c}
.ap-code .hljs-title,.ap-code .hljs-section,.ap-code .hljs-title.function_{color:#82aaff}
.ap-code .hljs-title.class_,.ap-code .hljs-title.class{color:#ffcb6b}
.ap-code .hljs-attr,.ap-code .hljs-property,.ap-code .hljs-params{color:#82aaff}
.ap-code .hljs-built_in,.ap-code .hljs-symbol,.ap-code .hljs-bullet,.ap-code .hljs-link{color:#89ddff}
.ap-code .hljs-deletion{color:#ef9a9a}
.ap-code .hljs-emphasis{font-style:italic}
.ap-code .hljs-strong{font-weight:700}
.ap-code{position:relative;margin:0 0 8px}
.ap-code-lang{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.4;color:var(--dsw-text-muted,#8e8e93);padding:0 0 2px 2px;user-select:none}
.ap-code pre{margin:0!important;padding-right:58px!important}
.ap-code-copy{position:absolute;top:6px;right:6px;padding:2px 8px;border-radius:6px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));background:var(--dsw-bg-surface,#19191b);color:var(--dsw-text-secondary,#a1a1a6);font:inherit;font-size:11px;line-height:1.5;cursor:pointer;opacity:1;transition:color .12s,border-color .12s;z-index:1}
.ap-code:hover .ap-code-copy,.ap-code-copy:focus-visible{opacity:1}
.ap-code-copy:hover{color:var(--dsw-text-primary,#ededed)}
.ap-code-copy.is-done{color:#4cc38a;border-color:rgba(76,195,138,.5);opacity:1}
.ap-diffs{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.ap-diff{border:1px solid var(--dsw-border,rgba(237,237,237,.25));border-radius:8px;overflow:hidden;background:rgba(237,237,237,.035)}
.ap-diff-head{display:flex;align-items:center;gap:10px;padding:6px 10px;cursor:pointer;font-size:11.5px;border-bottom:1px solid var(--dsw-border,rgba(237,237,237,.06))}
.ap-diff-head:hover{background:rgba(237,237,237,.1)}
.ap-diff-path{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-diff-stat{color:var(--dsw-text-muted,#8e8e93);white-space:nowrap}
.ap-diff-toggle{color:var(--ap-tint);white-space:nowrap}
.ap-diff-body{margin:0;padding:6px 0;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.6}
.ap-diff-line{padding:0 10px;white-space:pre}
.ap-diff-line.is-add{background:rgba(76,195,138,.14);color:#9ed9b9}
.ap-diff-line.is-del{background:rgba(229,72,77,.14);color:#f0a3a6}
.ap-diff-line.is-same{color:var(--dsw-text-muted,#8e8e93)}
.ap-compose{flex:0 0 auto;padding:10px 18px 14px;border-top:1px solid var(--dsw-border,rgba(237,237,237,.08));display:flex;flex-direction:column;gap:8px}
.ap-controls{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;font-size:11.5px;color:var(--dsw-text-muted,#8e8e93);min-width:0}
.ap-label{white-space:nowrap;flex:0 0 auto}
.ap-model{width:220px;max-width:min(48vw,320px);min-width:0;padding:4px 8px;border-radius:7px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));background:var(--dsw-specific-input-major,rgba(237,237,237,.04));color:var(--dsw-text-primary,#ededed);font:inherit;font-size:11.5px;text-overflow:ellipsis;cursor:pointer}
.ap-model-input{cursor:text;width:200px}
/* v107：模型 + 思考深度二合一按钮 */
.ap-mpick{display:inline-flex;align-items:center;gap:6px;width:auto;max-width:min(60vw,380px)}
.ap-mpick-txt{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ap-mpick-think{flex:0 0 auto;font-size:11px;opacity:.72;white-space:nowrap}
.ap-mpick-caret{flex:0 0 auto;font-size:11px;opacity:.6}
.ap-mpick.is-on{border-color:var(--ap-tint,#a1a1a6)}
.ap-note{flex:1 1 120px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right}
.ap-perm{min-width:0;max-width:170px}
.ap-perm{padding:4px 6px;border-radius:7px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));background:var(--dsw-specific-input-major,rgba(237,237,237,.04));color:var(--dsw-text-primary,#ededed);font:inherit;font-size:11.5px;cursor:pointer;max-width:210px}
.ap-model:focus{outline:none;border-color:var(--ap-tint)}
.ap-model option,.ap-perm option{background:var(--dsw-bg-surface,#19191b);color:var(--dsw-text-primary,#ededed)}
.ap-think{padding:4px 6px;border-radius:7px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));background:var(--dsw-specific-input-major,rgba(237,237,237,.04));color:var(--dsw-text-primary,#ededed);font:inherit;font-size:11.5px;cursor:pointer;max-width:150px}
.ap-row2{display:flex;gap:8px;align-items:flex-end}
.ap-textarea{flex:1 1 auto;resize:none;padding:9px 11px;border-radius:9px;border:1px solid var(--dsw-border,rgba(237,237,237,.12));background:var(--dsw-bg-surface,rgba(237,237,237,.035));color:inherit;font:inherit;font-size:13px;line-height:1.55;box-sizing:border-box;transition:border-color .15s}
.ap-textarea:focus{outline:none;border-color:var(--ap-tint)}
.ap-compose .ap-textarea{border:none;background:none;padding:6px 10px 2px;min-height:46px;max-height:180px;font-size:13.5px;line-height:1.6}
.ap-compose .ap-textarea:focus{outline:none;border:none}
.ap-send{margin-left:auto;flex:0 0 auto;width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;padding:0;border-radius:8px;border:1px solid transparent;font:inherit;cursor:pointer;background:var(--pt-accent,#e0a83c);color:#141415;transition:background .15s,border-color .15s,color .15s}
.ap-send svg{display:block;pointer-events:none}
.ap-send-square{width:10px;height:10px;border-radius:2px;background:currentColor;display:block}
.ap-send:hover:enabled{background:#e8b855}
.ap-send:disabled{background:rgba(237,237,237,.05);border-color:var(--dsw-border,rgba(237,237,237,.1));color:var(--dsw-text-muted,#8e8e93);cursor:default}
.ap-send.is-stop{background:#e5484d;color:#fff}
.ap-send.is-stop:hover:enabled{background:#ef5a5f}
/* One visual language for all five agents: they should read exactly like the
   host's own chat. Identity comes from the header icon, not from font tricks. */
.ap-panel{--ap-radius:10px;--ap-content:var(--dsh-chat-content-width,912px)}
/* The left column owns the transcript, the composer and the status line, so all
   three are centred against the same box — the rail is a sibling, not an offset. */
.ap-left{flex:1 1 auto;min-width:0;min-height:0;display:flex;flex-direction:column}
.ap-textarea{border-radius:var(--ap-radius,9px)}
/* Structure: the assistant answers on the canvas (official-app style); only a
   user turn gets a card. The right rail is the panel's own detail column. */
.ap-bubble.is-assistant{background:transparent;border:none;border-radius:0;padding:2px 0;max-width:100%;font-size:13.5px;line-height:1.72}
.ap-bubble.is-user{max-width:92%;border-radius:14px;padding:9px 13px}
.ap-main{flex:1 1 auto;min-width:0;display:flex;min-height:0}
.ap-rail{flex:0 0 286px;min-width:0;border-left:1px solid var(--dsw-border,rgba(237,237,237,.08));padding:14px;overflow:auto;display:flex;flex-direction:column;gap:12px;background:rgba(237,237,237,.03)}
.ap-rail-lead{font-size:11.5px;line-height:1.65;color:var(--dsw-text-muted,#8e8e93);padding-bottom:10px;border-bottom:1px solid var(--dsw-border,rgba(237,237,237,.08))}
.ap-rail-title{font-size:11px;letter-spacing:.08em;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-threads{display:flex;flex-direction:column;gap:2px;margin:2px 0 4px}
.ap-thread{display:flex;align-items:center;gap:8px;padding:4px 6px;border:none;border-radius:6px;background:none;color:var(--dsw-text-secondary,#a1a1a6);font:inherit;font-size:11.5px;text-align:left;cursor:pointer}
.ap-thread:hover{background:rgba(237,237,237,.05);color:var(--dsw-text-primary,#ededed)}
.ap-thread.is-on{background:rgba(237,237,237,.07);color:var(--dsw-text-primary,#ededed)}
.ap-thread-bar{flex:0 0 auto;width:12px;height:2px;border-radius:1px;background:currentColor;opacity:.6}
.ap-thread.is-on .ap-thread-bar{opacity:1}
.ap-thread-run{flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:#e0a83c;margin-left:auto;box-shadow:0 0 0 2px rgba(224,168,60,.2)}
.ap-thread-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* Width handles: two 10px col-resize strips just outside the content column,
   exactly like the host's transcript. They are invisible on purpose — the
   cursor is the affordance — and they sit in the wrap (not the scrollport, so
   they never extend the scroll range). */
/* ★ 拖动条：命中区收到 8px，并整体再往外挪 12px —— 否则它紧贴内容左沿，
   想从第一个字开始选词时鼠标一落就被它当成「拖宽度」。留出的 12px 空隙就是给选词用的。 */
.ap-grip{position:absolute;top:0;bottom:0;z-index:3;cursor:col-resize;width:8px}
/* 终端模式下不需要左右拉条（终端自己会跟着容器重排），藏掉免得抢鼠标 */
.ap-body-wrap.is-term > .ap-grip{display:none}
.ap-grip[data-side="left"]{right:calc(50% + min(var(--ap-content,912px) - 80px, 100% - 80px) / 2 + 12px)}
.ap-grip[data-side="right"]{left:calc(50% + min(var(--ap-content,912px) - 80px, 100% - 80px) / 2 + 12px)}
.ap-grip::after{content:'';position:absolute;top:0;bottom:0;left:50%;width:2px;margin-left:-1px;border-radius:1px;background:transparent;transition:background .12s}
.ap-grip:hover::after,.ap-grip.is-drag::after{background:var(--dsw-text-secondary,#a1a1a6)}
/* 右侧「提问刻度」：一列横杠，每根代表一次提问；你正在读的那根高亮，点一根跳过去。
   ★ 右移出 24px：对话列自己有滚动条（约 12–16px），刻度压上去就抢滚动条了。 */
.ap-mmap{position:absolute;right:24px;top:50%;transform:translateY(-50%);max-height:70%;display:flex;flex-direction:column;align-items:flex-end;gap:4px;z-index:5;overflow:hidden;padding:2px 0}
.ap-mtick{position:relative;flex:0 0 auto;width:9px;height:3px;border-radius:2px;border:none;padding:0;background:rgba(237,237,237,.58);cursor:pointer;transition:width .12s ease,background .12s ease}
.ap-mtick::after{content:'';position:absolute;left:0;right:0;top:-9px;bottom:-9px}
.ap-mtick:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#e0a83c);outline-offset:4px}
.ap-mtick:hover{width:13px;background:var(--dsw-text-secondary,#a1a1a6)}
.ap-mtick.is-on{width:13px;background:#e0a83c;}
.ap-rail-row{display:flex;gap:10px;justify-content:space-between;align-items:baseline;font-size:11.5px}
.ap-rail-key{color:var(--dsw-text-muted,#8e8e93);flex:0 0 auto}
.ap-rail-val{color:var(--dsw-text-secondary,#a1a1a6);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right}
.ap-rail-file{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:var(--dsw-text-secondary,#a1a1a6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 0}
/* Composer, matched to the host's own rules (read out of app.asar):
   centered card, max-width = the chat content width, radius-xl, a 1px border,
   the input surface colour and shadow-lv2. */
.ap-compose{width:calc(100% - 80px);max-width:calc(var(--ap-content,912px) - 80px);margin:8px auto 12px;padding:2px;border:1px solid var(--dsw-border,rgba(237,237,237,.1));border-radius:var(--dsw-radius-xl,14px);background:var(--dsw-specific-input-major,rgba(237,237,237,.035));box-shadow:var(--dsw-shadow-lv2,0 2px 10px rgba(0,0,0,.16));display:flex;flex-direction:column;gap:2px;box-sizing:border-box;overflow:hidden}
.ap-toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:2px 6px 4px}
.ap-tool{width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;border:none;border-radius:8px;background:none;color:var(--dsw-text-muted,#8e8e93);font-size:15px;line-height:1;cursor:pointer}
.ap-tool:hover:enabled,.ap-tool.is-on{background:rgba(237,237,237,.06);color:var(--dsw-text-primary,#ededed)}
.ap-tool:disabled{opacity:.45;cursor:default}
.ap-row2{display:flex;gap:8px;align-items:flex-end}
.ap-queue{display:flex;flex-direction:column;gap:4px;padding:2px 4px 6px}.ap-queue-item{display:flex;align-items:center;gap:6px;padding:4px 8px;border-radius:8px;border:1px dashed var(--dsw-border,rgba(237,237,237,.12));background:rgba(237,237,237,.035);font-size:11.5px;color:var(--dsw-text-secondary,#a1a1a6)}
/* Native terminal tab: the CLI's own TUI, our frame around it. */
.ap-term{flex:1 1 auto;min-width:0;min-height:0;height:100%;display:flex;flex-direction:column;padding:6px 10px 10px;box-sizing:border-box}
/* Terminal mode: pin the pane to the whole box instead of trusting flex sizing —
   that is what "the terminal only fills half the pane" came from. The grips are
   absolutely positioned with a higher z-index, so dragging still works. */
.ap-body-wrap.is-term > .ap-term{position:absolute;inset:0;height:auto}
.ap-term-bar{flex:0 0 auto;display:flex;align-items:center;gap:6px;padding:2px 2px 6px;font-size:11px;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-term-dot{width:7px;height:7px;border-radius:50%;background:#4cc38a;flex:0 0 auto}
.ap-term-host{flex:1 1 auto;min-height:0;background:#0e1015;border:1px solid var(--dsw-border,rgba(237,237,237,.1));border-radius:10px;padding:4px 2px 2px 6px;overflow:hidden}
.ap-term-host .xterm{height:100%}
.ap-spacer{flex:1 1 auto}
/* 回看：同一块区域换成纯文本，可以自由滚动/复制 */
.ap-term-log{flex:1 1 auto;min-height:0;overflow:auto;white-space:pre-wrap;word-break:break-word;background:#0e1015;border:1px solid var(--dsw-border,rgba(237,237,237,.1));border-radius:10px;padding:8px 10px;color:#ededed;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55}
.ap-queue-num{flex:0 0 auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:var(--dsw-text-muted,#8e8e93)}
.ap-queue-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ap-queue-btn{flex:0 0 auto;width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;border:none;border-radius:6px;background:none;color:var(--dsw-text-muted,#8e8e93);font-size:13px;line-height:1;cursor:pointer}
.ap-queue-btn:hover{background:rgba(237,237,237,.07);color:var(--dsw-text-primary,#ededed)}
.ap-attachments{display:flex;flex-wrap:wrap;gap:6px}
.ap-att{position:relative;width:58px;height:58px;border-radius:8px;overflow:hidden;border:1px solid var(--dsw-border,rgba(237,237,237,.1))}
.ap-att img{width:100%;height:100%;object-fit:cover;display:block}
.ap-att-x{position:absolute;top:2px;right:2px;width:16px;height:16px;border-radius:50%;border:none;background:rgba(0,0,0,.62);color:#fff;font:inherit;font-size:11px;line-height:1;cursor:pointer;padding:0}
.ap-att-img{max-width:180px;max-height:140px;border-radius:8px;display:block}
.ap-attach{align-self:flex-end}
.ap-status{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;padding:5px 18px 7px;font-size:11px;color:var(--dsw-text-muted,#8e8e93);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-status-bit{white-space:nowrap}
.ap-status-bit + .ap-status-bit::before{content:''}
.ap-turn-actions{display:flex;gap:2px;padding:2px 0 0;opacity:.55;transition:opacity .15s}
.ap-turn:hover .ap-turn-actions,.ap-turn-actions:hover,.ap-turn-actions:focus-within{opacity:1}
.ap-link{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:none;border-radius:4px;background:none;color:var(--dsw-text-muted, #8e8e93);cursor:pointer;transition:color .12s,background .12s}
.ap-link:hover{background:rgba(237,237,237,.06);color:var(--dsw-text-secondary, #475569)}
.ap-link:focus-visible{outline:1px solid var(--dsw-text-muted, #8e8e93);outline-offset:1px}
/* ── 全局搜索 / 命令面板（Ctrl/⌘+K，2027-01-01）────────────── */
.ap-cmdk-backdrop{position:fixed;inset:0;z-index:2147483550;background:rgba(0,0,0,.58);display:flex;align-items:flex-start;justify-content:center;padding:min(12vh,96px) 16px 16px;box-sizing:border-box}
.ap-cmdk{width:min(620px,100%);max-height:min(72vh,620px);display:flex;flex-direction:column;box-sizing:border-box;background:var(--dsw-bg-surface,#19191b);border:1px solid var(--dsw-border,rgba(237,237,237,.14));border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,.55);overflow:hidden;color:var(--dsw-text-primary,#ededed);font-size:13px}
.ap-cmdk-head{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--dsw-border,rgba(237,237,237,.08))}
.ap-cmdk-input{flex:1 1 auto;min-width:0;border:0;outline:0;background:none;color:inherit;font:inherit;font-size:14px;line-height:1.4}
.ap-cmdk-input::placeholder{color:var(--dsw-text-muted,#8e8e93)}
.ap-cmdk-esc{flex:0 0 auto;font-size:11px;color:var(--dsw-text-muted,#8e8e93);border:1px solid var(--dsw-border,rgba(237,237,237,.12));border-radius:6px;padding:2px 6px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ap-cmdk-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px}
.ap-cmdk-group{padding:8px 8px 4px;font-size:11px;color:var(--dsw-text-muted,#8e8e93);letter-spacing:.04em}
.ap-cmdk-row{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:7px 9px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.ap-cmdk-row:hover,.ap-cmdk-row.is-on{background:rgba(237,237,237,.08)}
.ap-cmdk-ico{flex:0 0 auto;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-text-muted,#8e8e93)}
.ap-cmdk-text{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
.ap-cmdk-title{font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ap-cmdk-sub{font-size:11px;color:var(--dsw-text-muted,#8e8e93);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ap-cmdk-meta{flex:0 0 auto;font-size:11px;color:var(--dsw-text-muted,#8e8e93);white-space:nowrap}
.ap-cmdk-empty{padding:24px 12px;text-align:center;color:var(--dsw-text-muted,#8e8e93);font-size:12px}
.ap-cmdk-foot{flex:0 0 auto;display:flex;gap:14px;padding:8px 14px;border-top:1px solid var(--dsw-border,rgba(237,237,237,.08));font-size:11px;color:var(--dsw-text-muted,#8e8e93)}
.ap-cmdk-foot b{font-weight:500;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-notify-pop{position:fixed;right:14px;bottom:14px;z-index:2147483560;width:min(320px,calc(100vw - 28px));box-sizing:border-box;padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-border,rgba(237,237,237,.14));background:var(--dsw-bg-surface,#19191b);box-shadow:0 16px 48px rgba(0,0,0,.5);color:var(--dsw-text-primary,#ededed);font-size:12px;line-height:1.6}
.ap-notify-pop h3{margin:0 0 4px;font-size:13px;font-weight:600}
.ap-notify-pop p{margin:0 0 10px;color:var(--dsw-text-secondary,#a1a1a6)}
.ap-notify-pop .ap-notify-actions{display:flex;gap:8px;justify-content:flex-end}
.ap-notify-btn{border:1px solid var(--dsw-border,rgba(237,237,237,.14));border-radius:7px;background:none;color:inherit;font:inherit;font-size:12px;padding:5px 10px;cursor:pointer}
.ap-notify-btn.pri{background:#e0a83c;border-color:#e0a83c;color:#141415;font-weight:600}
/* ── 手机适配（2027-01-01）────────────────────────────────── */
.ap-rail-close{display:none;align-self:flex-end;border:1px solid var(--dsw-border,rgba(237,237,237,.14));border-radius:7px;background:none;color:var(--dsw-text-secondary,#a1a1a6);font:inherit;font-size:12px;padding:5px 10px;cursor:pointer}
@media (max-width:850px){
  .ap-panel{height:100%;max-height:100dvh;min-height:0}
  .ap-left{min-height:0}
  .ap-body-wrap{flex:1 1 0;min-height:0}
  .ap-rail-close{display:inline-flex}
  .ap-head{padding:calc(8px + env(safe-area-inset-top)) 12px 8px;gap:6px;flex-wrap:wrap}
  .ap-title{font-size:13px;white-space:nowrap;flex:0 0 auto}
  .ap-brand{display:none}
  .ap-status{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;background:none;padding:0}
  .ap-actions{margin-left:0;flex:1 1 100%;gap:4px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch}
  .ap-actions::-webkit-scrollbar{display:none}
  .ap-actions .ap-chip{flex:0 0 auto;white-space:nowrap}
  .ap-chip{padding:5px 8px;font-size:11.5px}
  .ap-drawer{max-height:52%}
  .ap-body > .ap-turn{width:calc(100% - 20px);max-width:100%}
  .ap-body{padding:12px 0}
  .ap-statusline{width:calc(100% - 20px);max-width:100%;margin:0 auto 6px;padding:0 2px;gap:4px 8px;font-size:10.5px;flex:0 0 auto}
  .ap-compose{width:calc(100% - 16px);max-width:none;margin:6px auto calc(8px + env(safe-area-inset-bottom));border-radius:12px;flex:0 0 auto}
  .ap-textarea,.ap-compose .ap-textarea{font-size:16px}
  /* 手机端 placeholder 单独缩小一号：16px 的提示语在窄屏会折两行，把 46px 的输入框撑成半截（上下各被裁掉一半） */
  .ap-compose .ap-textarea::placeholder{font-size:13px;line-height:1.4;letter-spacing:0}
  /* 手机端提示文案（placeholder / 空态）在 JS 里按 isMobileUi() 切换，这里只管样式 */
  .ap-grip{display:none}
  .ap-mmap{display:none}
  .ap-rail{position:absolute;top:0;right:0;bottom:0;z-index:7;width:min(86vw,320px);background:var(--dsw-bg-surface,#19191b);box-shadow:-12px 0 32px rgba(0,0,0,.45)}
  .ap-rail-lead{display:none}
  .ap-health{width:calc(100% - 16px);max-width:100%}
  .ap-bubble.is-user{max-width:100%}
  .ap-plus{width:min(300px,calc(100vw - 16px))}
  .ap-mp{width:min(340px,calc(100vw - 16px))}
  .ap-mp,.ap-mp-list{overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
  .ap-mp-list{touch-action:pan-y}
  .ap-mp-input,.ap-cmdk-input,.ap-history-search input{font-size:16px}
  /* 输入框工具栏：手机上一行放下（＋ / 模型 / 权限 / 发送），不再挤成两行；隐藏占位的 note 与换行提示 */
  .ap-toolbar{flex-wrap:nowrap;gap:4px;padding:2px 4px 4px}
  .ap-tool{flex:0 0 auto;width:30px;height:30px}
  .ap-mpick{max-width:min(46vw,190px);min-width:0;flex:1 1 auto;overflow:hidden}
  .ap-mpick-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
  .ap-mpick-think{display:none}
  .ap-perm{max-width:34vw;flex:0 1 34vw;font-size:11px;overflow:hidden;text-overflow:ellipsis}
  .ap-note{display:none}
  .ap-send{flex:0 0 auto;width:30px;height:30px}
}
@media (hover:none){
  .ap-turn-actions{opacity:1}
}
`;

    const timeAgo = (ms) => {
      const diff = Math.max(0, Date.now() - Number(ms || 0));
      if (diff < 60_000) return '刚刚';
      if (diff < 3_600_000) return `${Math.round(diff / 60_000)} 分钟前`;
      if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} 小时前`;
      return `${Math.round(diff / 86_400_000)} 天前`;
    };

    const threadTitle = (thread) => thread.title
      || (thread.messages.find((message) => message.role === 'user') || {}).text?.slice(0, 60)
      || '未命名';

    /* ── 交付产物：agent 交回来的文件直接在面板里看 ────────────────────────────
       图片点一下放大、视频直接播、网页 / PDF 内嵌、文本内联，其它给下载。
       只读：文件由宿主的 /dsh-ai-panel/file 提供（限定工作目录 + 白名单类型），
       面板自己一个字节都不写。类型表与抽路径规则和 artifacts.js 保持一致
       （浏览器端不能 import 它，所以这里有一份同样的规则）。 */

    const ARTIFACT_KINDS = (() => {
      const groups = {
        image: 'png jpg jpeg gif webp bmp avif svg ico',
        video: 'mp4 webm mov m4v mkv',
        audio: 'mp3 wav m4a ogg flac',
        pdf: 'pdf',
        html: 'html htm',
        text: 'txt md markdown csv log json jsonc yaml yml xml toml ini',
        code: 'js ts tsx jsx py go rs java c cpp h hpp cs rb php sh ps1 bat sql',
        office: 'docx xlsx pptx doc xls ppt odt ods odp',
        archive: 'zip 7z rar tar gz tgz bz2',
      };
      const table = Object.create(null);
      for (const [kind, list] of Object.entries(groups)) {
        for (const ext of list.split(' ')) table[ext] = kind;
      }
      return table;
    })();

    const artifactKind = (filePath) => {
      const name = String(filePath || '').split(/[\\/]/).pop() || '';
      const dot = name.lastIndexOf('.');
      return dot > 0 ? ARTIFACT_KINDS[name.slice(dot + 1).toLowerCase()] || null : null;
    };
    const artifactName = (filePath) => String(filePath || '').split(/[\\/]/).pop() || String(filePath || '');
    const artifactUrl = (filePath, download) => `/dsh-ai-panel/file?path=${encodeURIComponent(filePath)}${download ? '&dl=1' : ''}`;
    const artifactSize = (bytes) => {
      const count = Number(bytes) || 0;
      if (count < 1024) return `${count} B`;
      if (count < 1024 * 1024) return `${(count / 1024).toFixed(1)} KB`;
      if (count < 1024 * 1024 * 1024) return `${(count / 1024 / 1024).toFixed(1)} MB`;
      return `${(count / 1024 / 1024 / 1024).toFixed(2)} GB`;
    };

    /* ── 产物卡片的「长相」（2026-12-17 晚）──────────────────────────────────────────
       用户：「你可以看到你自己的 ui 输出和产物交付的样式吗？他们的怎么看着就那么的别扭呢？」
       派塔台早先的卡片是一条 mono 文件名 + 一排三个描边小按钮（查看/下载/打开），像工具栏，不像交付物。
       现在照宿主的交付物卡片（dsh-client-ui-deliverables 的 PresentedFileCard / Deliverables.module.css）做：
       60px 高、左 40px 文件类型图标块、右两行字（13px/500 文件名 + 10px 类型·大小），
       操作收成右侧的幽灵图标按钮；悬停时副标题换成「点击查看」、卡片底色换成 card-fill-hover。
       颜色/圆角/字体全部走宿主的 --dsw-alias-* / --dsw-radius-* token（深色浅色主题自动跟随），
       并借了 cc-switch 卡片「品牌色图标块 + 粗标题 + 轻副标题」的层次。 */
    const ARTIFACT_TYPE_LABELS = {
      md: 'Markdown', markdown: 'Markdown', txt: '纯文本', csv: 'CSV 表格', log: '日志',
      json: 'JSON', jsonc: 'JSON', yaml: 'YAML', yml: 'YAML', xml: 'XML', toml: 'TOML', ini: '配置',
      js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', jsx: 'JavaScript',
      py: 'Python', go: 'Go', rs: 'Rust', java: 'Java', c: 'C', cpp: 'C++', h: 'C 头文件', hpp: 'C++ 头文件',
      cs: 'C#', rb: 'Ruby', php: 'PHP', sh: 'Shell', ps1: 'PowerShell', bat: '批处理', sql: 'SQL',
      html: '网页', htm: '网页', pdf: 'PDF 文档',
      png: 'PNG 图片', jpg: 'JPEG 图片', jpeg: 'JPEG 图片', gif: 'GIF 图片', webp: 'WebP 图片', bmp: 'BMP 图片', avif: 'AVIF 图片', svg: 'SVG 矢量图', ico: '图标',
      mp4: 'MP4 视频', webm: 'WebM 视频', mov: 'MOV 视频', m4v: 'M4V 视频', mkv: 'MKV 视频',
      mp3: 'MP3 音频', wav: 'WAV 音频', m4a: 'M4A 音频', ogg: 'OGG 音频', flac: 'FLAC 音频',
      docx: 'Word 文档', doc: 'Word 文档', odt: 'Word 文档', xlsx: 'Excel 表格', xls: 'Excel 表格', ods: 'Excel 表格',
      pptx: 'PowerPoint 演示', ppt: 'PowerPoint 演示', odp: 'PowerPoint 演示',
      zip: 'ZIP 压缩包', '7z': '7Z 压缩包', rar: 'RAR 压缩包', tar: 'TAR 归档', gz: 'GZIP 压缩包', tgz: 'GZIP 压缩包', bz2: 'BZIP2 压缩包',
    };
    const artifactExt = (filePath) => {
      const name = artifactName(filePath);
      const dot = name.lastIndexOf('.');
      return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    };
    const artifactTypeLabel = (filePath, kind) => {
      const ext = artifactExt(filePath);
      return ARTIFACT_TYPE_LABELS[ext]
        || ({ text: '文本', code: '代码', pdf: 'PDF 文档', html: '网页', image: '图片', video: '视频', audio: '音频', office: '办公文档', archive: '压缩包' }[kind] || '文件');
    };
    const artifactVariant = (kind, filePath) => {
      const ext = artifactExt(filePath);
      if (kind === 'text') return ext === 'csv' ? 'sheet' : 'doc';
      if (kind === 'office') {
        if (/^(xls|xlsx|ods)$/.test(ext)) return 'sheet';
        if (/^(ppt|pptx|odp)$/.test(ext)) return 'slides';
        return 'doc';
      }
      return kind || 'doc';
    };
    /** 文件类型图标块（40×40，颜色随类型；几何图形全内联，不依赖宿主内部组件）。 */
    const artifactGlyph = (kind, filePath) => {
      const variant = artifactVariant(kind, filePath);
      const P = (d, extra) => h('path', Object.assign({ d }, extra || {}));
      const page = () => [
        P('M7 3.2h6.3l4.3 4.3v11.3a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5.2a2 2 0 0 1 2-2Z'),
        P('M13.2 3.3v4.3h4.3'),
      ];
      let shapes;
      if (variant === 'code') {
        shapes = [P('M8.6 7.2 4.7 12l3.9 4.8'), P('M15.4 7.2l3.9 4.8-3.9 4.8'), P('M13.4 5.4l-2.8 13.2')];
      } else if (variant === 'sheet') {
        shapes = [...page(), P('M8.6 12h6.8a.6.6 0 0 1 .6.6v5a.6.6 0 0 1-.6.6H8.6a.6.6 0 0 1-.6-.6v-5a.6.6 0 0 1 .6-.6Z'), P('M8 14.6h8'), P('M12 12v6')];
      } else if (variant === 'slides') {
        shapes = [P('M4.2 5h15.6a.8.8 0 0 1 .8.8v9.4a.8.8 0 0 1-.8.8H4.2a.8.8 0 0 1-.8-.8V5.8a.8.8 0 0 1 .8-.8Z'), P('M12 16v4'), P('M8.4 20h7.2'), P('M9.6 11.8l1.8-1.8 1.6 1.6 2.8-2.8')];
      } else if (variant === 'pdf') {
        shapes = [...page(), P('M8.3 12.4h7.1'), P('M8.3 15.1h7.1'), P('M8.3 17.8h4.2')];
      } else if (variant === 'html') {
        shapes = [h('circle', { cx: 12, cy: 12, r: 8.3 }), P('M3.8 12h16.4'), h('ellipse', { cx: 12, cy: 12, rx: 3.8, ry: 8.3 })];
      } else if (variant === 'image') {
        shapes = [h('rect', { x: 3.4, y: 4.8, width: 17.2, height: 14.4, rx: 2.4 }), h('circle', { cx: 8.4, cy: 9.4, r: 1.5 }), P('M4.6 17.6l4.6-4.6 3.1 3.1 2.4-2.4 4.8 4.8')];
      } else if (variant === 'video') {
        shapes = [h('rect', { x: 3.4, y: 5.8, width: 17.2, height: 12.4, rx: 2.6 }), P('M10.2 9.2v5.6l4.9-2.8z', { fill: 'currentColor', stroke: 'none' })];
      } else if (variant === 'audio') {
        shapes = [P('M9 17.6V6.4l9-1.8v10.9'), h('circle', { cx: 6.8, cy: 17.6, r: 2.2, fill: 'currentColor', stroke: 'none' }), h('circle', { cx: 15.8, cy: 16.1, r: 2.2, fill: 'currentColor', stroke: 'none' })];
      } else if (variant === 'archive') {
        shapes = [P('M4.4 8V6.4a1.6 1.6 0 0 1 1.6-1.6h12a1.6 1.6 0 0 1 1.6 1.6V8'), h('rect', { x: 3.6, y: 8, width: 16.8, height: 3, rx: 0.8 }), P('M5.4 11v7.4a1.6 1.6 0 0 0 1.6 1.6h10a1.6 1.6 0 0 0 1.6-1.6V11'), P('M10 14h4')];
      } else {
        shapes = [...page(), P('M8.3 12.2h6.6'), P('M8.3 15h6.6'), P('M8.3 17.8h3.8')];
      }
      return h('span', { className: `ap-art-tile is-${variant}`, 'aria-hidden': 'true' },
        h('svg', { viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }, ...shapes));
    };
    const ARTIFACT_ICON_DOWNLOAD = h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
      h('path', { d: 'M12 4v11' }), h('path', { d: 'm7.5 10.8 4.5 4.5 4.5-4.5' }), h('path', { d: 'M5 19.5h14' }));
    const ARTIFACT_ICON_OPEN = h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
      h('path', { d: 'M14 5h5v5' }), h('path', { d: 'M19 5l-8 8' }), h('path', { d: 'M11 6.5H7.5A2.5 2.5 0 0 0 5 9v7.5A2.5 2.5 0 0 0 7.5 19H15a2.5 2.5 0 0 0 2.5-2.5V13' }));

    /** 抽路径时遇到就截断的字符（引号、尖括号、竖线、通配符、括号尾巴、中文标点…）。 */
    const ARTIFACT_STOP = new Set([
      '\n', '\r', '\t', '\0',
      '"', "'", '`',
      '<', '>', '|', '*', '?',
      ')', ',', ';', ']', '}',
      '。', '，', '、', '；', '：', '！', '？',
      '（', '）', '【', '】', '《', '》', '「', '」', '『', '』',
      '“', '”', '‘', '’', '…', '·', '—', '～', '\u3000',
    ]);
    /** 先把 URL 整段涂掉：https://… / file://… 里的斜杠不是路径。 */
    const ARTIFACT_URL_RE = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>`|)\]}\\,;*?。，、；：！？（）【】《》「」『』“”‘’…·—～]+/g;
    /** 锚点前面若是这些字符，它就不是一条独立的绝对路径（URL / 已有路径内部 / 相对写法）。 */
    const ARTIFACT_PREV_BLOCKS = /[A-Za-z0-9:/\\.~%]/;

    const artifactIsAnchor = (text, index) => {
      const head = text[index];
      const prev = index > 0 ? text[index - 1] : '';
      const blocked = ARTIFACT_PREV_BLOCKS.test(prev);
      if ((head >= 'A' && head <= 'Z') || (head >= 'a' && head <= 'z')) {
        const next = text[index + 2];
        return text[index + 1] === ':' && (next === '/' || next === '\\') && !blocked;
      }
      if (head === '\\') {
        return text[index + 1] === '\\' && !blocked && /^[^\\/\s]+\\[^\\/\s]+/.test(text.slice(index + 2));
      }
      return head === '/' && !blocked;
    };

    /** 把「从锚点扫到停止符」的粗候选收成一条像样的路径（路径里允许空格，后面常跟着人话）。 */
    const artifactCandidate = (raw) => {
      let out = String(raw).replace(/^[\s"'`(<[{]+/, '').replace(/[\s"'`)>\]}.,;:!?]+$/, '');
      out = out.replace(/[\\/]+$/, '');
      if (!out) return '';
      if (artifactKind(out)) return out;
      const tokens = out.split(' ');
      for (let count = tokens.length - 1; count >= 1; count -= 1) {
        const prefix = tokens.slice(0, count).join(' ').replace(/[\s"'`)>\]}.,;:!?]+$/, '');
        if (prefix && artifactKind(prefix)) return prefix;
      }
      return '';
    };

    /** 纯函数：从一段文字里抽出「绝对路径 + 白名单扩展名」的产物路径，去重、保序。 */
    const collectArtifactPaths = (text) => {
      if (typeof text !== 'string' || !text) return [];
      try {
        const masked = text.replace(ARTIFACT_URL_RE, (match) => ' '.repeat(match.length));
        const out = [];
        const seen = new Set();
        let index = 0;
        while (index < masked.length) {
          if (!artifactIsAnchor(masked, index)) { index += 1; continue; }
          let end = index + 1;
          while (end < masked.length && !ARTIFACT_STOP.has(masked[end]) && !artifactIsAnchor(masked, end)) end += 1;
          const candidate = artifactCandidate(masked.slice(index, end));
          if (candidate && !seen.has(candidate)) { seen.add(candidate); out.push(candidate); }
          index = end > index ? end : index + 1;
        }
        return out;
      } catch { return []; }
    };

    /* ── mcode 交付物标记（2026-12-20）─────────────────────────────────────────
       mcode 按它自己的系统提示在回答里输出：
         <deliver-assets><media type="file" src="/绝对路径" name="…" /></deliver-assets>
       mcode 桌面端会把这些标记剥掉、把文件画成交付物卡片；派塔台原先原样当正文显示，
       用户看到的是一串 <deliver-assets> 源码。这里在渲染时解析：src 里的本地白名单文件
       交给 ArtifactList 出卡片，标签从要显示的正文里拿掉（旧消息存的是原文，所以旧对话
       也能正常显示，不用迁移数据）。 */
    const MEDIA_TAG_RE = /<media\b([^>]*?)\/?>/gi;
    const DELIVER_BLOCK_RE = /<\/?deliver-assets\b[^>]*>/gi;
    const mediaAttr = (attrs, name) => {
      const match = String(attrs || '').match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>/]+))`, 'i'));
      return match ? String(match[1] ?? match[2] ?? match[3] ?? '').trim() : '';
    };
    const isLocalAbsolute = (value) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(String(value || ''));
    /** 从回答里抽 <media src> 指向的本地绝对路径（只收白名单扩展名，去重保序）。 */
    const collectDeliveredPaths = (text) => {
      if (typeof text !== 'string' || !text) return [];
      try {
        const out = [];
        const seen = new Set();
        for (const match of text.matchAll(MEDIA_TAG_RE)) {
          const attrs = match[1] || '';
          if (/^true$/i.test(mediaAttr(attrs, 'deleted'))) continue;
          const src = mediaAttr(attrs, 'src');
          if (!src || !isLocalAbsolute(src) || !artifactKind(src) || seen.has(src)) continue;
          seen.add(src);
          out.push(src);
        }
        return out;
      } catch { return []; }
    };
    /** 把 deliver-assets / media 标签从要显示的正文里剥掉；流式期间连没写完的半截标签一起藏掉。 */
    const stripDeliveredTags = (text, streaming) => {
      if (typeof text !== 'string' || !text) return text || '';
      if (!/<(?:\/?deliver-assets|\/?media)\b/i.test(text)) return text;
      let out = text.replace(MEDIA_TAG_RE, '').replace(DELIVER_BLOCK_RE, '');
      out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (streaming) out = out.replace(/<(?:deliver-assets|\/?media)\b[^>]*$/i, '').trim();
      return out;
    };

    /** 灯箱挂在 document.body 上（面板之外），宿主没给 react-dom 时退回面板内渲染。 */
    let ReactDOM = null;
    try { ReactDOM = require('react-dom') } catch { ReactDOM = null }
    const toBody = (node) => {
      try {
        if (ReactDOM && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined') {
          return ReactDOM.createPortal(node, document.body);
        }
      } catch { /* 退回面板内渲染 */ }
      return node;
    };

    /**
     * 「＋」菜单（用户 15:04 反馈）：点开不再直接弹系统的选文件框，而是像宿主那样
     * 先给两节可选的条目——「添加」与「常用指令」。键盘 ↑/↓ 选、Enter 执行、Esc 关；
     * 点菜单外面也关。挂在 document.body 上，样式在 GLOBAL_CSS。
     */
    function PlusMenu({ items, anchor, anchorEl, onClose }) {
      const [active, setActive] = React.useState(-1);
      const order = items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0);
      const step = (delta) => {
        if (!order.length) return;
        setActive((current) => {
          const at = order.indexOf(current);
          if (at < 0) return order[delta > 0 ? 0 : order.length - 1];
          return order[(at + delta + order.length) % order.length];
        });
      };
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
          if (event.key === 'ArrowDown') { event.preventDefault(); step(1); return; }
          if (event.key === 'ArrowUp') { event.preventDefault(); step(-1); return; }
          if (event.key !== 'Enter') return;
          const item = items[active];
          // Nothing highlighted yet: leave Enter alone so a half-typed message is not lost.
          if (!item || item.disabled) return;
          event.preventDefault();
          onClose();
          item.run();
        };
        const onPointer = (event) => {
          const target = event.target;
          // The button toggles the menu itself, so its own click must not be treated as "outside".
          if (target?.closest?.('.ap-plus')) return;
          if (anchorEl && anchorEl.contains?.(target)) return;
          onClose();
        };
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('mousedown', onPointer, true);
        return () => {
          window.removeEventListener('keydown', onKey, true);
          window.removeEventListener('mousedown', onPointer, true);
        };
      });
      const sections = [];
      items.forEach((item) => {
        const last = sections[sections.length - 1];
        if (last && last.title === item.section) last.items.push(item);
        else sections.push({ title: item.section, items: [item] });
      });
      let index = -1;
      return toBody(h('div', {
        className: 'ap-plus',
        role: 'menu',
        'aria-label': '添加与常用指令',
        style: anchor.above
          ? { left: anchor.left, bottom: anchor.bottom }
          : { left: anchor.left, top: anchor.top },
      }, sections.map((section) => h(React.Fragment, { key: section.title },
        h('div', { className: 'ap-plus-sec' }, section.title),
        section.items.map((item) => {
          index += 1;
          const at = index;
          return h('button', {
            key: item.id,
            type: 'button',
            role: 'menuitem',
            className: `ap-plus-row${at === active ? ' is-on' : ''}`,
            disabled: Boolean(item.disabled),
            onMouseEnter: () => setActive(at),
            onClick: () => { onClose(); item.run(); },
          },
          h('span', { className: 'ap-plus-ico' }, menuIcon(item.icon)),
          h('span', { className: 'ap-plus-text' },
            h('span', { className: 'ap-plus-name' }, item.label),
            item.hint ? h('span', { className: 'ap-plus-hint' }, item.hint) : null));
        })))));
    }

    /**
     * 模型 + 思考深度二合一选择器（v107，统帅要求）：
     * 原来「模型」和「思考深度」是两个分开的下拉框，现在并成一个按钮：
     * 点开一个面板，上半是模型清单，下半是思考深度的横向滑块；底部「设为默认」
     * 把当前选中的模型 + 思考深度记成这个席位的默认（写面板自己的 ai-panel-desktop.json，
     * 不改任何 CLI 的配置文件 —— CLI 独立智能体原则）。
     */
    function ModelPicker({ models, model, thinking, thinkingOptions, defaultModel, defaultThinking, note, anchor, anchorEl, onPickModel, onPickThinking, onPickCustom, onSetDefault, onClose }) {
      const [custom, setCustom] = React.useState('');
      const [msg, setMsg] = React.useState('');
      const list = React.useMemo(() => {
        const out = [];
        if (models.current) out.push(models.current);
        for (const name of modelChoices(models)) if (!out.includes(name)) out.push(name);
        return out;
      }, [models]);
      // 思考深度的档位：第一档「跟随 CLI 配置」+ 各 CLI 自己的档位；kimi 没有逐轮旗标时只有「跟随」。
      const levels = React.useMemo(() => ['', ...thinkingOptions], [thinkingOptions]);
      // ★ 2026-12-30 统帅反馈：刷新后按钮已显示「思考 high」，点开滑块却停在「跟随 CLI」。
      //   滑块要显示的是「当前生效的思考深度」—— 本轮临时值没设时要回落到席位默认
      //   （defaultThinking），与发送时的取值优先级一致（thinking || defaultThinking）。
      // ★ 2027-01-02 统帅反馈：选好模型 + 思考 high，点「设为默认」滑块跳回「跟随 CLI」。
      //   根因：levels 第一档是空串 ''，levels.includes(thinking) 在 thinking='' 时也成立，
      //   于是直接取 '' 而回不到 defaultThinking。空串必须当成「没设」，才回落到席位默认。
      const effectiveThinking = (thinking && levels.includes(thinking))
        ? thinking
        : ((defaultThinking && levels.includes(defaultThinking)) ? defaultThinking : '');
      const currentLevel = effectiveThinking;
      const idx = Math.max(0, levels.indexOf(currentLevel));
      const labelOf = (v) => (v === '' ? '跟随 CLI' : v);
      const shownModel = model || (defaultModel ? `默认（${defaultModel}）` : (models.current ? `默认（${models.current}）` : '默认'));
      const effective = model || defaultModel || models.current || '';
      React.useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } };
        const onPointer = (event) => {
          const target = event.target;
          if (target?.closest?.('.ap-mp')) return;
          if (anchorEl && anchorEl.contains?.(target)) return;
          onClose();
        };
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('mousedown', onPointer, true);
        return () => {
          window.removeEventListener('keydown', onKey, true);
          window.removeEventListener('mousedown', onPointer, true);
        };
      });
      const flash = (text) => {
        setMsg(text);
        try { window.setTimeout(() => setMsg(''), 2500); } catch { /* ignore */ }
      };
      const doDefault = () => {
        const picked = model || defaultModel || models.current || '';
        if (!picked) { flash('还没有选中模型'); return; }
        // 没设本轮临时值时把当前生效的（含席位默认）一并记成默认，避免点一次反而把默认清空
        onSetDefault(picked, effectiveThinking);
        flash(`已设为默认：${picked}${effectiveThinking ? ` · 思考 ${effectiveThinking}` : ' · 思考跟随 CLI'}`);
      };
      const style = anchor.above
        ? { left: anchor.left, bottom: anchor.bottom }
        : { left: anchor.left, top: anchor.top };
      return toBody(h('div', { className: 'ap-mp', role: 'dialog', 'aria-label': '模型与思考深度', style },
        h('div', { className: 'ap-mp-sec' }, h('span', null, '模型'), h('span', { className: 'ap-mp-val', title: shownModel }, shownModel)),
        h('div', { className: 'ap-mp-list' },
          list.map((name) => {
            const on = effective === name;
            const isDefault = defaultModel && defaultModel === name;
            return h('button', {
              key: name,
              type: 'button',
              className: `ap-mp-row${on ? ' is-on' : ''}`,
              onClick: () => { onPickModel(name); flash(`本轮模型：${name}`); },
              title: isDefault ? '这是本席位默认模型' : name,
            },
            h('span', { className: 'ap-mp-check' }, on ? '✓' : ''),
            h('span', { className: 'ap-mp-name' }, name),
            isDefault ? h('span', { className: 'ap-mp-hint' }, '默认') : (modelHint(name) ? h('span', { className: 'ap-mp-hint' }, modelHint(name)) : null));
          }),
          list.length === 0 ? h('div', { className: 'ap-mp-empty' }, '这一家没有可选模型') : null),
        h('div', { className: 'ap-mp-custom' },
          h('input', {
            className: 'ap-mp-input',
            value: custom,
            placeholder: '自定义模型名…',
            onChange: (event) => setCustom(event.target.value),
            onKeyDown: (event) => {
              if (event.key !== 'Enter') return;
              const v = custom.trim();
              if (!v) return;
              event.preventDefault();
              onPickCustom(v);
              setCustom('');
              flash(`本轮模型：${v}`);
            },
          }),
          h('button', {
            type: 'button',
            className: 'ap-mp-go',
            disabled: !custom.trim(),
            onClick: () => {
              const v = custom.trim();
              if (!v) return;
              onPickCustom(v);
              setCustom('');
              flash(`本轮模型：${v}`);
            },
          }, '用这个')),
        h('div', { className: 'ap-mp-sec' }, h('span', null, '思考深度'), h('span', { className: 'ap-mp-val' }, labelOf(currentLevel))),
        levels.length > 1
          ? h('div', { className: 'ap-mp-slide' },
            h('input', {
              type: 'range',
              className: 'ap-mp-range',
              min: 0,
              max: levels.length - 1,
              step: 1,
              value: idx,
              'aria-label': '思考深度',
              onChange: (event) => {
                const v = levels[Number(event.target.value)] ?? '';
                onPickThinking(v);
              },
              onMouseUp: () => flash(`思考深度：${labelOf(currentLevel)}`),
            }),
            h('div', { className: 'ap-mp-ticks' },
              levels.map((v, i) => h('span', { key: i, className: `ap-mp-tick${i === idx ? ' is-on' : ''}` }, labelOf(v)))))
          : h('div', { className: 'ap-mp-empty' }, '这一家没有逐轮思考档位（思考深度在它自己的配置里）'),
        h('div', { className: 'ap-mp-foot' },
          h('button', {
            type: 'button',
            className: 'ap-mp-def',
            onClick: doDefault,
            title: '把当前模型 + 思考深度记为本席位默认（写派塔台自己的状态，不改 CLI 配置）',
          }, '设为默认'),
          h('span', { className: 'ap-mp-msg' }, msg || note || (defaultModel ? `默认：${defaultModel}${defaultThinking ? ` · 思考 ${defaultThinking}` : ''}` : '还没有设过默认')))));
    }

    /** HEAD 探一下：面板读得到的才出卡片（不在工作目录 / 不是白名单类型 ⇒ 静默不显示）。
     *  ★ 2027-01-01：把「403 无权读（不在允许的工作区）」与「404 文件真没了」分开记 ——
     *    以前一律 ok:false，403 也被画成红字「被移走或删除」，误报。 */
    function useArtifactProbe(filePath) {
      const [probe, setProbe] = React.useState({ ok: null, size: 0, status: 0 });
      React.useEffect(() => {
        let alive = true;
        setProbe({ ok: null, size: 0, status: 0 });
        fetch(artifactUrl(filePath), { method: 'HEAD' })
          .then((response) => {
            if (!alive) return;
            setProbe(response.ok
              ? { ok: true, size: Number(response.headers.get('content-length') || 0), status: response.status }
              : { ok: false, size: 0, status: response.status || 0 });
          })
          .catch(() => { if (alive) setProbe({ ok: false, size: 0, status: 0 }); });
        return () => { alive = false; };
      }, [filePath]);
      return probe;
    }

    function ArtifactCard({ path: filePath, onZoom, textPreview, showMissing, size }) {
      const probe = useArtifactProbe(filePath);
      const kind = artifactKind(filePath);
      const name = artifactName(filePath);
      // HEAD 没带回 content-length 时，用服务端随 artifacts 事件给的字节数（否则紧凑卡片上显示「0 B」）。
      const shownBytes = probe.size || Number(size) || 0;
      const [text, setText] = React.useState(null);
      const [expanded, setExpanded] = React.useState(false);
      const [error, setError] = React.useState('');
      const [viewing, setViewing] = React.useState(false);
      const wantsText = (kind === 'text' || kind === 'code') && Boolean(textPreview);
      React.useEffect(() => {
        if (probe.ok !== true || !wantsText) return undefined;
        let alive = true;
        setText(null);
        fetch(artifactUrl(filePath))
          .then((response) => (response.ok ? response.text() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((body) => { if (alive) setText(String(body).slice(0, 200000)); })
          .catch(() => { if (alive) setText(''); });
        return () => { alive = false; };
      }, [filePath, probe.ok, wantsText]);
      if (probe.ok === null || !kind) return null;
      if (probe.ok === false) {
        // 2026-12-17：本轮产物的文件被移走/删掉时，卡片不再无声消失（用户会以为「没持久保存」）——
        // 留一张灰卡说明；其它地方（正文里顺带提到的路径）照旧静默隐藏，免得多出噪音。
        // ★ 2027-01-01：403 表示「面板没权限读」（不在允许的工作区），不是文件没了 —— 分开说，
        //   否则文件还在却红字报「被移走或删除」。这类卡片只在「本轮产物」区出现且不标红。
        if (!showMissing) return null;
        if (probe.status === 404) {
          return h('div', { className: 'ap-art ap-art-missing' },
            h('div', { className: 'ap-art-head' },
              artifactGlyph(kind, filePath),
              h('span', { className: 'ap-art-info' },
                h('span', { className: 'ap-art-name', title: filePath }, name),
                h('span', { className: 'ap-art-desc ap-art-desc-missing' }, '文件已不在了（被移走或删除）'))));
        }
        // 403 = 不在面板可读的工作区（文件可能还在）；其它状态 = 面板读不到它。
        // 以前这两种也被画成「被移走或删除」，误报红字。
        const why = probe.status === 403
          ? '不在面板可读的工作区里（文件还在，只是这里点不开）'
          : (probe.status ? `面板读不到这个文件（HTTP ${probe.status}）` : '暂时读不到这个文件');
        return h('div', { className: 'ap-art ap-art-missing' },
          h('div', { className: 'ap-art-head' },
            artifactGlyph(kind, filePath),
            h('span', { className: 'ap-art-info' },
              h('span', { className: 'ap-art-name', title: filePath }, name),
              h('span', { className: 'ap-art-desc' }, why))));
      }
      const openWithSystem = () => {
        setError('');
        fetch('/dsh-ai-panel/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: filePath }),
        })
          .then((response) => response.json().catch(() => ({}))
            .then((data) => (response.ok ? data : Promise.reject(new Error(data.error || `HTTP ${response.status}`)))))
          .then((data) => {
            // 无图形桌面的 Linux（飞牛 NAS 等）：不能弹文件管理器，把服务器上的路径告诉用户并触发浏览器下载。
            if (data && data.openedLocally === false) {
              setError(data.hint || '已下载到浏览器本机');
              const link = document.createElement('a');
              link.href = artifactUrl(filePath, true);
              link.download = name;
              document.body.appendChild(link);
              link.click();
              link.remove();
            } else {
              setError('');
            }
          })
          .catch((reason) => setError(String(reason.message || reason)));
      };
      // 2026-12-17 用户「本轮产物我点不了啊」：整张卡片可点 —— 文本/代码/网页/PDF 点开是面板内预览浮层
      // （图片仍走缩放灯箱），Office/压缩包等没有内嵌预览的交给系统默认程序。
      const inPanel = kind === 'text' || kind === 'code' || kind === 'pdf' || kind === 'html';
      const clickable = inPanel || kind === 'image' || kind === 'office' || kind === 'archive';
      const openCard = (event) => {
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
        if (kind === 'image') { if (onZoom) onZoom(filePath); return; }
        if (inPanel) { setViewing(true); return; }
        openWithSystem();
      };
      let body = null;
      if (kind === 'image') {
        body = h('img', {
          className: 'ap-art-img', src: artifactUrl(filePath), alt: name, loading: 'lazy',
          title: '点击放大', onClick: () => onZoom && onZoom(filePath),
        });
      } else if (kind === 'video') {
        body = h('video', { className: 'ap-art-video', src: artifactUrl(filePath), controls: true, preload: 'metadata' });
      } else if (kind === 'audio') {
        body = h('audio', { className: 'ap-art-audio', src: artifactUrl(filePath), controls: true, preload: 'metadata' });
      } else if (kind === 'pdf') {
        body = h('iframe', { className: 'ap-art-frame', src: artifactUrl(filePath), title: name });
      } else if (kind === 'html') {
        // sandbox=""：页面落在不透明源里，读不到面板的存储，也调不动面板接口。
        body = h('iframe', { className: 'ap-art-frame', src: artifactUrl(filePath), title: name, sandbox: '' });
      } else if (wantsText) {
        body = h(React.Fragment, null,
          h('pre', { className: 'ap-art-pre' }, text === null ? '读取中…' : (expanded ? text : text.slice(0, 4000))),
          text && text.length > 4000
            ? h('button', { className: 'ap-art-more', onClick: (event) => { event.stopPropagation(); setExpanded((value) => !value); } },
              expanded ? '收起' : `展开全部（${artifactSize(text.length)} 文本）`)
            : null);
      }
      // 卡片副标题：类型 · 大小（例：Markdown · 9.2 KB）；悬停时换成动作提示（照宿主「预览提示」的做法）。
      const typeLabel = artifactTypeLabel(filePath, kind);
      const metaText = shownBytes > 0 ? `${typeLabel} · ${artifactSize(shownBytes)}` : typeLabel;
      const hoverHint = kind === 'image' ? '点击放大查看'
        : inPanel ? '点击查看'
          : (kind === 'office' || kind === 'archive') ? '点击用系统程序打开' : '';
      // 内嵌画框 / 播放器的卡片占满整行（半栏放不下 420px 高的 PDF 画框与控制条）；图片仍可两栏并排。
      const wide = kind === 'pdf' || kind === 'html' || kind === 'video' || kind === 'audio';
      return h(React.Fragment, null,
        h('div', {
          className: `ap-art ap-art-${kind}${clickable ? ' is-click' : ''}${wide ? ' is-wide' : ''}`,
          onClick: clickable ? openCard : undefined,
          title: clickable ? filePath : undefined,
        },
        // 2026-12-17 晚重排：整张卡仍是「点哪都能打开」（头部、留白都冒泡到根 onClick）；
        // 只有右侧两个幽灵图标按钮各自 stopPropagation，不会误触预览。
        h('div', { className: 'ap-art-head' },
          artifactGlyph(kind, filePath),
          h('span', { className: 'ap-art-info' },
            h('span', { className: 'ap-art-name', title: filePath }, name),
            h('span', { className: 'ap-art-desc' },
              h('span', { className: 'ap-art-desc-a' }, metaText),
              hoverHint ? h('span', { className: 'ap-art-desc-b' }, hoverHint) : null)),
          h('span', { className: 'ap-art-actions' },
            h('a', {
              className: 'ap-art-ico', href: artifactUrl(filePath, true), download: name,
              title: '下载到本机', 'aria-label': `下载 ${name}`,
              onClick: (event) => event.stopPropagation(),
            }, ARTIFACT_ICON_DOWNLOAD),
            h('button', {
              type: 'button', className: 'ap-art-ico',
              onClick: (event) => { event.stopPropagation(); openWithSystem(); },
              title: '用系统默认程序打开（代码文件只打开它所在的文件夹，不会执行）',
              'aria-label': `用系统程序打开 ${name}`,
            }, ARTIFACT_ICON_OPEN),
            error ? h('span', { className: 'ap-art-err', title: error }, '打不开') : null)),
        body ? h('div', { className: 'ap-art-body' }, body) : null),
        viewing ? h(ArtifactViewer, { path: filePath, onClose: () => setViewing(false) }) : null);
    }

    /** 全屏看图：缩放、下载、新窗口；点背景或按 Esc 关闭。 */
    function ArtifactLightbox({ path: filePath, onClose }) {
      const [zoom, setZoom] = React.useState(1);
      React.useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [onClose]);
      const name = artifactName(filePath);
      return toBody(h('div', {
        className: 'ap-art-lb', role: 'dialog', 'aria-modal': 'true', onClick: onClose,
      },
      h('div', { className: 'ap-art-lb-bar', onClick: (event) => event.stopPropagation() },
        h('span', { className: 'ap-art-lb-name', title: filePath }, name),
        h('button', { className: 'ap-art-lb-btn', onClick: () => setZoom((value) => Math.max(0.25, value / 1.5)) }, '缩小'),
        h('span', { className: 'ap-art-lb-zoom' }, `${Math.round(zoom * 100)}%`),
        h('button', { className: 'ap-art-lb-btn', onClick: () => setZoom((value) => Math.min(8, value * 1.5)) }, '放大'),
        h('button', { className: 'ap-art-lb-btn', onClick: () => setZoom(1) }, '原始'),
        h('a', { className: 'ap-art-lb-btn', href: artifactUrl(filePath, true), download: name }, '下载'),
        h('a', {
          className: 'ap-art-lb-btn', href: artifactUrl(filePath), target: '_blank', rel: 'noopener noreferrer',
        }, '新窗口'),
        h('button', { className: 'ap-art-lb-btn', onClick: onClose }, '关闭')),
      h('div', { className: 'ap-art-lb-scroll', onClick: (event) => event.stopPropagation() },
        h('img', {
          className: 'ap-art-lb-img', src: artifactUrl(filePath), alt: name,
          style: zoom > 1 ? { width: `${zoom * 100}%`, maxWidth: 'none' } : { width: 'auto', maxWidth: '100%' },
          onClick: () => setZoom((value) => (value > 1 ? 1 : 2)),
        }))));
    }

    /**
     * 产物预览浮层（2026-12-17 用户「本轮产物 我点不了啊」）：点卡片就把文件打开看 ——
     * 文本/代码看全文（可滚动复制），网页/PDF 大画框，音视频带控制条，图片可缩放；
     * Office/压缩包等面板里看不了内容的，卡片直接交给系统默认程序。Esc 或点背景关闭。
     */
    function ArtifactViewer({ path: filePath, onClose }) {
      const kind = artifactKind(filePath);
      const name = artifactName(filePath);
      const [text, setText] = React.useState(null);
      const [error, setError] = React.useState('');
      const [copied, setCopied] = React.useState(false);
      const copyAll = () => {
        if (typeof text !== 'string' || !text) return;
        try {
          copyText(text).then((ok) => {
            if (ok) {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } else setError('复制失败');
          });
        } catch { setError('复制失败'); }
      };
      React.useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [onClose]);
      const wantsText = kind === 'text' || kind === 'code';
      React.useEffect(() => {
        if (!wantsText) return undefined;
        let alive = true;
        setText(null);
        fetch(artifactUrl(filePath))
          .then((response) => (response.ok ? response.text() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((body) => { if (alive) setText(String(body).slice(0, 400000)); })
          .catch((reason) => { if (alive) { setText(''); setError(String(reason.message || reason)); } });
        return () => { alive = false; };
      }, [filePath, wantsText]);
      const openWithSystem = () => {
        setError('');
        fetch('/dsh-ai-panel/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: filePath }),
        })
          .then((response) => response.json().catch(() => ({}))
            .then((data) => (response.ok ? data : Promise.reject(new Error(data.error || `HTTP ${response.status}`)))))
          .then((data) => {
            if (data && data.openedLocally === false) setError(data.hint || '无桌面环境，请在浏览器里下载后打开');
          })
          .catch((reason) => setError(String(reason.message || reason)));
      };
      let content = null;
      if (kind === 'text' || kind === 'code') {
        content = h('pre', { className: 'ap-art-view-pre' }, text === null ? '读取中…' : text);
      } else if (kind === 'html') {
        // sandbox=""：不透明源，脚本不跑、读不到面板存储 —— 和卡片里的小画框同一条安全口径。
        content = h('iframe', { className: 'ap-art-view-frame', src: artifactUrl(filePath), title: name, sandbox: '' });
      } else if (kind === 'pdf') {
        content = h('iframe', { className: 'ap-art-view-frame', src: artifactUrl(filePath), title: name });
      } else if (kind === 'video') {
        content = h('video', { className: 'ap-art-view-video', src: artifactUrl(filePath), controls: true });
      } else if (kind === 'audio') {
        content = h('audio', { className: 'ap-art-view-audio', src: artifactUrl(filePath), controls: true });
      } else if (kind === 'image') {
        content = h('img', { className: 'ap-art-view-img', src: artifactUrl(filePath), alt: name });
      } else {
        content = h('div', { className: 'ap-art-view-note' }, '这种文件面板里看不了内容 —— 点右上「用系统程序打开」。');
      }
      return toBody(h('div', {
        className: 'ap-art-lb', role: 'dialog', 'aria-modal': 'true', onClick: onClose,
      },
      h('div', { className: 'ap-art-lb-bar', onClick: (event) => event.stopPropagation() },
        h('span', { className: 'ap-art-lb-name', title: filePath }, name),
        (kind === 'text' || kind === 'code') && typeof text === 'string' && text
          ? h('button', { className: 'ap-art-lb-btn', onClick: copyAll }, copied ? '已复制' : '复制全文')
          : null,
        h('a', { className: 'ap-art-lb-btn', href: artifactUrl(filePath, true), download: name }, '下载'),
        h('button', { className: 'ap-art-lb-btn', onClick: openWithSystem }, '用系统程序打开'),
        h('button', { className: 'ap-art-lb-btn', onClick: onClose }, '关闭')),
      h('div', { className: 'ap-art-view-body', onClick: (event) => event.stopPropagation() }, content),
      error ? h('div', { className: 'ap-art-view-err' }, error) : null));
    }

    /** 一条回答里提到的产物：媒体直接内嵌，文本/代码内联预览，其它给下载 / 打开。 */
    function ArtifactList({ text, delivered }) {
      const paths = React.useMemo(() => {
        const out = [];
        const seen = new Set();
        for (const filePath of [...(Array.isArray(delivered) ? delivered : []), ...collectArtifactPaths(text || '')]) {
          // 2027-01-01：正文里写出的绝对路径同样过噪音闸 —— 席位每轮结尾会写台账文件名（LEDGER.md），
          // 不能因为提到就被画成「交付物卡片」（用户明确说台账不是产物）。
          if (typeof filePath === 'string' && filePath && !isNoiseTurnArtifact(filePath) && !seen.has(filePath)) { seen.add(filePath); out.push(filePath); }
        }
        return out.slice(0, 12);
      }, [text, delivered]);
      const [zoom, setZoom] = React.useState('');
      if (!paths.length) return null;
      return h(React.Fragment, null,
        h('div', { className: 'ap-art-list' },
          // 2026-12-17：对话里的交付物卡片恢复紧凑的一行条（点卡片 / 「查看」再见全文）。
          // 之前把正文预览直接内联在对话流里，一张卡片就吃掉半屏，codex 的长回答整屏都是文件内容。
          paths.map((filePath) => h(ArtifactCard, { key: filePath, path: filePath, onZoom: setZoom }))),
        zoom ? h(ArtifactLightbox, { path: zoom, onClose: () => setZoom('') }) : null);
    }

    /**
     * 本轮产物（2026-12-16）：agent 这一轮在工作目录里新写/改过的文件，服务端按 mtime 挑好后随
     * `artifacts` 事件发来，这里渲染成和「提到的产物」同款的一行条 —— 点卡片弹出预览浮层看全文
     * （图片放大、网页 / PDF 大画框、音视频带控制条），其它可下载或交给系统默认程序打开。
     * 这样 agent 不必在回答里写出绝对路径，用户也能点开就看到它交付的东西。
     * 2026-12-17：不再内联正文预览（太占屏）；服务端已滤掉追踪底账/提示词等内部文件，这里对
     * 旧消息里已存下的 artifacts 再做一次同样的过滤，让被淹过的会话也恢复可读。
     */
    const TURN_ART_NOISE_DIR = /^(?:node_modules|\.git|\.hg|\.svn|\.venv|venv|__pycache__|\.next|\.nuxt|\.cache|\.pnpm-store|\.npm|\.yarn|dist|build|coverage|\.idea|\.vscode|tmp|logs?|cache|state|states|sessions?|history|backups?|tracking|\.story|追踪|追蹤)$/i;
    const TURN_ART_NOISE_NAME = /^(?:tracking\b|_?tracking[-_]|writer_prompt\b|prompt[-_]|ledger(?:[._-]?(?:md|markdown))?$|台账|\.)/i;
    const TURN_ART_NOISE_EXT = /\.(?:bak|tmp|temp|log|lock|swp|swo|orig|rej)$/i;
    function isNoiseTurnArtifact(filePath) {
      const parts = String(filePath || '').split(/[\\/]+/).filter(Boolean);
      if (!parts.length) return true;
      const name = parts[parts.length - 1];
      if (TURN_ART_NOISE_NAME.test(name) || TURN_ART_NOISE_EXT.test(name) || /\.bak[-.]/i.test(name)) return true;
      return parts.slice(0, -1).some((segment) => segment.startsWith('.') || TURN_ART_NOISE_DIR.test(segment));
    }
    function TurnArtifacts({ items }) {
      const [zoom, setZoom] = React.useState('');
      if (!items || !items.length) return null;
      return h(React.Fragment, null,
        h('div', { className: 'ap-turn-arts' },
          h('div', { className: 'ap-turn-arts-head' },
            h('span', { className: 'ap-turn-arts-title' }, '本轮产物'),
            h('span', { className: 'ap-turn-arts-count', title: `${items.length} 个文件` }, String(items.length)),
            h('span', { className: 'ap-turn-arts-tip' }, '点卡片即可查看')),
          h('div', { className: 'ap-art-list' },
            items.map((item) => h(ArtifactCard, { key: item.path, path: item.path, onZoom: setZoom, showMissing: true, size: item.size })))),
        zoom ? h(ArtifactLightbox, { path: zoom, onClose: () => setZoom('') }) : null);
    }

    /* ── OpenUI 卡片（2026-12-16 试点）：回答里如果带 OpenUI Lang，就交给官方渲染器画成卡片 ──
       渲染发生在 /dsh-ai-panel/static?file=openui-frame.html 这个同源 iframe 里（sandbox 只给
       allow-scripts：不透明源，读不到面板存储也调不动面板接口）。面板 → 画框发 Lang（postMessage），
       画框 → 面板回 ready / height / action / state。点卡片上 @ToAssistant 的按钮时，画框把
       humanFriendlyMessage（+ formState）抛回来，这里把它填进输入框 —— 要不要发由人按 Enter 决定。 */
    const looksLikeOpenUILang = (value) => {
      const text = String(value ?? '').trim()
      if (text.length < 8) return false
      if (/^#{1,6}\s/.test(text) || /```/.test(text)) return false
      return /\broot\s*=/.test(text) && /^\s*[A-Za-z_]\w*\s*=/m.test(text) && /\w+\(/.test(text)
    };

    /** 从回答里取 OpenUI Lang：认 ```openui / ```openui-lang 围栏，也认整条回答就是 Lang（官方提示要求的形态）。 */
    const collectOpenUILang = (text) => {
      const raw = String(text ?? '')
      if (!raw.trim()) return [];
      const out = [];
      const fence = /```[ \t]*([A-Za-z][\w-]*)?[^\n]*\n([\s\S]*?)```/g;
      let match;
      while ((match = fence.exec(raw))) {
        const info = String(match[1] || '').toLowerCase();
        const body = String(match[2] || '').trim();
        if (!body) continue;
        if (info.startsWith('openui') && looksLikeOpenUILang(body)) out.push(body);
        else if (!info && looksLikeOpenUILang(body) && /\b(Card|CardHeader)\s*\(/.test(body)) out.push(body);
      }
      if (!out.length && looksLikeOpenUILang(raw)) out.push(raw.trim());
      return out;
    };

    /** 把 OpenUI Lang 从要按 Markdown 渲染的文字里拿掉（卡片已画出，不再重复显示源码）。规则与 collectOpenUILang 一致。 */
    const stripOpenUILang = (text) => {
      const raw = String(text ?? '');
      if (!/```/.test(raw) && looksLikeOpenUILang(raw)) return '';
      let out = '';
      let last = 0;
      const fence = /```[ \t]*([A-Za-z][\w-]*)?[^\n]*\n([\s\S]*?)```/g;
      let match;
      while ((match = fence.exec(raw))) {
        const info = String(match[1] || '').toLowerCase();
        const body = String(match[2] || '').trim();
        const qualifies = Boolean(body) && ((info.startsWith('openui') && looksLikeOpenUILang(body)) || (!info && looksLikeOpenUILang(body) && /\b(Card|CardHeader)\s*\(/.test(body)));
        if (qualifies) { out += raw.slice(last, match.index); last = match.index + match[0].length; }
      }
      out += raw.slice(last);
      return out.trim();
    };

    // v=2：改了画框页（ResizeObserver 量高）后靠它绕过 max-age 缓存（静态路由对 html 已改 no-store）。
    const OPENUI_FRAME_URL = '/dsh-ai-panel/static?file=openui-frame.html&v=2';
    /** 提示词走 stdin 的 CLI 才装得下 47KB 官方 OpenUI 系统提示；hermes / openclaw 把它放 argv，装不下。 */
    const OPENUI_CLIS = new Set(['claude', 'codex', 'pi', 'opencode', 'kimi', 'mcode']);

    function OpenUIBlock({ lang, onAsk }) {
      const frameRef = React.useRef(null);
      const askRef = React.useRef(onAsk);
      askRef.current = onAsk;
      const [height, setHeight] = React.useState(320);
      const [note, setNote] = React.useState('');
      const [failed, setFailed] = React.useState('');
      const sendLang = React.useCallback(() => {
        const frame = frameRef.current;
        if (!frame || !frame.contentWindow) return;
        try { frame.contentWindow.postMessage({ source: 'ai-panel', type: 'openui:render', lang }, '*'); } catch (e) { /* frame not ready */ }
      }, [lang]);
      React.useEffect(() => {
        const onMessage = (event) => {
          const frame = frameRef.current;
          if (!frame || event.source !== frame.contentWindow) return;
          const data = event.data || {};
          if (data.source !== 'openui-frame') return;
          if (data.type === 'ready') { sendLang(); return; }
          if (data.type === 'height') { const value = Number(data.value) || 0; if (value > 0) setHeight(Math.max(64, Math.min(2400, value))); return; }
          if (data.type === 'error') { setFailed(String(data.message || 'OpenUI 渲染失败').slice(0, 400)); return; }
          if (data.type === 'action') {
            const payload = data.data || {};
            const text = typeof payload.humanFriendlyMessage === 'string' ? payload.humanFriendlyMessage.trim() : '';
            if (text && typeof askRef.current === 'function') {
              askRef.current(text);
              setNote('已把卡片回传的内容填进输入框 —— 按 Enter 发送（或先改一改）。');
            } else if (payload.type === 'open_url' && payload.params && typeof payload.params.url === 'string' && /^https?:\/\//i.test(payload.params.url)) {
              window.open(payload.params.url, '_blank', 'noopener,noreferrer');
            }
            return;
          }
        };
        window.addEventListener('message', onMessage);
        // 画框可能在监听器挂上之前就 ready 了：再补推一次（late ready 也会触发渲染）。
        const retry = setTimeout(sendLang, 900);
        return () => { window.removeEventListener('message', onMessage); clearTimeout(retry); };
      }, [sendLang]);
      return h('div', { className: 'ap-openui' },
        failed ? h('div', { className: 'ap-openui-err' }, `OpenUI 渲染失败：${failed}`) : null,
        h('iframe', {
          ref: frameRef,
          className: 'ap-openui-frame',
          src: OPENUI_FRAME_URL,
          title: 'OpenUI 卡片',
          sandbox: 'allow-scripts',
          onLoad: sendLang,
          style: { height: `${height}px` },
        }),
        note ? h('div', { className: 'ap-openui-note' }, note) : null);
    }

    /** 产物清单：这次对话里提到的 + 工作目录里最近改过的（宿主只读扫描，按时间倒序）。 */
    function ArtifactDrawer({ cli, messages }) {
      const [state, setState] = React.useState({ loading: true, items: [], error: '' });
      const [zoom, setZoom] = React.useState('');
      const mentioned = React.useMemo(() => {
        const out = [];
        const seen = new Set();
        for (const message of messages || []) {
          if (message.role !== 'assistant') continue;
          for (const filePath of [...collectDeliveredPaths(message.text || ''), ...collectArtifactPaths(message.text || '')]) {
            if (!isNoiseTurnArtifact(filePath) && !seen.has(filePath)) { seen.add(filePath); out.push(filePath); }
          }
        }
        return out.slice(0, 40);
      }, [messages]);
      React.useEffect(() => {
        let alive = true;
        const fail = (reason) => { if (alive) setState({ loading: false, items: [], error: String(reason.message || reason) }); };
        const load = (root) => fetch(`/dsh-ai-panel/artifacts?root=${encodeURIComponent(root)}&limit=100`)
          .then((response) => response.json().catch(() => ({}))
            .then((data) => (response.ok ? data : Promise.reject(new Error(data.error || `HTTP ${response.status}`)))))
          .then((data) => { if (alive) setState({ loading: false, items: data.items || [], error: '' }); })
          .catch(fail);
        fetch('/dsh-ai-panel/health')
          .then((response) => response.json())
          .then((data) => {
            const cwd = (data.agents || []).find((agent) => agent.cli === cli)?.cwd || '';
            return cwd ? load(cwd) : Promise.reject(new Error('这一家还没有工作目录'));
          })
          .catch(fail);
        return () => { alive = false; };
      }, [cli]);
      const recent = state.items.filter((item) => !mentioned.includes(item.path)).slice(0, 40);
      return h('div', null,
        h('div', { className: 'ap-art-drawer-head' }, `这次对话提到的文件（${mentioned.length}）`),
        mentioned.length
          ? h('div', { className: 'ap-art-list' },
            mentioned.map((filePath) => h(ArtifactCard, { key: filePath, path: filePath, onZoom: setZoom, textPreview: true })))
          : h('div', { className: 'ap-art-drawer-head' }, '对话里还没有提到文件路径'),
        h('div', { className: 'ap-art-drawer-head' },
          state.loading ? '正在扫描工作目录…' : `工作目录里最近的产物（${recent.length}）`),
        state.error ? h('div', { className: 'ap-art-drawer-head' }, `读不到：${state.error}`) : null,
        recent.length
          ? h('div', { className: 'ap-art-list' },
            recent.map((item) => h(ArtifactCard, { key: item.path, path: item.path, onZoom: setZoom, textPreview: true })))
          : null,
        zoom ? h(ArtifactLightbox, { path: zoom, onClose: () => setZoom('') }) : null);
    }

    /**
     * Subscribe to a few fields of a conversation store.
     *
     * The panel used to subscribe to the whole snapshot, so every keystroke in the
     * box re-rendered the entire conversation behind it. Picking fields keeps the
     * snapshot identity stable while only the draft changes, which is what
     * useSyncExternalStore needs in order to skip the render.
     */
    function useStoreFields(store, fields) {
      const cache = React.useRef(null);
      const get = React.useCallback(() => {
        const current = store.get();
        const hit = cache.current;
        if (hit && hit.state === current) return hit.value;
        if (hit && fields.every((field) => hit.value[field] === current[field])) {
          hit.state = current;
          return hit.value;
        }
        const value = {};
        for (const field of fields) value[field] = current[field];
        cache.current = { state: current, value };
        return value;
      }, [store, fields]);
      return React.useSyncExternalStore(store.subscribe, get, get);
    }

    // Everything the panel draws, except the draft: the draft is read through
    // store.get() where it is needed, so typing never re-renders the conversation.
    const PANEL_FIELDS = ['messages', 'sessionId', 'busy', 'runningThread', 'runs', 'threads', 'activeKey', 'model', 'permission', 'thinking', 'defaultModel', 'defaultThinking', 'queue'];
    const DRAFT_FIELDS = ['input'];
    const BUSY_FIELDS = ['busy'];

    /**
     * ★ 2027-01-01 完成提醒（通知 + 提示音）：
     *   - 浏览器「桌面通知」：页面在后台（切了别的标签/最小化）时，回合结束或
     *     弹出审批卡就发系统通知，点通知回到面板；
     *   - 提示音：WebAudio 合成两声短音（不需要任何音频文件），默认关、在弹窗
     *     里或「设置」里打开（浏览器要求用户手势后才能播声音）。
     * 设置存 localStorage：dsh-ai-panel:notify = { desktop:bool, sound:bool }
     * 已在页面内时用 document.hidden 判断；后台才提醒（前台不吵人）。
     */
    const NOTIFY_KEY = 'dsh-ai-panel:notify';
    const NotifyHub = (() => {
      let settings = { desktop: false, sound: false };
      try {
        const raw = JSON.parse(localStorage.getItem(NOTIFY_KEY) || '{}');
        if (raw && typeof raw === 'object') settings = { desktop: Boolean(raw.desktop), sound: Boolean(raw.sound) };
      } catch { /* 默认全关 */ }
      const listeners = new Set();
      const save = () => {
        try { localStorage.setItem(NOTIFY_KEY, JSON.stringify(settings)); } catch { /* 无存储 */ }
        for (const notify of listeners) { try { notify() } catch { /* gone */ } }
      };
      let audioCtx = null;
      const beep = () => {
        if (typeof window === 'undefined') return;
        try {
          const Ctor = window.AudioContext || window.webkitAudioContext;
          if (!Ctor) return;
          if (!audioCtx) audioCtx = new Ctor();
          if (audioCtx.state === 'suspended') { try { void audioCtx.resume(); } catch { /* 需手势 */ } }
          const t0 = audioCtx.currentTime;
          for (const [when, freq, dur] of [[0, 880, 0.11], [0.16, 1320, 0.14]]) {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(0.0001, t0 + when);
            gain.gain.exponentialRampToValueAtTime(0.12, t0 + when + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + when + dur);
            osc.connect(gain).connect(audioCtx.destination);
            osc.start(t0 + when);
            osc.stop(t0 + when + dur + 0.03);
          }
        } catch { /* 自动播放被拦 / 无音频设备：忽略 */ }
      };
      const fire = ({ title, body, tag, kind = 'done' }) => {
        if (typeof document === 'undefined') return;
        const background = Boolean(document.hidden);
        if (!background) return;
        if (settings.sound) beep();
        if (!settings.desktop) return;
        try {
          if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
          const n = new Notification(title, { body: String(body || '').slice(0, 240), tag: tag || `pi-tower-${kind}`, silent: true });
          n.onclick = () => {
            try { window.focus(); } catch { /* ignore */ }
            try { n.close(); } catch { /* ignore */ }
          };
          setTimeout(() => { try { n.close() } catch { /* ignore */ } }, 12000);
        } catch { /* 某些浏览器要 SW 才能弹，忽略 */ }
      };
      const requestDesktop = async () => {
        try {
          if (typeof Notification === 'undefined') return { ok: false, error: '这个浏览器不支持桌面通知' };
          if (Notification.permission === 'granted') return { ok: true };
          if (Notification.permission === 'denied') return { ok: false, error: '浏览器已禁止通知，请在地址栏左侧的站点设置里允许' };
          const result = await Notification.requestPermission();
          return result === 'granted' ? { ok: true } : { ok: false, error: '你还没有允许通知' };
        } catch (error) {
          return { ok: false, error: String((error && error.message) || error) };
        }
      };
      return {
        get: () => settings,
        subscribe: (notify) => { listeners.add(notify); return () => listeners.delete(notify) },
        enableDesktop: async () => {
          const r = await requestDesktop();
          if (r.ok) { settings = { ...settings, desktop: true }; save(); }
          return r;
        },
        setDesktop: (on) => { settings = { ...settings, desktop: Boolean(on) }; save(); },
        setSound: (on) => {
          settings = { ...settings, sound: Boolean(on) };
          save();
          if (on) beep();   // 打开时响一声，确认音量 / 音频权限可用
        },
        fire,
        beep,
      };
    })();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      // 第一次用户交互后把 AudioContext 唤醒（浏览器自动播放策略），之后提示音才能响
      const wake = () => { try { NotifyHub.beep && null; } catch { /* ignore */ } };
      window.addEventListener('pointerdown', wake, { once: true });
    }

    /** 后台完成提醒：不在这个标签页时在标题前加 ●，切回来自动还原。 */
    const markBackgroundDone = (threadTitleText = '') => {
      if (typeof document === 'undefined' || !document.hidden) return;
      const base = document.title.startsWith('● 有新回复 · ')
        ? document.title.slice('● 有新回复 · '.length)
        : document.title;
      document.title = `● 有新回复 · ${base}`;
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && document.title.startsWith('● 有新回复 · ')) {
          document.title = document.title.slice('● 有新回复 · '.length);
        }
      });
    }

    /** The draft box on its own, so typing re-renders this and nothing else. */
    function DraftBox({ store, inputRef, onKeyDown, onPaste, placeholder }) {
      const { input } = useStoreFields(store, DRAFT_FIELDS);
      const ownRef = React.useRef(null);
      // ★ 2026-12-20：输入框随内容长高（上限 180px，CSS 的 max-height），长提示词
      //   不再只能看到两行。每次内容变化先把 height 归 auto 再量 scrollHeight。
      React.useLayoutEffect(() => {
        const node = ownRef.current;
        if (!node) return;
        node.style.height = 'auto';
        node.style.height = `${Math.min(node.scrollHeight, 180)}px`;
      }, [input]);
      return h('textarea', {
        ref: (node) => { ownRef.current = node; if (inputRef) inputRef.current = node; },
        className: 'ap-textarea',
        value: input,
        onChange: (event) => store.set({ input: event.target.value }),
        onKeyDown,
        onPaste,
        rows: 2,
        placeholder,
      });
    }

    /** Send / stop: whether it is enabled depends on the draft. */
    function SendButton({ store, busy, hasAttachments, onSend, onStop }) {
      const { input } = useStoreFields(store, DRAFT_FIELDS);
      return h('button', {
        className: `ap-send${busy ? ' is-stop' : ''}`,
        onClick: busy ? onStop : onSend,
        disabled: !busy && !input.trim() && !hasAttachments,
        title: busy ? '停止这一轮' : '发送（Enter）',
        'aria-label': busy ? '停止这一轮' : '发送',
      }, busy ? h('span', { className: 'ap-send-square' }) : h('svg', {
        width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M12 19V5M5 12l7-7 7 7' })));
    }

    const FEISHU_UI_SEATS = new Set(['claude', 'codex', 'pi', 'opencode', 'mcode', 'kimi']);
    const FEISHU_STATE_TEXT = {
      connected: '已连接', connecting: '正在连接…', reconnecting: '连接中断，正在重连…',
      error: '连接出错', incomplete: '请填写 App ID 和 App Secret', disabled: '未启用', stopped: '已停止',
    };

    /**
     * 每席右上角「飞书」配置抽屉。参考 DSH-IM 的机器人卡片，但只服务派塔台自己的会话：
     * 飞书入站回复同时写共享线程；电脑端消息不外发飞书。配置走本机 /dsh-ai-panel/im，
     * App Secret 只提交、不回显。
     */
    function FeishuConfigDrawer({ cli, onClose }) {
      const [seat, setSeat] = React.useState(null);
      const [form, setForm] = React.useState({ appId: '', appSecret: '', allowed: '', allowGroups: false });
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const load = React.useCallback(async (init) => {
        try {
          const response = await fetchTimeout('/dsh-ai-panel/im', {}, 8000);
          const data = await response.json();
          const next = data?.seats?.[cli];
          if (!next) return;
          setSeat(next);
          if (init) {
            setForm({
              appId: next.appId || '',
              appSecret: '',
              allowed: (next.allowedOpenIds || []).join('\n'),
              allowGroups: Boolean(next.allowGroups),
            });
          }
        } catch (error) {
          if (init) setNotice(`读取配置失败：${String((error && error.message) || error)}`);
        }
      }, [cli]);
      React.useEffect(() => {
        let alive = true;
        void load(true);
        const timer = setInterval(() => { if (alive && !document.hidden) void load(false); }, 5000);
        return () => { alive = false; clearInterval(timer); };
      }, [load]);
      const post = async (payload) => {
        setBusy(true);
        setNotice('');
        try {
          const response = await fetch('/dsh-ai-panel/im', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cli, ...payload }),
          });
          const data = await response.json();
          if (!data.ok) { setNotice(`操作失败：${data.error || '未知错误'}`); return null; }
          const next = data?.seats?.[cli];
          if (next) setSeat(next);
          return data;
        } catch (error) {
          setNotice(`操作失败：${String((error && error.message) || error)}`);
          return null;
        } finally {
          setBusy(false);
        }
      };
      const save = async () => {
        const data = await post({
          action: 'save',
          enabled: true,
          appId: form.appId.trim(),
          appSecret: form.appSecret,
          allowedOpenIds: form.allowed.split(/[\s,;，；]+/).map((item) => item.trim()).filter(Boolean),
          allowGroups: Boolean(form.allowGroups),
        });
        if (data?.ok) {
          setForm((prev) => ({ ...prev, appSecret: '' }));
          setNotice('已保存，正在启动飞书长连接…（状态会自动刷新）');
        }
      };
      const disable = async () => {
        const data = await post({ action: 'disable' });
        if (data?.ok) setNotice('已停用飞书接入；会话记录与电脑端内容不受影响。');
      };
      const clear = async () => {
        const data = await post({ action: 'clear' });
        if (data?.ok) {
          setForm({ appId: '', appSecret: '', allowed: '', allowGroups: false });
          setNotice('已清空飞书凭据与白名单；已有会话记录仍保留在本地。');
        }
      };
      const provision = seat?.provisioning || null;
      const provisionState = provision?.state || '';
      const provisionPurpose = provision?.purpose || 'create';
      const isTypingRepair = provisionPurpose === 'typing-repair';
      React.useEffect(() => {
        if (provisionState !== 'succeeded') return;
        setForm((prev) => ({
          ...prev,
          appId: seat?.appId || prev.appId,
          appSecret: '',
          allowed: (seat?.allowedOpenIds || []).join('\n'),
        }));
        setNotice(isTypingRepair
          ? '扫码成功：已为机器人开通输入提示权限，正在重连飞书…'
          : '扫码成功：飞书应用已创建并保存，正在启动长连接…（状态会自动刷新）');
      }, [provisionState, provisionPurpose, seat?.appId]);
      const startQr = async (action = 'qr-start') => {
        setNotice('');
        const data = await post({ action });
        if (data?.ok) setNotice(action === 'qr-repair-typing' ? '正在向飞书申请权限升级二维码…' : '正在向飞书申请授权二维码…');
      };
      const cancelQr = async () => {
        const data = await post({ action: 'qr-cancel' });
        if (data?.ok) setNotice('已取消扫码。');
      };
      const state = seat?.state || 'disabled';
      const stateText = FEISHU_STATE_TEXT[state] || state;
      const tone = state === 'connected' ? '#4cc38a'
        : (state === 'error' || state === 'incomplete') ? '#e5484d'
          : (state === 'connecting' || state === 'reconnecting') ? '#d9a441'
            : 'var(--dsw-text-muted,#8e8e93)';
      const muted = 'var(--dsw-text-muted,#a1a1a6)';
      const secondary = 'var(--dsw-text-secondary,#a1a1a6)';
      const field = { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 10 };
      const input = {
        background: 'var(--dsw-bg-input,rgba(237,237,237,.05))',
        color: 'var(--dsw-text-primary,#ededed)',
        border: '1px solid var(--dsw-border,rgba(237,237,237,.12))',
        borderRadius: 8, padding: '7px 9px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box',
      };
      const qrIcon = h('svg', { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1 }),
        h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1 }),
        h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1 }),
        h('path', { d: 'M14 14h3v3h-3zM20 14v3M17 20h4M14 20h0' }));
      // 主按钮：整行铺满，实心琥珀（全页唯一强调色），无渐变、无发光。
      const qrButton = (labelText, action, badge) => h('button', {
        type: 'button', disabled: busy, title: labelText,
        style: {
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%', minHeight: 44,
          padding: '12px 20px', border: '1px solid #e0a83c', borderRadius: 8,
          cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.65 : 1,
          background: '#e0a83c',
          color: '#141415', fontSize: 14, fontWeight: 500, letterSpacing: 0,
          transition: 'background .12s ease, border-color .12s ease',
        },
        onClick: () => { void startQr(action); },
      }, qrIcon, h('span', null, busy ? '正在准备二维码…' : labelText),
      badge ? h('span', { style: { fontSize: 11, fontWeight: 500, padding: '2px 6px', borderRadius: 4, background: 'rgba(20,20,21,.14)', color: '#141415' } }, badge) : null);
      return h('div', {
        className: 'ap-fs',
        style: { position: 'fixed', inset: 0, zIndex: 1200, background: 'rgba(0,0,0,.62)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
        onMouseDown: (event) => { if (event.target === event.currentTarget) onClose?.(); },
      },
      h('div', {
        role: 'dialog', 'aria-label': `${label(cli)} 飞书接入`,
        style: {
          width: 'min(600px, 100%)', maxHeight: '90vh', overflow: 'auto',
          background: 'var(--dsw-bg-surface,#19191b)', color: 'var(--dsw-text-primary,#ededed)',
          border: '1px solid var(--dsw-border,rgba(237,237,237,.14))', borderRadius: 12,
          boxShadow: '0 24px 64px rgba(0,0,0,.55)', boxSizing: 'border-box',
        },
      },
      // 顶部：席位图标 + 标题 + 连接状态（安静的表面，无渐变头图）
      h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 12, padding: '16px 20px 16px', borderBottom: '1px solid var(--dsw-border,rgba(237,237,237,.08))' } },
        h('div', { style: { width: 40, height: 40, borderRadius: 8, background: 'var(--dsw-alias-card-tile-fill,#232325)', border: '1px solid var(--dsw-border,rgba(237,237,237,.08))', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto' } },
          h('img', { src: `/dsh-ai-panel/icon?cli=${cli}`, alt: '', width: 24, height: 24, style: { borderRadius: 4 } })),
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { style: { fontSize: 11, fontWeight: 400, letterSpacing: 0, color: 'var(--dsw-text-muted,#8e8e93)' } }, '飞书接入'),
          h('div', { style: { fontSize: 16, fontWeight: 500, marginTop: 2, lineHeight: 1.3, letterSpacing: 0 } }, `${label(cli)} 连接飞书`),
          h('div', { style: { marginTop: 6, display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 400, color: 'var(--dsw-text-secondary,#a1a1a6)' } },
            h('span', { style: { width: 6, height: 6, borderRadius: '50%', background: tone, display: 'inline-block' } }), stateText)),
        h('button', { type: 'button', className: 'ap-chip', onClick: onClose, title: '关闭', style: { flex: '0 0 auto' } }, '关闭')),
      h('div', { style: { padding: '16px 22px 20px' } },
        // 卖点卡：安静表面 + 一行三条说明（不再用渐变/胶囊）
        h('div', { style: { padding: '14px 16px', borderRadius: 8, background: 'var(--dsw-bg,#141415)', border: '1px solid var(--dsw-border,rgba(237,237,237,.08))' } },
          h('div', { style: { fontSize: 13.5, fontWeight: 500, letterSpacing: 0 } }, '在飞书里，接着和你的 AI 助手对话'),
          h('div', { style: { marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: '4px 16px' } },
            ...['消息同步到派塔台', '始终同一会话', '电脑端消息不外发'].map((text) => h('span', { key: text, style: { fontSize: 12, fontWeight: 400, color: 'var(--dsw-text-secondary,#a1a1a6)', padding: 0, borderRadius: 0, background: 'none', border: 0 } }, `· ${text}`))),
          h('div', { style: { marginTop: 10, fontSize: 11.5, color: muted, lineHeight: 1.7 } },
            '飞书发来的消息由这个席位回答，回复发回飞书并在派塔台留档；飞书会跟随面板当前会话 —— 电脑上开哪条会话，飞书消息就接进哪条，用的是同一个 CLI 会话。'),
          h('div', { style: { marginTop: 8, fontSize: 11.5, color: muted, lineHeight: 1.7 } },
            '出门用手机发飞书 = 接着电脑上的会话继续做任务；面板开着哪条就是哪条。没有桌面会话时才会回退到独立的飞书会话。')),
        seat?.lastError ? h('div', { style: { marginTop: 10, padding: '10px 12px', borderRadius: 8, background: 'rgba(229,72,77,.07)', border: '1px solid rgba(229,72,77,.3)', color: '#f0a3a6', fontSize: 12, whiteSpace: 'pre-wrap', lineHeight: 1.6 } }, `最近错误：${seat.lastError}`) : null,
        (seat?.configured && seat?.enabled && !seat?.typingPermission && !(provision && isTypingRepair))
          ? h('div', { style: { marginTop: 12, padding: '12px 14px', borderRadius: 8, background: 'rgba(217,164,65,.07)', border: '1px solid rgba(217,164,65,.3)', fontSize: 12, lineHeight: 1.65, color: secondary } },
            h('div', { style: { fontWeight: 500, fontSize: 13, color: '#e0a83c' } }, '「敲键盘的小黄人」输入提示尚未开通'),
            h('div', { style: { marginTop: 3 } }, '当前飞书应用缺少「消息表情回复」权限，飞书收到你的消息时无法亮起输入提示。扫码补开权限即可，不会新建机器人，也不会更换现有会话。'),
            h('div', { style: { marginTop: 10 } }, qrButton('扫码开通输入提示权限', 'qr-repair-typing', '一键开通')))
          : null,
        // 核心：扫码接入区。主按钮 54px 高、整行铺满；二维码放大到 220px。
        (() => {
          if (!provision) {
            return h('div', { style: { marginTop: 16 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 9 } },
                h('span', { style: { fontSize: 12, fontWeight: 500, color: 'var(--dsw-text-secondary,#a1a1a6)', letterSpacing: 0 } }, '推荐接入方式'),
                h('span', { style: { flex: 1, height: 1, background: 'var(--dsw-border,rgba(237,237,237,.08))' } })),
              qrButton(seat?.configured ? '重新扫码创建机器人' : '用飞书扫码创建机器人', 'qr-start', '推荐'),
              h('div', { style: { fontSize: 12, color: secondary, marginTop: 9, lineHeight: 1.7, textAlign: 'center' } },
                '免填 App ID / Secret · 手机飞书确认后自动创建机器人、开通权限并连接'),
              seat?.configured
                ? h('div', { style: { fontSize: 11.5, color: muted, marginTop: 5, lineHeight: 1.6, textAlign: 'center' } },
                  '注意：会新建一个飞书应用并替换当前席位已保存的凭据；现有会话记录不受影响。')
                : null);
          }
          if (provisionState === 'succeeded') {
            return h('div', { style: { marginTop: 14, padding: '13px 15px', borderRadius: 14, background: 'rgba(76,195,138,.1)', border: '1px solid rgba(76,195,138,.38)', fontSize: 13, fontWeight: 600, color: '#4cc38a', lineHeight: 1.65 } },
              isTypingRepair ? '✓ 权限已开通：现在飞书收到消息会亮起「敲键盘的小黄人」，回复后自动消失。' : '✓ 扫码成功：飞书应用已创建并保存，正在连接机器人…');
          }
          if (provisionState === 'cancelled' || provisionState === 'expired' || provisionState === 'denied' || provisionState === 'error') {
            const reason = provision.error || (provisionState === 'expired' ? '二维码已过期，请重新生成。' : provisionState === 'cancelled' ? '已取消扫码。' : '扫码接入失败，请重试。');
            return h('div', { style: { marginTop: 14, padding: '14px 15px', borderRadius: 14, background: 'rgba(229,72,77,.07)', border: '1px solid rgba(229,72,77,.28)' } },
              h('div', { style: { fontSize: 12.5, color: provisionState === 'cancelled' ? secondary : '#f0a3a6', lineHeight: 1.65, marginBottom: 11 } }, reason),
              qrButton('重新生成二维码', isTypingRepair ? 'qr-repair-typing' : 'qr-start'));
          }
          return h('div', { style: { marginTop: 12, padding: '16px', borderRadius: 8, background: 'var(--dsw-bg,#141415)', border: '1px solid var(--dsw-border,rgba(237,237,237,.08))' } },
            h('div', { style: { display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' } },
              provision.qrCodeDataUrl
                ? h('img', { src: provision.qrCodeDataUrl, alt: isTypingRepair ? '飞书扫码开通输入提示权限二维码' : '飞书扫码创建机器人二维码', width: 220, height: 220, style: { width: 220, height: 220, background: '#fff', borderRadius: 14, padding: 8, display: 'block', flex: '0 0 auto', boxSizing: 'border-box', boxShadow: '0 8px 24px rgba(0,0,0,.28)' } })
                : h('div', { style: { width: 220, height: 220, borderRadius: 14, border: '1px dashed rgba(96,165,250,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12.5, color: muted, flex: '0 0 auto', textAlign: 'center', padding: 12, boxSizing: 'border-box', background: 'rgba(237,237,237,.035)' } }, '正在生成二维码…'),
              h('div', { style: { flex: '1 1 200px', minWidth: 180, fontSize: 12.5, lineHeight: 1.75 } },
                h('div', { style: { fontWeight: 500, fontSize: 14, color: 'var(--dsw-text-primary,#ededed)', lineHeight: 1.45 } },
                  provisionState === 'saving' ? (isTypingRepair ? '已确认授权，正在更新应用权限…' : '已确认授权，正在保存并连接…')
                    : provisionState === 'starting' ? (isTypingRepair ? '正在向飞书申请权限升级二维码…' : '正在向飞书申请授权二维码…')
                      : provisionState === 'qr_ready' ? (isTypingRepair ? '请用飞书 App 扫码，为现有机器人开通输入提示权限' : '请用飞书 App 扫码创建机器人')
                        : '二维码已就绪，等待在飞书里扫码并确认授权…'),
                provision.remainingSeconds
                  ? h('div', { style: { color: muted, marginTop: 3 } }, `二维码有效期约 ${Math.floor(provision.remainingSeconds / 60)} 分 ${provision.remainingSeconds % 60} 秒`)
                  : null,
                provision.verificationUrl
                  ? h('div', { style: { marginTop: 3 } }, h('a', { href: provision.verificationUrl, target: '_blank', rel: 'noopener noreferrer', style: { color: '#e0a83c', fontWeight: 500 } }, '在浏览器打开授权页 →'))
                  : null,
                h('div', { style: { color: secondary, marginTop: 6 } },
                  isTypingRepair
                    ? '用飞书 App 扫一扫并在手机上确认，为当前机器人补开「消息表情回复」权限；不会新建应用、不会更换机器人。确认后这里会自动重连。'
                    : '用飞书 App 扫一扫，在手机上确认创建；飞书会自动创建自建应用、开启机器人并预填权限与消息事件，确认后这里自动保存凭据并连接。'),
                h('div', { style: { marginTop: 10 } }, h('button', { type: 'button', className: 'btn', disabled: busy, onClick: cancelQr }, '取消扫码')))));
        })(),
        // 次要入口折叠：不再和扫码按钮抢注意力
        h('details', { style: { marginTop: 18, paddingTop: 14, borderTop: '1px dashed var(--dsw-border,rgba(237,237,237,.1))' } },
          h('summary', { style: { cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: secondary, outline: 'none', userSelect: 'none' } }, '已有飞书应用？手动填写凭据'),
          h('div', { style: { fontSize: 11.5, color: muted, marginTop: 7, lineHeight: 1.65 } },
            '适合已在飞书开放平台建好机器人并拿到 App ID / App Secret 的情况。需开启机器人能力、长连接事件订阅 im.message.receive_v1、机器人发消息权限并发布版本。'),
          h('label', { style: field },
            h('span', { style: { fontSize: 12, color: secondary } }, 'App ID'),
            h('input', {
              style: input, value: form.appId, placeholder: 'cli_xxxxxxxxxxxxxxxx', autoComplete: 'off', spellCheck: false,
              onChange: (event) => setForm((prev) => ({ ...prev, appId: event.target.value })),
            })),
          h('label', { style: field },
            h('span', { style: { fontSize: 12, color: secondary } }, `App Secret${seat?.hasSecret ? '（已保存；留空表示不变）' : ''}`),
            h('input', {
              style: input, type: 'password', value: form.appSecret,
              placeholder: seat?.hasSecret ? '已保存，不显示；如需更换请粘贴新值' : '飞书应用 App Secret',
              autoComplete: 'new-password', spellCheck: false,
              onChange: (event) => setForm((prev) => ({ ...prev, appSecret: event.target.value })),
            })),
          h('label', { style: field },
            h('span', { style: { fontSize: 12, color: secondary } }, '允许的用户 open_id（每行一个，可留空）'),
            h('textarea', {
              style: { ...input, minHeight: 58, resize: 'vertical', fontFamily: 'ui-monospace,Consolas,monospace' },
              value: form.allowed, placeholder: '留空：第一个给这个机器人发消息的人自动成为主人',
              onChange: (event) => setForm((prev) => ({ ...prev, allowed: event.target.value })),
            })),
          h('label', { style: { ...field, flexDirection: 'row', alignItems: 'center', gap: 8, fontSize: 12 } },
            h('input', { type: 'checkbox', checked: form.allowGroups, onChange: (event) => setForm((prev) => ({ ...prev, allowGroups: event.target.checked })) }),
            '也接收群聊里 @ 机器人的消息（默认关闭，仅私聊）'),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 } },
            h('button', { type: 'button', className: 'btn pri', disabled: busy, onClick: save }, busy ? '处理中…' : '保存并连接'))),
        notice ? h('div', { style: { marginTop: 12, padding: '9px 12px', borderRadius: 10, background: 'rgba(224,168,60,.10)', border: '1px solid rgba(224,168,60,.26)', fontSize: 12, color: secondary, lineHeight: 1.6 } }, notice) : null,
        h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 14 } },
          h('button', { type: 'button', className: 'btn', disabled: busy, onClick: () => { setNotice(''); void load(false); } }, '刷新状态'),
          h('button', { type: 'button', className: 'btn', disabled: busy || !seat?.configured, onClick: disable }, '停用'),
          h('button', { type: 'button', className: 'btn danger', disabled: busy || !seat?.configured, onClick: clear }, '清空凭据'),
          h('span', { style: { marginLeft: 'auto', fontSize: 11.5, color: muted } }, `${seat?.enabled ? '已启用' : '未启用'} · 飞书会话 ${seat?.threadCount ?? 0} 条${seat?.lastEventAt ? ` · 最近消息 ${timeAgo(seat.lastEventAt)}` : ''}`)),
        h('div', { style: { marginTop: 12, paddingTop: 11, borderTop: '1px dashed var(--dsw-border,rgba(237,237,237,.1))', fontSize: 11.5, color: muted, lineHeight: 1.7 } },
          '已绑定的飞书会话会出现在本面板「历史」里并带「飞书」徽标；在电脑端点开同一条会话即可接着聊，用的是同一个 CLI 会话。App Secret 只保存在这台电脑上，不会回显。'))
      ));
    }

    // ---------------------------------------------------------------------------
    // 全局搜索 / 命令面板（Ctrl/⌘+K，2027-01-01）
    //   一个入口做三件事：跨席位搜会话与消息、快速切席位/开新对话、开关提醒。
    //   渲染在 Panel 里（toBody 挂 body），键盘 ↑↓ / Enter / Esc，点外面关。
    // ---------------------------------------------------------------------------
    const SEAT_CLI_ORDER = ['claude', 'codex', 'pi', 'opencode', 'kimi', 'mcode'];
    const SEAT_HASH_ID = { claude: 'ai-claude', codex: 'ai-codex', pi: 'ai-pi', opencode: 'ai-opencode', kimi: 'ai-kimi', mcode: 'ai-mcode' };
    const switchSeatTo = (targetCli) => {
      if (typeof document === 'undefined') return false;
      const node = document.querySelector(`.ap-side[data-ap-cli="${targetCli}"]`);
      const clickable = node?.closest?.('button,[role="button"],a') || node?.parentElement;
      if (clickable && typeof clickable.click === 'function') { clickable.click(); return true; }
      try { location.hash = `#seat=${SEAT_HASH_ID[targetCli] || ''}`; return true } catch { return false }
    };
    const paletteSnippet = (text, needle) => {
      const flat = String(text || '').replace(/\s+/g, ' ').trim();
      if (!flat) return '';
      const at = needle ? flat.toLowerCase().indexOf(needle.toLowerCase()) : -1;
      if (at < 0) return flat.slice(0, 110);
      const from = Math.max(0, at - 42);
      return `${from > 0 ? '…' : ''}${flat.slice(from, at + 68)}${at + 68 < flat.length ? '…' : ''}`;
    };
    function searchPalette(query, currentCli) {
      const needle = String(query || '').trim().toLowerCase();
      const groups = [];
      // ① 命令
      const cmds = [
        { id: 'cmd-new', title: `新建对话`, sub: `${label(currentCli)} 里开一条新会话`, meta: '命令', run: () => { STORES[currentCli]?.startThread?.(); } },
        ...SEAT_CLI_ORDER.filter((seat) => seat !== currentCli).map((seat) => ({
          id: `cmd-seat-${seat}`,
          title: `切换到 ${label(seat)}`,
          sub: seat === 'codex' || seat === 'mcode' ? '独立席位面板' : '独立席位面板',
          meta: '席位',
          run: () => { switchSeatTo(seat); },
        })),
      ];
      const cmdHits = cmds.filter((cmd) => !needle || `${cmd.title} ${cmd.sub}`.toLowerCase().includes(needle));
      if (cmdHits.length) groups.push({ title: '命令', items: cmdHits.slice(0, 10) });

      // ② 会话（全部席位）
      const threadHits = [];
      for (const seat of SEAT_CLI_ORDER) {
        const state = STORES[seat]?.get?.();
        if (!state || !Array.isArray(state.threads)) continue;
        for (const thread of state.threads) {
          const title = threadTitle(thread);
          const hay = [title, ...(thread.messages || []).map((m) => m.text || '')].join('\n').toLowerCase();
          if (needle && !hay.includes(needle)) continue;
          const lastText = [...(thread.messages || [])].reverse().find((m) => (m.text || '').trim())?.text || '';
          threadHits.push({
            id: `th-${seat}-${thread.key}`,
            title,
            sub: `${label(seat)} · ${snippetOr(needle ? paletteSnippet(lastText, needle) : paletteSnippet(lastText, ''), '（还没有消息）')}`,
            meta: timeAgo(thread.updatedAt || thread.messages?.[thread.messages.length - 1]?.ts || Date.now()),
            run: () => {
              if (seat !== currentCli) switchSeatTo(seat);
              setTimeout(() => { STORES[seat]?.openThread?.(thread.key); }, 60);
            },
            _score: needle && title.toLowerCase().includes(needle) ? 0 : 1,
          });
        }
      }
      threadHits.sort((a, b) => (a._score - b._score) || 0);
      if (threadHits.length) groups.push({ title: needle ? `会话（${threadHits.length}）` : '会话', items: threadHits.slice(0, 14) });

      // ③ 消息内容
      if (needle.length >= 2) {
        const msgHits = [];
        for (const seat of SEAT_CLI_ORDER) {
          const state = STORES[seat]?.get?.();
          if (!state || !Array.isArray(state.threads)) continue;
          for (const thread of state.threads) {
            for (const message of (thread.messages || [])) {
              const text = String(message.text || '');
              if (!text || !text.toLowerCase().includes(needle)) continue;
              msgHits.push({
                id: `msg-${seat}-${thread.key}-${message.id || msgHits.length}`,
                title: paletteSnippet(text, needle),
                sub: `${label(seat)} · ${threadTitle(thread)} · ${message.role === 'user' ? '我' : label(seat)}`,
                meta: timeAgo(message.ts || thread.updatedAt || Date.now()),
                run: () => {
                  if (seat !== currentCli) switchSeatTo(seat);
                  setTimeout(() => {
                    STORES[seat]?.openThread?.(thread.key);
                    if (message.id && typeof window !== 'undefined') {
                      window.dispatchEvent(new CustomEvent('pi-tower:focus-message', { detail: { cli: seat, threadKey: thread.key, messageId: message.id } }));
                    }
                  }, 60);
                },
              });
              if (msgHits.length >= 40) break;
            }
            if (msgHits.length >= 40) break;
          }
          if (msgHits.length >= 40) break;
        }
        if (msgHits.length) groups.push({ title: `消息内容（${msgHits.length}）`, items: msgHits.slice(0, 14) });
      }
      return groups;
    }
    const snippetOr = (value, fallback) => (value ? value : fallback);

    function CommandPalette({ cli, onClose }) {
      const [query, setQuery] = React.useState('');
      const [active, setActive] = React.useState(0);
      const inputRef = React.useRef(null);
      const groups = React.useMemo(() => searchPalette(query, cli), [query, cli]);
      const flat = React.useMemo(() => groups.flatMap((group) => group.items.map((item) => ({ ...item, group: group.title }))), [groups]);
      React.useEffect(() => { try { inputRef.current?.focus() } catch { /* ignore */ } }, []);
      React.useEffect(() => { setActive(0) }, [query]);
      const clampActive = (value) => (flat.length ? ((value % flat.length) + flat.length) % flat.length : 0);
      const pick = (item) => {
        if (!item) return;
        try { onClose(); } catch { /* ignore */ }
        try { item.run(); } catch (error) { console.error(error) }
      };
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return }
          if (event.key === 'ArrowDown') { event.preventDefault(); setActive((i) => clampActive(i + 1)); return }
          if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => clampActive(i - 1)); return }
          if (event.key === 'Enter') { event.preventDefault(); pick(flat[clampActive(active)]); return }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
      });
      let cursor = -1;
      return toBody(h('div', {
        className: 'ap-cmdk-backdrop',
        onMouseDown: (event) => { if (event.target === event.currentTarget) onClose(); },
      },
      h('div', { className: 'ap-cmdk', role: 'dialog', 'aria-label': '全局搜索与命令' },
        h('div', { className: 'ap-cmdk-head' },
          h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true, style: { flex: '0 0 auto', opacity: .7 } },
            h('circle', { cx: 11, cy: 11, r: 7 }), h('path', { d: 'M20 20l-4.2-4.2' })),
          h('input', {
            ref: inputRef,
            className: 'ap-cmdk-input',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            placeholder: '搜索全部席位的会话与消息，或输入命令…',
            'aria-label': '搜索会话与命令',
            spellCheck: false,
          }),
          h('span', { className: 'ap-cmdk-esc' }, 'Esc')),
        h('div', { className: 'ap-cmdk-list' },
          flat.length === 0
            ? h('div', { className: 'ap-cmdk-empty' }, `没有匹配「${query}」的会话、消息或命令`)
            : groups.map((group) => [
              h('div', { key: `g-${group.title}`, className: 'ap-cmdk-group' }, group.title),
              ...group.items.map((item) => {
                cursor += 1;
                const at = cursor;
                return h('button', {
                  key: item.id,
                  type: 'button',
                  className: `ap-cmdk-row${at === active ? ' is-on' : ''}`,
                  onMouseEnter: () => setActive(at),
                  onClick: () => pick(item),
                },
                h('span', { className: 'ap-cmdk-ico' }, String(item.id).startsWith('msg-') ? h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
                  h('path', { d: 'M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z' }))
                  : String(item.id).startsWith('th-') ? h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
                    h('path', { d: 'M4 5h16M4 10h16M4 15h10' }))
                    : h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
                      h('path', { d: 'M5 12l5 5L20 6' }))),
                h('span', { className: 'ap-cmdk-text' },
                  h('span', { className: 'ap-cmdk-title' }, item.title),
                  h('span', { className: 'ap-cmdk-sub' }, item.sub)),
                h('span', { className: 'ap-cmdk-meta' }, item.meta));
              }),
            ])),
        h('div', { className: 'ap-cmdk-foot' },
          h('span', null, h('b', null, '↑↓'), ' 选择'),
          h('span', null, h('b', null, 'Enter'), ' 打开'),
          h('span', null, h('b', null, 'Ctrl/⌘+K'), ' 随时呼出')))));
    }

    /** 完成提醒设置（通知 + 提示音）：一个小浮层，2 个开关 + 系统通知权限状态。 */
    function NotifySettingsPopover({ onClose }) {
      const settings = React.useSyncExternalStore(NotifyHub.subscribe, NotifyHub.get, NotifyHub.get);
      const [note, setNote] = React.useState('');
      const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
      const toggleDesktop = async () => {
        if (settings.desktop) { NotifyHub.setDesktop(false); setNote('已关闭桌面通知'); return; }
        const result = await NotifyHub.enableDesktop();
        setNote(result.ok ? '已开启桌面通知：页面在后台时，答完 / 需要审批会弹系统通知' : `开启失败：${result.error || '未知原因'}`);
      };
      return toBody(h('div', {
        className: 'ap-cmdk-backdrop',
        onMouseDown: (event) => { if (event.target === event.currentTarget) onClose() },
      },
      h('div', { className: 'ap-notify-pop', role: 'dialog', 'aria-label': '完成提醒设置', style: { position: 'fixed', left: '50%', top: '50%', right: 'auto', bottom: 'auto', transform: 'translate(-50%,-50%)', width: 'min(340px, calc(100vw - 28px))' } },
        h('h3', null, '完成提醒'),
        h('p', null, '页面不在前台时提醒你：答完了会发通知 / 响一声，弹出审批卡时也会提醒。'),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 10px', cursor: 'pointer' } },
          h('input', { type: 'checkbox', checked: settings.desktop, onChange: () => { void toggleDesktop() } }),
          h('span', null, '桌面通知（系统弹窗）', perm === 'denied' ? h('span', { style: { color: '#f07075', fontSize: 11 } }, ' · 浏览器已禁止') : null)),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 10px', cursor: 'pointer' } },
          h('input', { type: 'checkbox', checked: settings.sound, onChange: (event) => NotifyHub.setSound(event.target.checked) }),
          h('span', null, '提示音（扬声器响两声）')),
        note ? h('p', { style: { color: '#a1a1a6', margin: '0 0 10px' } }, note) : null,
        h('div', { className: 'ap-notify-actions' },
          h('button', { type: 'button', className: 'ap-notify-btn pri', onClick: onClose }, '好了')))));
    }

    function Panel({ cli }) {
      const store = STORES[cli];
      const state = useStoreFields(store, PANEL_FIELDS);
      const { messages, sessionId, busy, runningThread, runs, threads, activeKey, model, permission, thinking, queue, defaultModel, defaultThinking } = state;
      // ★ 2026-12-31：运行中的回合按「会话线程」记（runs: threadKey -> {turnId, startedAt}）。
      //   viewBusy 只看眼前这条会话；另一条会话在跑时仍可正常发送（服务端也按线程分槽）。
      const runMap = runs || {};
      const runKeys = Object.keys(runMap);
      const viewBusy = Boolean(runMap[activeKey]);
      const otherRunning = runKeys.filter((key) => key !== activeKey);
      const runningKey = viewBusy ? activeKey : (otherRunning[0] || null);
      const runningMessages = runningKey && runningKey !== activeKey
        ? (threads.find((thread) => thread.key === runningKey)?.messages || [])
        : messages;
      const scrollRef = React.useRef(null);
      // Running timer: during tool-only turns the bubble shows only the folded
      // tool row; without a ticking clock the panel looks frozen. (2026-12-20)
      const [nowMs, setNowMs] = React.useState(() => Date.now());
      React.useEffect(() => {
        if (!runKeys.length) return undefined;
        setNowMs(Date.now());
        const timer = setInterval(() => setNowMs(Date.now()), 1000);
        return () => clearInterval(timer);
      }, [runKeys.join(',')]);
      const runningSince = (runningKey && runMap[runningKey]?.startedAt)
        || [...runningMessages].reverse().find((message) => message.role === 'assistant' && message.startedAt)?.startedAt;
      const elapsedSec = runKeys.length && runningSince ? Math.max(0, Math.floor((nowMs - runningSince) / 1000)) : 0;
      const elapsedText = elapsedSec >= 60 ? `${Math.floor(elapsedSec / 60)} 分 ${elapsedSec % 60} 秒` : `${elapsedSec} 秒`;
      const inputRef = React.useRef(null);
      // ★ 2026-12-31：每个会话线程各自一条流（多会话可同时跑）。
      const streamsByThread = React.useRef(new Map());
      // ★ v1.4 断线续传：每条线程已经挂上的 turnId（刷新页面后接回那一轮用）。
      const attachedTurnByThread = React.useRef(new Map());
      // ★ 2027-01-02：seq 去重表必须是 ref —— 原来写成组件体内的普通 Map，每次重渲染都
      //   新建一张，等于没有去重（重连补发同一条 text 会追加第二遍）。每轮在 send() 开头
      //   按线程清空（服务端每轮的 seq 从 1 重新数）。
      const appliedSeqByThread = React.useRef(new Map());
      // ★ 2026-12-20：用户点「停止」后，finally 里不要再把排队中的下一条自动发出去。
      const stoppedThreads = React.useRef(new Set());
      const [showHistory, setShowHistory] = React.useState(false);
      const [historyQuery, setHistoryQuery] = React.useState('');
      const [disk, setDisk] = React.useState(null);
      const [historyError, setHistoryError] = React.useState('');
      const [models, setModels] = React.useState({ current: null, options: [], source: '' });
      // The conversation list lives in the right rail, so it starts open — the user
      // asked for it to be there, not hidden behind a toggle.
      const [showTerm, setShowTerm] = React.useState(false);
      // 体检 (health check): one click answers "why can't I use that agent" —
      // missing binary, wrong path, or a workdir that no longer exists.
      const [showHealth, setShowHealth] = React.useState(false);
      const [health, setHealth] = React.useState(null);
      // 内置技能集合：让 AI 帮装/对接某个席位（/dsh-ai-panel/cli-setup?prompt=1）
      const [setupMsg, setSetupMsg] = React.useState('');
      // 各席位有没有新版（只读提示；与侧栏行尾的 ↑ 共用同一份轮询结果）
      const updates = React.useSyncExternalStore(UPDATE_HUB.subscribe, UPDATE_HUB.get, UPDATE_HUB.get);
      // 面板自己的版本号（来自 package.json，经 /dsh-ai-panel/version）
      const panelVer = React.useSyncExternalStore(VERSION_HUB.subscribe, VERSION_HUB.get, VERSION_HUB.get);
      // ★ 2026-12-31：KaTeX / highlight.js 加载完成后重画一次，已渲染的消息换成带公式/高亮的版本。
      const mdVendorV = React.useSyncExternalStore(subscribeMdVendor, mdVendorVersion, mdVendorVersion);
      // 每个接入飞书的席位右上角的配置抽屉（只对五个席位显示，Hermes/OpenClaw 用官方插件）
      const [showFeishu, setShowFeishu] = React.useState(false);
      // ★ 2027-01-01：全局搜索/命令面板（Ctrl/⌘+K）与「完成提醒」设置浮层
      const [paletteOpen, setPaletteOpen] = React.useState(false);
      const [notifyOpen, setNotifyOpen] = React.useState(false);
      // ★ 2027-01-01：命令面板里点了某条消息 → 滚过去并闪一下（自定义事件带着 messageId，
      //   消息节点上有 data-mid；等一帧再看 DOM）
      React.useEffect(() => {
        const onFocusMessage = (event) => {
          const detail = event && event.detail ? event.detail : {};
          if (detail.cli && detail.cli !== cli) return;
          const flash = (attempt) => {
            const node = typeof document !== 'undefined' ? document.querySelector(`.ap-turn[data-mid="${String(detail.messageId || '').replace(/"/g, '')}"]`) : null;
            if (!node) {
              if (attempt < 8) window.setTimeout(() => flash(attempt + 1), 120);
              return;
            }
            if (typeof node.scrollIntoView === 'function') {
              try { node.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* ignore */ }
            }
            try {
              const old = node.style.background;
              node.style.transition = 'background .2s';
              node.style.background = 'rgba(224,168,60,.12)';
              window.setTimeout(() => { node.style.background = old || ''; }, 1600);
            } catch { /* ignore */ }
          };
          flash(0);
        };
        window.addEventListener('pi-tower:focus-message', onFocusMessage);
        return () => window.removeEventListener('pi-tower:focus-message', onFocusMessage);
      }, [cli]);
      // 产物：这次对话交回来的文件 + 工作目录里最近改过的文件，点开就能看
      const [showArts, setShowArts] = React.useState(false);
      // L2：定时任务与「主动汇报」收件箱
      const [bots, setBots] = React.useState({ jobs: [], inbox: [] });
      const seenInbox = React.useRef(new Set());
      const inboxPrimed = React.useRef(false);
      const loadBots = () => fetchTimeout('/dsh-ai-panel/bots', {}, 8000)
        .then((response) => response.json())
        .then((data) => {
          const inbox = data.inbox || [];
          setBots({ jobs: data.jobs || [], inbox });
          // 主动汇报进对话流：第一次加载只登记不追加（否则重挂面板会重复塞）；
          // 之后同一条 cli 的新汇报，直接变成一条带「主动汇报」标记的消息。
          for (const item of [...inbox].reverse()) {
            const key = `${item.id}@${item.at}`;
            if (seenInbox.current.has(key)) continue;
            seenInbox.current.add(key);
            if (!inboxPrimed.current || item.cli !== cli) continue;
            store.patchThread((thread) => ({
              ...thread,
              messages: [...thread.messages, {
                id: makeMessageId('p'),
                role: 'assistant',
                done: true,
                proactive: true,
                text: item.text || '（没有输出）',
                origin: 'desktop',
                ts: Number(item.at) || Date.now(),
                cost: null,
              }],
            }));
          }
          inboxPrimed.current = true;
        })
        .catch(() => {});
      const postBots = (payload) => fetch('/dsh-ai-panel/bots', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }).then((response) => response.json()).then((data) => {
        if (data.ok && data.jobs) setBots((prev) => ({ ...prev, jobs: data.jobs }));
        else loadBots();
        return data;
      }).catch(() => null);
      // L1「状态可见」：面板活着就一直轻量轮询（不带 --version），点开时再补版本。
      // 这样不用打开体检也能在 chip 上看到「有人在干活 / 有人挂了」。
      React.useEffect(() => {
        let stop = false;
        const load = async (probe) => {
          try {
            const response = await fetchTimeout(`/dsh-ai-panel/health${probe ? '?probe=1' : ''}`, {}, 8000);
            const data = await response.json();
            if (stop) return;
            setHealth((prev) => {
              const before = prev?.agents || [];
              const agents = (data.agents || []).map((agent) => ({
                ...agent,
                version: agent.version ?? before.find((old) => old.cli === agent.cli)?.version ?? null,
              }));
              return { agents };
            });
          } catch (error) {
            if (!stop) setHealth((prev) => ({ agents: prev?.agents || [], error: String((error && error.message) || error) }));
          }
        };
        void load(false);
        void loadBots();
        const timer = setInterval(() => { if (!document.hidden) { void load(false); void loadBots(); } }, 8000);
        return () => { stop = true; clearInterval(timer); };
      }, []);
      const toggleHealth = () => {
        const next = !showHealth;
        setShowHealth(next);
        if (next) {
          fetch('/dsh-ai-panel/health?probe=1')
            .then((response) => response.json())
            .then((data) => setHealth((prev) => ({ agents: (data.agents || []).map((agent) => ({
              ...agent,
              version: agent.version ?? prev?.agents?.find((old) => old.cli === agent.cli)?.version ?? null,
            })) })))
            .catch(() => {});
        }
      };
      /** Chip badge: someone working (blue) or someone broken (red) — visible closed. */
      const healthBadge = (() => {
        const agents = health?.agents || [];
        if (!agents.length) return '';
        if (agents.some((agent) => agent.bot?.state === 'working')) return ' work';
        if (agents.some((agent) => !agent.exists || agent.bot?.lastError)) return ' bad';
        return '';
      })();
      // 总览首页：第一次进来先看「各家各擅长什么、现在能不能用」，点卡片才进对话。
      const HOME_KEY = 'dsh-ai-panel:home-seen';
      const [showHome, setShowHome] = React.useState(() => {
        try { return localStorage.getItem(HOME_KEY) !== '1' } catch { return false }
      });
      const [homeHint, setHomeHint] = React.useState('');
      const closeHome = () => {
        setShowHome(false);
        setHomeHint('');
        try { localStorage.setItem(HOME_KEY, '1') } catch { /* no storage */ }
      };
      const goAgent = (target) => {
        if (target === cli) { closeHome(); return; }
        // 面板内没有导航 API：找到左侧那一行的图标，点它一下（宿主把点击接到 selectPanel）。
        const node = document.querySelector(`.ap-side[data-ap-cli="${target}"]`);
        const clickable = node?.closest('button,[role="button"],a') || node?.parentElement;
        if (clickable && typeof clickable.click === 'function') { closeHome(); clickable.click(); return; }
        setHomeHint(`没能自动切换，请点左侧的「${label(target)}」图标进入`);
      };
      // 新手首屏不该被一屏「模型/权限/会话 id/成本」砸脸：右栏默认收起，
      // 叫「会话详情」；老手点一次就记住（localStorage 里存 on/off）。
      const [showRail, setShowRail] = React.useState(() => {
        try { return localStorage.getItem('dsh-ai-panel:rail') === 'on' } catch { return false }
      });
      const toggleRail = () => setShowRail((value) => {
        const next = !value;
        try { localStorage.setItem('dsh-ai-panel:rail', next ? 'on' : 'off') } catch { /* no storage */ }
        return next;
      });
      // The content column is the user's to size: drag the grip, and we remember.
      const WIDTH_KEY = 'dsh-ai-panel:content-width';
      const [contentWidth, setContentWidth] = React.useState(() => {
        let saved = NaN;
        try { saved = Number(localStorage.getItem(WIDTH_KEY)) } catch { /* no storage */ }
        if (Number.isFinite(saved) && saved >= 560) return saved;
        // Fall back to the host's own content width so the two columns line up.
        try {
          const host = getComputedStyle(document.documentElement).getPropertyValue('--dsh-chat-content-width').trim();
          const px = Number.parseFloat(host);
          if (Number.isFinite(px) && px >= 560) return Math.round(px);
        } catch { /* ignore */ }
        return 912;
      });
      const [dragging, setDragging] = React.useState(false);
      const startResize = (event, side) => {
        event.preventDefault();
        // The content column lives inside .ap-body-wrap (the left column), NOT the
        // whole panel: the rail takes the right side. Measuring against the panel
        // would put the column half a rail off centre, which is exactly the bug.
        const wrap = event.currentTarget.parentElement;
        if (!wrap) return;
        const rect = wrap.getBoundingClientRect();
        const center = rect.left + rect.width / 2;
        const maxWidth = Math.max(560, rect.width - 60);
        const grip = event.currentTarget;
        try { grip.setPointerCapture(event.pointerId) } catch { /* ignore */ }
        setDragging(true);
        const onMove = (moveEvent) => {
          // --ap-content is the column width *including* its 16px gutters.
          const wanted = Math.round(2 * (center - moveEvent.clientX)) + 32;
          setContentWidth(Math.min(maxWidth + 32, Math.max(560, wanted)));
        };
        const onUp = () => {
          setDragging(false);
          grip.removeEventListener('pointermove', onMove);
          grip.removeEventListener('pointerup', onUp);
          grip.removeEventListener('pointercancel', onUp);
          setContentWidth((width) => {
            try { localStorage.setItem(WIDTH_KEY, String(width)) } catch { /* no storage */ }
            return width;
          });
        };
        // Pointer capture keeps the drag alive even when the cursor leaves the strip.
        grip.addEventListener('pointermove', onMove);
        grip.addEventListener('pointerup', onUp);
        grip.addEventListener('pointercancel', onUp);
      };
      const [attachments, setAttachments] = React.useState([]);
      const fileRef = React.useRef(null);
      // 模型 + 思考深度二合一选择器（v107）：位置同样按按钮位置算好。
      const [pickerOpen, setPickerOpen] = React.useState(false);
      const [pickerAnchor, setPickerAnchor] = React.useState(null);
      const pickerRef = React.useRef(null);
      const togglePicker = () => {
        if (pickerOpen) { setPickerOpen(false); return; }
        const node = pickerRef.current;
        if (!node) return;
        const rect = node.getBoundingClientRect();
        setPickerAnchor({
          above: rect.top >= 420 || rect.top >= window.innerHeight - rect.bottom,
          left: Math.max(8, Math.min(rect.left, window.innerWidth - 356)),
          top: rect.bottom + 6,
          bottom: window.innerHeight - rect.top + 6,
        });
        setPickerOpen(true);
      };
      // 「＋」菜单：位置在点开那一刻按按钮的位置算好（默认往上开，贴左边）。
      const [plusOpen, setPlusOpen] = React.useState(false);
      const [plusAnchor, setPlusAnchor] = React.useState(null);
      const plusRef = React.useRef(null);
      const togglePlus = () => {
        if (plusOpen) { setPlusOpen(false); return; }
        const node = plusRef.current;
        if (!node) return;
        const rect = node.getBoundingClientRect();
        setPlusAnchor({
          above: rect.top >= 320 || rect.top >= window.innerHeight - rect.bottom,
          left: Math.max(8, Math.min(rect.left, window.innerWidth - 316)),
          top: rect.bottom + 6,
          bottom: window.innerHeight - rect.top + 6,
        });
        setPlusOpen(true);
      };

      const pickFiles = () => fileRef.current?.click();
      const ingestFiles = async (files) => {
        for (const file of files.slice(0, 3)) {
          const name = file.name || '粘贴的图片';
          try {
            if (file.type.startsWith('image/')) {
              const dataUrl = await shrinkImage(file);
              setAttachments((list) => [...list, { id: `${Date.now()}-${name}`, name, dataUrl }].slice(-4));
            } else if (file.type.startsWith('video/')) {
              const frames = await videoFrames(file);
              setAttachments((list) => [...list, ...frames.map((dataUrl, index) => ({
                id: `${Date.now()}-${index}-${name}`,
                name: `${name} · 第 ${index + 1} 帧`,
                dataUrl,
              }))].slice(-4));
            } else {
              setModelNote(`${name}：只支持图片或视频`);
            }
          } catch (error) {
            setModelNote(`${name}：${String(error?.message || error)}`);
          }
        }
      };
      const onFiles = async (event) => {
        const files = [...(event.target.files || [])];
        event.target.value = '';
        await ingestFiles(files);
      };
      // Ctrl+V 直接粘贴剪贴板里的截图（以前只能点「＋」选图）。
      const onPaste = (event) => {
        const items = [...(event.clipboardData?.items || [])];
        const files = items
          .filter((item) => item.kind === 'file' && String(item.type || '').startsWith('image/'))
          .map((item) => item.getAsFile())
          .filter(Boolean);
        if (!files.length) return;
        event.preventDefault();
        void ingestFiles(files);
      };
      const [modelNote, setModelNote] = React.useState('');
      // Follow the bottom only while the reader is already there; never yank the
      // view away from text someone is reading.
      const stickRef = React.useRef(true);
      const [showJump, setShowJump] = React.useState(false);

      // Show the model this CLI is really configured with, instead of a blank box.
      React.useEffect(() => {
        let alive = true;
        fetch(`/dsh-ai-panel/models?cli=${cli}`)
          .then((res) => res.json())
          .then((data) => {
            if (!alive || !data.ok) return;
            // 刷新页面不会打断正在跑的这一轮（服务端已经不再因断开而杀进程），
            // 所以要把「它还在跑」接回来：发送键变「停止」，用户随时能真的停。
            // ★ 2026-12-31：按线程接回（data.runs 是全部正在跑的会话）。
            const current = STORES[cli].get();
            const list = Array.isArray(data.runs) && data.runs.length
              ? data.runs
              : (data.running && data.running.running ? [data.running] : []);
            const nextRuns = {};
            for (const item of list) {
              if (!item || !item.threadKey) continue;
              if (!current.threads.some((thread) => thread.key === item.threadKey)) continue;
              nextRuns[item.threadKey] = { turnId: item.turnId || null, startedAt: Date.now() - (Number(item.seconds) || 0) * 1000 };
            }
            if (Object.keys(nextRuns).length) {
              STORES[cli].set({ runs: nextRuns, runningThread: Object.keys(nextRuns)[0] });
              // ★ v1.4：刷新页面后接回「运行中」时，顺手把这一轮的流挂回来（后续输出直接
              //   续上），并把最后一条气泡改回「运行中」。
              for (const [key, info] of Object.entries(nextRuns)) {
                if (info.turnId && attachedTurnByThread.current.get(key) !== info.turnId) {
                  attachedTurnByThread.current.set(key, info.turnId);
                  void attachTurnStream(info.turnId, key);
                }
                const sec = list.find((item) => item.threadKey === key)?.seconds;
                setModelNote(key === current.activeKey
                  ? `上一轮还在跑${sec ? `（已 ${sec} 秒）` : ''}——点发送键可以停止它`
                  : `${Object.keys(nextRuns).length} 条会话在跑 —— 切过去可看、可停`);
              }
            } else if (!Object.keys(current.runs || {}).length && current.runningThread) {
              STORES[cli].set({ runningThread: null });
            }
            // An old host does not know a newer agent and answers as if it were
            // claude (models, icon, history). Listing another CLI's models here
            // would be a lie, so the box says so instead.
            setModels({
              current: data.current ?? null,
              options: data.options ?? [],
              source: data.source ?? '',
              stale: Boolean(data.cli) && data.cli !== cli,
            });
            // ★ 2026-12-17「pi 为什么不能选择模型」：localStorage 里存着的「本轮临时模型」若是旧通道名
            //   （路由改造前选过的 minimax-cn/MiniMax-M4 之类），它已不在当前 router/* 清单里 ——
            //   渲染时会被当成「自定义模型」显示成输入框，把下拉框顶掉。清单到了就把它作废、回到下拉。
            //   只在「带斜杠的 provider 前缀已经不在清单里」时清，手打的自定义模型名不受影响。
            const options = Array.isArray(data.options) ? data.options : [];
            const chosen = String(STORES[cli].get().model || '').trim();
            const providerOf = (name) => (name.includes('/') ? name.slice(0, name.indexOf('/')) : '');
            const knownProviders = new Set(options.map(providerOf).filter(Boolean));
            if (chosen && chosen !== data.current && !options.includes(chosen)
              && providerOf(chosen) && knownProviders.size > 0 && !knownProviders.has(providerOf(chosen))) {
              STORES[cli].set({ model: '' });
              setModelNote(`之前的临时模型「${chosen}」已不在可选清单里，已回到默认（${data.current || 'CLI 默认'}）—— 下拉里可以重新选。`);
            }
          })
          .catch(() => { /* the box still accepts a manual name */ });
        return () => { alive = false; };
      }, [cli, threads.length]);

      // ★ 2026-12-20：刷新页面后接回来的「运行中」只是服务端状态，原来那一条 SSE
      //   已经不在了 —— 跑完时前端收不到 done，界面会永远停留在「运行中 · N 分」。
      //   所以这里在「busy 但没有活着的流」时轮询服务端，跑完就把状态收回来，
      //   并顺手把 claude 的最终答复从会话转录里补回气泡（刷新期间丢的那段）。
      /** ★ v1.4：刷新页面 / 连接断了之后，用 turnId 挂回这一轮的流（只收后续事件）。 */
      const attachTurnStream = async (turnId, threadKey) => {
        // 刷新页面后 restore() 会把所有消息标成 done；这一轮还在跑，把最后一条改回「运行中」。
        patchLastIn(threadKey, (message) => (message && message.role === 'assistant'
          ? { ...message, done: false, endedAt: null } : message));
        try {
          const res = await fetch(`/dsh-ai-panel/chat-stream?turn=${encodeURIComponent(turnId)}&after=tail`, {
            headers: { accept: 'text/event-stream' },
          });
          if (!res.ok || !res.body) return;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index;
            while ((index = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, index).trim();
              buffer = buffer.slice(index + 2);
              if (!frame.startsWith('data:')) continue;
              let event;
              try { event = JSON.parse(frame.slice(5).trim()); } catch { continue; }
              if (applyPanelEvent(threadKey, event)) {
                if (attachedTurnByThread.current.get(threadKey) === turnId) attachedTurnByThread.current.delete(threadKey);
                return;
              }
            }
          }
        } catch { /* 下一轮再试 */ }
        if (attachedTurnByThread.current.get(threadKey) === turnId) attachedTurnByThread.current.delete(threadKey);
      };

      React.useEffect(() => {
        if (!runKeys.length) return undefined;
        let alive = true;
        const syncRuns = async () => {
          if (!STORES[cli].get().busy) return;
          try {
            const res = await fetchTimeout(`/dsh-ai-panel/models?cli=${cli}`, {}, 10000);
            const data = await res.json();
            if (!alive || !data.ok) return;
            const cur = STORES[cli].get();
            const local = cur.runs || {};
            const serverRuns = Array.isArray(data.runs) && data.runs.length
              ? data.runs
              : (data.running && data.running.running ? [data.running] : []);
            const serverByKey = new Map();
            for (const item of serverRuns) {
              if (item && item.threadKey) serverByKey.set(item.threadKey, item);
            }
            const nextRuns = { ...local };
            let runsChanged = false;
            // 1) 服务端还在跑、本地没挂上流的 → 挂回来（刷新页面 / 另一个标签页 / 飞书起的那一轮）
            for (const [key, item] of serverByKey) {
              if (!cur.threads.some((thread) => thread.key === key)) continue;
              if (!nextRuns[key]) { nextRuns[key] = { turnId: item.turnId || null, startedAt: Date.now() - (Number(item.seconds) || 0) * 1000 }; runsChanged = true; }
              const tid = item.turnId;
              if (tid && attachedTurnByThread.current.get(key) !== tid && !streamsByThread.current.has(key)) {
                attachedTurnByThread.current.set(key, tid);
                void attachTurnStream(tid, key);
              }
            }
            // 2) 本地以为还在跑、服务端已经没了 → 这一轮结束了但没收到 done（连接断过）：收尾并补答复
            //    （本地还在发起的流如果还挂着 controller，说明请求刚发出、服务端还没登记，先不判死）
            for (const key of Object.keys(local)) {
              if (serverByKey.has(key)) continue;
              if (streamsByThread.current.has(key)) continue;
              delete nextRuns[key];
              runsChanged = true;
              const thread = cur.threads.find((item) => item.key === key);
              const sid = thread?.sessionId;
              let lastAnswer = null;
              if ((cli === 'claude' || cli === 'codex') && sid) {
                try {
                  const sres = await fetchTimeout(`/dsh-ai-panel/session?cli=${cli}&id=${encodeURIComponent(sid)}`, {}, 20000);
                  const sdata = await sres.json();
                  if (sdata && sdata.ok) {
                    lastAnswer = [...(sdata.messages || [])].reverse()
                      .find((item) => item && item.role === 'assistant' && (item.text || '').trim()) || null;
                  }
                } catch { /* transcript 读不到就只收状态 */ }
              }
              if (!alive) return;
              patchLastIn(key, (message) => {
                if (!message || message.role !== 'assistant') return message;
                const list = STORES[cli].get().threads.find((item) => item.key === key)?.messages || [];
                const priorTexts = list.slice(0, -1)
                  .filter((entry) => entry.role === 'assistant')
                  .map((entry) => String(entry.text || '').trim());
                const candidate = lastAnswer && lastAnswer.text ? String(lastAnswer.text) : '';
                const fresh = candidate && !priorTexts.includes(candidate.trim()) ? candidate : '';
                const recovered = fresh && fresh.length > String(message.text || '').length;
                const freshThinking = fresh ? String(lastAnswer?.thinking || '') : '';
                const thinking = freshThinking.length > String(message.thinking || '').length
                  ? freshThinking : (message.thinking || '');
                const notices = recovered || String(message.text || '').trim()
                  ? message.notices
                  : [...(message.notices || []), '连接中断期间这一轮没有可接回的答复（面板可能重启过，或 CLI 被中断）'].slice(-6);
                return {
                  ...message,
                  text: recovered ? fresh : message.text,
                  thinking,
                  tools: (message.tools && message.tools.length) ? message.tools : (lastAnswer?.tools || []),
                  notices,
                  done: true,
                  endedAt: message.endedAt || Date.now(),
                };
              });
              setModelNote('上一轮已经跑完（自动接回的答复）');
              markBackgroundDone();
            }
            if (runsChanged) {
              const keys = Object.keys(nextRuns);
              store.set({ runs: nextRuns, runningThread: keys[0] || null });
            }
          } catch { /* 服务端没应答就下轮再问 */ }
        };
        const timer = setInterval(() => { void syncRuns(); }, 4000);
        // ★ 2027-01-02 手机切后台再回来「卡住」：系统会把 SSE 挂起（reader 不返回、
        //   也不报错），流还留在 streamsByThread 里 ⇒ 4 秒轮询一直跳过这一轮，界面
        //   停在「运行中」。回到前台时丢掉挂死的流引用并立刻同步一次：服务端还在跑
        //   就重新挂回（chat-stream），已经跑完就走「补答复」分支。
        const onVis = () => {
          if (document.hidden) return;
          streamsByThread.current.clear();
          attachedTurnByThread.current.clear();
          void syncRuns();
        };
        document.addEventListener('visibilitychange', onVis);
        return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
      }, [runKeys.join(','), cli]);

      // Only follow new output when the reader is already at the bottom.
      React.useEffect(() => {
        const node = scrollRef.current;
        if (node && stickRef.current) node.scrollTop = node.scrollHeight;
      }, [messages]);

      // ★ 2027-01-02：切会话 / 从「总览」回到对话 / 切回终端时，.ap-body 刚显示出来
      //   （之前 display:none 或还没挂载），[messages] 那次 effect 跑的时候 scrollHeight
      //   还是 0，于是停在顶部、要手动拉到最底。这里在布局稳定后补一次：新打开的会话
      //   默认就停在最底部；正在往上翻看旧消息（stickRef=false）时不抢位置。
      React.useEffect(() => {
        if (showHome || showTerm) return undefined;
        stickRef.current = true;
        const toBottom = () => {
          const node = scrollRef.current;
          if (node && stickRef.current) node.scrollTop = node.scrollHeight;
        };
        toBottom();
        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(toBottom) : null;
        const t1 = setTimeout(toBottom, 120);
        const t2 = setTimeout(toBottom, 450);
        return () => {
          if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
          clearTimeout(t1); clearTimeout(t2);
        };
      }, [activeKey, showHome, showTerm]);

      // 右侧「提问刻度」（用户要求）：一列横杠，每根代表他的一次提问，点一下跳过去。
      const userTurns = React.useMemo(
        () => messages
          .map((message, index) => ({ message, index }))
          .filter((item) => item.message.role === 'user'),
        [messages],
      );
      const [tickAt, setTickAt] = React.useState(0);

      const onBodyScroll = () => {
        const node = scrollRef.current;
        if (!node) return;
        const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
        stickRef.current = atBottom;
        setShowJump((previous) => (previous === !atBottom ? previous : !atBottom));
        // 右侧刻度：当前阅读位置落在哪一次提问上
        const marks = node.querySelectorAll('[data-user="1"]');
        if (marks.length) {
          const top = node.getBoundingClientRect().top;
          let at = 0;
          marks.forEach((mark, k) => {
            if (mark.getBoundingClientRect().top - top <= 96) at = k;
          });
          setTickAt(at);
        }
      };

      /** 点右侧某根横杠 → 跳到那一次提问（滚到顶，留一点余量）。 */
      const jumpToUser = (k) => {
        const node = scrollRef.current;
        if (!node) return;
        const mark = node.querySelectorAll('[data-user="1"]')[k];
        stickRef.current = false;
        setTickAt(k);
        if (mark) mark.scrollIntoView({ block: 'start', behavior: 'smooth' });
      };

      const jumpToBottom = () => {
        const node = scrollRef.current;
        stickRef.current = true;
        setShowJump(false);
        if (node) node.scrollTop = node.scrollHeight;
      };

      // The panel exists to receive a task: focus the box the moment it opens.
      // ★ 2027-01-01：手机上不在加载时自动聚焦 —— 一进页面就弹软键盘会立刻触发
      //   iOS 可视视口滚移（以前直接黑屏），用户还没看内容就被键盘挡住。
      React.useEffect(() => {
        if (isMobileUi()) return;
        if (inputRef.current) inputRef.current.focus();
      }, []);

      // 旧版（v85 及以前）存下的回答把「调用工具前口播」和最终答复拼在一条正文里；
      // 打开会话时用 CLI 会话原文做一次拆分（只做确定的后缀匹配，失败不动）。
      React.useEffect(() => {
        if (cli !== 'claude' || !sessionId) return;
        const thread = STORES.claude.get().threads.find((item) => item.key === activeKey);
        if (thread) void repairLegacyNarration(STORES.claude, thread);
      }, [cli, activeKey, sessionId]);

      // Claude Code keeps transcripts on disk; list them the first time the
      // history drawer opens, so older CLI sessions are reachable too.
      const openHistory = () => {
        const next = !showHistory;
        setShowHistory(next);
        if (!next || cli !== 'claude' || disk !== null) return;
        setDisk('loading');
        setHistoryError('');
        fetch(`/dsh-ai-panel/history?cli=${cli}`)
          .then((res) => res.json())
          .then((data) => {
            if (!data.ok) throw new Error(data.error || '读取历史失败');
            setDisk({ sessions: data.sessions ?? [], note: data.note ?? '' });
          })
          // Keep `disk` null so reopening the drawer retries instead of caching the failure.
          .catch((error) => { setDisk(null); setHistoryError(String(error.message || error)); });
      };

      const openDiskSession = async (entry) => {
        setHistoryError('');
        try {
          const res = await fetch(`/dsh-ai-panel/session?cli=${cli}&id=${encodeURIComponent(entry.id)}`);
          const data = await res.json();
          if (!data.ok) throw new Error(data.error || '载入失败');
          store.addThread({
            ...newThread(entry.id, entry.title),
            // ★ 2026-12-30：历史会话导入的消息也补稳定 id + 递增时间，否则会被服务端
            //   重复造 legacy id、排序时挤到最前面。
            messages: (data.messages ?? []).map((message, index) => {
              const withMeta = { ...message, done: true, ts: Number(message.ts) || Date.now() + index };
              return { ...withMeta, id: messageContentId(withMeta) };
            }),
          });
          setShowHistory(false);
        } catch (error) {
          setHistoryError(String(error.message || error));
        }
      };

      /** 按会话 key 改最后一条消息（流式输出写回它出发的会话，而不是眼前切到的会话）。 */
      const patchLastIn = (key, fn) => store.patchThreadByKey(key, (thread) => {
        const next = thread.messages.slice();
        const index = next.length - 1;
        if (index >= 0) next[index] = fn(next[index]);
        return { ...thread, messages: next };
      });
      const patchLast = (fn) => patchLastIn(store.get().activeKey, fn);

      /**
       * ★ v1.4 断线续传：把服务端一条 SSE 事件应用到某条会话上（send 的 /chat 流、
       * 断线重连的 /chat-stream、以及刷新页面后接回的那条流，都走这一个入口）。
       * 返回 true 表示这一轮收到了 done。
       */
      // ★ 2026-12-31：同一 seq 的事件只能应用一次 —— 以前 /chat 主流的 applyEvent 有
      //   lastSeq 去重，但「刷新页面后挂回」的 attachTurnStream 直接调 applyPanelEvent，
      //   没有任何去重；重连/挂回撞上同一条 text 事件就会把整段答复追加第二遍
      //   （实测 02:19、02:29 两条答复都是 A + "\n\n" + A 的翻倍文本）。
      //   去重表按会话线程记，只留最近 4000 个 seq。
      /** ★ 2026-12-31：一条会话的回合结束/被停时，只摘掉它自己的 run 槽。 */
      const clearRun = (threadKey) => {
        const cur = STORES[cli].get();
        const next = { ...(cur.runs || {}) };
        delete next[threadKey];
        const keys = Object.keys(next);
        STORES[cli].set({ runs: next, runningThread: keys[0] || null });
      };
      const applyPanelEvent = (threadKey, event) => {
        if (!event || typeof event !== 'object') return false;
        if (event.kind === 'turn') return false;
        if (Number.isFinite(event.seq)) {
          let seen = appliedSeqByThread.current.get(threadKey);
          if (!seen) { seen = new Set(); appliedSeqByThread.current.set(threadKey, seen); }
          if (seen.has(event.seq)) return false;
          seen.add(event.seq);
          if (seen.size > 4000) seen.clear();
        }
        const patchTurn = (fn) => patchLastIn(threadKey, fn);
        let finished = false;
        try {
          if (event.kind === 'session') store.patchThreadByKey(threadKey, (target) => ({ ...target, sessionId: event.id || null }));
          else if (event.kind === 'text') patchTurn((message) => {
            let thinking = message.thinking || '';
            if (event.fromNarration) {
              const lifted = String(event.text || '').trim();
              if (lifted && thinking.trim() === lifted) thinking = '';
              else if (lifted && thinking.endsWith(lifted)) thinking = thinking.slice(0, -lifted.length).trim();
            }
            const next = String(event.text ?? '');
            // 同一段正文再来一次（重连补发 / CLI 重复事件）不再追加第二遍
            if (next && (message.text === next || (message.text || '').endsWith(`\n\n${next}`))) {
              return { ...message, thinking };
            }
            return {
              ...message,
              thinking,
              text: message.text ? `${message.text}\n\n${next}` : next,
            };
          });
          else if (event.kind === 'tool') patchTurn((message) => {
            const narration = String(message.text || '').trim();
            const nextTools = [...(message.tools || []), { name: event.name, detail: event.detail, args: event.args }];
            const steps = (Number(message.steps) || 0) + 1;
            if (!narration) return { ...message, tools: nextTools, steps };
            return {
              ...message,
              text: '',
              thinking: ((message.thinking || '') + (message.thinking ? '\n\n' : '') + narration).slice(-8000),
              tools: nextTools,
              steps,
            };
          });
          else if (event.kind === 'thinking') patchTurn((message) => ({
            ...message,
            thinking: ((message.thinking || '') + (message.thinking ? '\n\n' : '') + event.text).slice(-8000),
          }));
          else if (event.kind === 'diff') patchTurn((message) => ({
            ...message,
            diffs: [...(message.diffs || []), { path: event.path, before: event.before, after: event.after, patch: event.patch }],
          }));
          else if (event.kind === 'notice') patchTurn((message) => ({ ...message, notices: [...(message.notices || []), String(event.text || '')].slice(-6) }));
          else if (event.kind === 'approval') {
            patchTurn((message) => ({
              ...message,
              approvals: [...(message.approvals || []), {
                id: event.id, tool: event.tool, detail: event.detail, args: event.args, decided: null,
              }].slice(-12),
            }));
            const holder = (STORES[cli].get().threads || []).find((item) => item.key === threadKey);
            NotifyHub.fire({
              kind: 'approval',
              tag: `pi-tower-approval-${event.id || Date.now()}`,
              title: `${label(cli)} 需要你批准`,
              body: `${event.tool || '工具'} · ${String(event.detail || '').slice(0, 180)}${holder?.title ? `（${holder.title}）` : ''}`,
            });
          }
          else if (event.kind === 'approval-end') patchTurn((message) => ({
            ...message,
            approvals: (message.approvals || []).map((item) => (item.id === event.id
              ? { ...item, decided: event.allow ? 'allow' : (event.timedOut ? 'timeout' : 'deny') }
              : item)),
          }));
          else if (event.kind === 'error') patchTurn((message) => ({ ...message, error: noteWriterConflict(event.text, threadKey) }));
          else if (event.kind === 'result') patchTurn((message) => ({
            ...message,
            cost: event.cost,
            sessionCost: event.sessionCost ?? message.sessionCost,
            // 服务端没带 cumulative（opencode 这种逐步骤成本）就当本轮增量
            costCumulative: event.cumulative === undefined ? false : event.cumulative === true,
            model: event.model || message.model,
            turns: event.turns ?? message.turns,
            usage: event.usage ?? message.usage,
          }));
          else if (event.kind === 'usage') patchTurn((message) => ({
            ...message,
            usage: event.usage,
            ...(event.turns != null ? { turns: event.turns } : {}),
            ...(event.steps != null ? { steps: event.steps } : {}),
            ...(event.model ? { model: event.model } : {}),
          }));
          else if (event.kind === 'artifacts') patchTurn((message) => ({
            ...message,
            artifacts: (Array.isArray(event.items) ? event.items : [])
              .filter((item) => item && typeof item.path === 'string')
              .slice(0, 12),
          }));
          else if (event.kind === 'done') {
            finished = true;
            patchTurn((message) => ({ ...message, done: true, endedAt: Date.now() }));
            clearRun(threadKey);
            if (!Object.keys(STORES[cli].get().runs || {}).length) setModelNote('');
            markBackgroundDone();
            BUSY_HUB.refresh();
            const after = STORES[cli].get();
            const holder = (after.threads || []).find((item) => item.key === threadKey);
            const last = [...(holder?.messages || [])].reverse();
            const answer = last.find((item) => item.role === 'assistant' && (item.text || '').trim());
            const failed = last.find((item) => item.role === 'assistant' && item.error);
            NotifyHub.fire({
              kind: 'done',
              tag: `pi-tower-done-${threadKey}`,
              title: failed ? `${label(cli)} 这一轮出错了` : `${label(cli)} 答完了`,
              body: `${holder?.title ? `${holder.title}：` : ''}${String(failed?.error || answer?.text || '').replace(/\s+/g, ' ').trim().slice(0, 200)}`,
            });
          }
        } catch { /* malformed event */ }
        return finished;
      };

      /** A panel-side command's answer: a short pair of bubbles, never sent to the CLI. */
      const pushNote = (text, note) => {
        if (!note) return;
        // ★ 2026-12-30：面板指令气泡以前没有 id/ts ⇒ 服务端每条都换一个 legacy id、
        //   重复上传会堆副本，且按 ts 排序时掉到历史最前面。现在给稳定 id 和此刻的 ts。
        const now = Date.now();
        store.patchThread((thread) => ({
          ...thread,
          messages: [
            ...thread.messages,
            { id: makeMessageId('u'), role: 'user', text, tools: [], ts: now, done: true, origin: 'desktop' },
            { id: makeMessageId('a'), role: 'assistant', text: note, tools: [], ts: now + 1, done: true, origin: 'desktop' },
          ],
        }));
      };

      /** Answer the CLI's permission question: it is parked until this lands. */
      const decideApproval = (id, allow) => {
        // 审批卡属于「带着这张卡」的那条会话（点的是眼前这条里的卡就改眼前这条）——
        // 多会话并发时不能再用 runningThread 了。
        const cur = store.get();
        const holder = (cur.threads || []).find((thread) => (thread.messages || []).some((message) => (message.approvals || []).some((item) => item.id === id)));
        const key = holder ? holder.key : cur.activeKey;
        patchLastIn(key, (message) => ({
          ...message,
          approvals: (message.approvals || []).map((item) => (item.id === id
            ? { ...item, decided: allow ? 'allow' : 'deny' }
            : item)),
        }));
        fetch('/dsh-ai-panel/approve', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, allow }),
        }).catch(() => {});
      };

      /**
       * 停止这一轮。★ 断开连接本身已经不代表停止了（浏览器刷新 / 网络抖动都会
       * 断），所以先明确告诉服务端「是用户在点停止」，再断开这一条流。
       */
      const stop = () => {
        // ★ 2026-12-31：停「眼前这条会话」的回合（不再停整个席位）。
        const runningKey = store.get().activeKey;
        stoppedThreads.current.add(runningKey);
        fetch('/dsh-ai-panel/stop', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cli, threadKey: runningKey }),
        }).catch(() => {});
        const controller = streamsByThread.current.get(runningKey);
        if (controller) {
          try { controller.abort(); } catch { /* 已结束 */ }
          streamsByThread.current.delete(runningKey);
        }
        clearRun(runningKey);
        patchLastIn(runningKey, (message) => ({ ...message, error: message.error || '已停止', done: true }));
        const waiting = (store.get().queue || []).length;
        if (waiting) setModelNote(`已停止；排队中的 ${waiting} 条没有自动发出（点发送才会继续）`);
      };

      /** Save the open conversation as Markdown. */
      const exportThread = () => {
        const active = threads.find((thread) => thread.key === activeKey) ?? threads[0];
        const lines = [
          `# ${threadTitle(active)}`,
          '',
          `- CLI：${label(cli)}`,
          `- 会话 id：${active.sessionId || '（未建立）'}`,
          `- 更新时间：${new Date(active.updatedAt).toLocaleString()}`,
          '',
        ];
        for (const message of active.messages) {
          lines.push(`## ${message.role === 'user' ? '我' : label(cli)}`);
          if (message.tools && message.tools.length > 0) {
            for (const tool of message.tools) lines.push(`> ▸ ${toolLabel(tool)}`);
            lines.push('');
          }
          if (message.diffs && message.diffs.length > 0) {
            for (const diff of message.diffs) lines.push(`> 改动：${diff.path || '（未报告文件名）'}`);
            lines.push('');
          }
          if (message.thinking) lines.push('> 思考', ...String(message.thinking).split('\n').map((line) => `> ${line}`), '');
          lines.push(message.role === 'assistant' ? stripDeliveredTags(message.text || '', false) : (message.text || ''), '');
          if (message.error) lines.push(`> 错误：${message.error}`, '');
          if (message.cost) lines.push(isIncrementalCost(message) ? `本轮成本 ≈ $${Number(message.cost).toFixed(4)}` : `成本 ≈ $${Number(message.cost).toFixed(4)}（会话累计）`, '');
        }
        const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${cli}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`;
        anchor.click();
        URL.revokeObjectURL(url);
      };

      /** Total spend recorded in this conversation, if the CLI reported any. */
      // ★ 2026-12-31：claude 的 cost 现在逐轮是「本轮增量」（costCumulative=false），可以相加；
      //   旧数据里 cost 是整场会话累计（costCumulative=true 或旧版本没写这个字段），
      //   直接相加会翻几倍 —— 逐条走：增量累加，累计快照直接覆盖总额。
      const isIncrementalCost = (message) => Boolean(message) && message.costCumulative === false;
      const totalCost = (list) => {
        let total = 0;
        for (const message of (list || [])) {
          const value = Number(message?.cost);
          if (!Number.isFinite(value) || value <= 0) continue;
          if (isIncrementalCost(message)) total += value;
          else total = value;
        }
        return total;
      };

      const HELP_TEXT = [
        '/new      新建对话',
        '/history  打开历史（含 Claude 磁盘会话）',
        '/export   导出当前对话为 Markdown',
        '/model    查看当前模型',
        '/model <名字>  本次临时换模型；/model default 还原',
        '/openui <问题>   这一轮让模型用 OpenUI 卡片回答（试点；claude / codex / pi / opencode / mcode）',
        '/cost     本会话累计成本',
        '/stop     停止正在运行的这一轮',
        '/help     显示这份清单',
      ].join('\n');

      /**
       * Panel-side slash commands: they run locally and never reach the CLI,
       * which is how the panel offers actions the non-interactive mode cannot.
       */
      const runCommand = (raw) => {
        const parts = raw.slice(1).trim().split(/\s+/);
        const name = (parts.shift() || '').toLowerCase();
        const arg = parts.join(' ').trim();
        if (!name) return null;
        if (name === 'help' || name === '?') return HELP_TEXT;
        if (name === 'new') { store.startThread(); setShowHistory(false); return '已新建对话。';
        }
        if (name === 'history' || name === 'resume') { setShowHistory(true); return null; }
        if (name === 'export') { exportThread(); return '已导出当前对话（Markdown）。'; }
        if (name === 'clear') { store.set({ input: '' }); return null; }
        if (name === 'stop') {
          if (!viewBusy && !runKeys.length) return '当前没有在运行的回合。';
          stop();
          return '已停止。';
        }
        if (name === 'cost') {
          const sum = totalCost(messages);
          return sum > 0
            ? `本会话累计成本 ≈ $${sum.toFixed(4)}（${messages.length} 条消息）`
            : '这个 CLI 还没回报成本（Codex 不提供逐轮成本）。';
        }
        if (name === 'model') {
          // ★ 2026-12-31：这里以前只看 CLI 配置文件里的 models.current，和状态栏 / 选择器
          //   对不上（本席位自己设的默认、或上一轮 CLI 自报的模型才是实际在用的）。
          const effectiveModel = lastTurnModel || model || defaultModel || models.current || '';
          if (!arg) {
            return `当前模型：${effectiveModel || 'CLI 默认'}`
              + (model ? `\n本次临时覆盖为：${model}` : (defaultModel ? `\n本席位默认：${defaultModel}` : '\n未覆盖（用 CLI 配置里的模型）'));
          }
          if (arg === 'default' || arg === 'clear') {
            store.set({ model: '' });
            return `已清除临时覆盖，回到 ${defaultModel || models.current || 'CLI 默认'}。`;
          }
          store.set({ model: arg });
          return `本次临时使用 ${arg}（不影响 CLI 配置）。`;
        }
        if (name === 'openui') {
          // 2026-12-16 试点：卡片回答。命令本身不发给 CLI —— 改成一次特殊发送（openui 标记），
          // 服务端会给提示词接上官方的 openui-lang 系统提示，模型只回 OpenUI Lang，前端画成卡片。
          if (!arg) return '用法：/openui <问题> —— 这一轮让模型用 OpenUI 卡片回答（例如 /openui 给我看看模型路由的状态卡片）';
          if (!OPENUI_CLIS.has(cli)) {
            return `${label(cli)} 这一轮用不了 OpenUI 卡片模式：它把提示词放命令行参数里，Windows 命令行装不下官方的 47KB 系统提示。换 claude / codex / pi / opencode / mcode 试试。`;
          }
          send({ text: arg, openui: true, display: `/openui ${arg}` });
          return null;
        }
        return `未知命令 /${name}。输入 /help 查看可用命令。`;
      };

      /** Turn the CLI's thread-lock error into something actionable. */
      const noteWriterConflict = (text, key = store.get().activeKey) => {
        const raw = String(text ?? '');
        if (!/already has an active writer/i.test(raw)) return raw;
        // The lock belongs to a codex process that survived a Stop; resuming that
        // thread can never succeed, so start the next send on a fresh session.
        store.patchThreadByKey(key, (thread) => ({ ...thread, sessionId: null }));
        return '上一轮的 codex 进程没退干净，还占着这个会话（thread-store conflict）。已自动切成新会话，本面板的历史都在，重发一次就行。';
      };

      /** Drop one queued message. */
      const dropQueued = (id) => {
        store.set({ queue: (store.get().queue || []).filter((item) => item.id !== id) });
      };
      /** Push a queued message into the running turn when the CLI can take it. */
      const promoteQueued = async (item) => {
        const current = STORES[cli].get();
        const runningKey = item.threadKey || current.activeKey;
        // 它自己那条会话还在跑 → 尝试插进去；不跑 → 直接当普通发送发出去
        if (!(current.runs || {})[runningKey]) {
          dropQueued(item.id);
          void send({ text: item.text, pictures: item.pictures || [], threadKey: runningKey });
          return;
        }
        try {
          const res = await fetch('/dsh-ai-panel/steer', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cli, text: item.text, threadKey: item.threadKey || runningKey }),
          });
          const data = await res.json().catch(() => ({}));
          if (data?.ok) {
            dropQueued(item.id);
            setModelNote('已插进正在运行的那一轮，它会先做完当前步骤再按这条调整');
            return;
          }
        } catch { /* fall back to the head of the queue */ }
        const rest = (store.get().queue || []).filter((entry) => entry.id !== item.id);
        store.set({ queue: [item, ...rest] });
        setModelNote(`${label(cli)} 这一轮不能中途插话，已提到队首，结束立刻发`);
      };

      const send = async (override) => {
        const current = STORES[cli].get();
        const threadKey = (override && override.threadKey) || current.activeKey;
        const thread = current.threads.find((item) => item.key === threadKey)
          || current.threads.find((item) => item.key === current.activeKey);
        if (!thread) return;
        const isActiveThread = thread.key === current.activeKey;
        const text = override ? String(override.text ?? '') : String(current.input || '').trim();
        const openuiMode = Boolean(override && override.openui);
        const shownText = override && override.display ? String(override.display) : text;
        const pictures = override ? (override.pictures || []) : attachments.map((item) => item.dataUrl);
        if (!text && !pictures.length) return;
        // While a CLI is running, a new message waits in the queue instead of
        // fighting for the same process. The queue lives in the store so it
        // survives switching to another agent's panel and coming back.
        // ★ 2026-12-31：按「这条会话」判断忙不忙 —— 同一席位的另一条会话在跑，
        //   不影响这条会话自己发（服务端也按 threadKey 分槽）。
        const runs = current.runs || {};
        const threadRunning = Boolean(runs[thread.key]);
        if (threadRunning) {
          const runningKey = thread.key;
          // ★ 2026-12-20 统帅反馈：上一轮还在跑时发的消息只进了本地队列，用户以为
          //   已经送到（实际要等这一轮结束才发，甚至被 CLI 的 mid-turn 机制打乱
          //   时序）。claude / pi 的 CLI 本来就支持 stdin 中途收消息 —— 先真的
          //   /steer 插进当前这一轮，成功就不排队；不支持或这一轮正在收尾时再落回队列。
          // ★ 2026-12-27：只有「发送目标就是正在跑的那条会话」才能 /steer，
          //   否则会把另一条会话的消息塞进这一轮（写错会话）。
          const canSteer = (cli === 'claude' || cli === 'pi') && runningKey === thread.key
            && !pictures.length && text && !openuiMode;
          if (canSteer) {
            try {
              const res = await fetch('/dsh-ai-panel/steer', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ cli, text, threadKey: thread.key }),
              });
              const data = await res.json().catch(() => ({}));
              if (data?.ok) {
                if (!override) store.set({ input: '' });
                setAttachments([]);
                patchLastIn(thread.key, (message) => ({
                  ...message,
                  notices: [...(message.notices || []), `已插话：${shownText.slice(0, 80)}`].slice(-6),
                }));
                setModelNote('已插进正在运行的那一轮，它会做完当前步骤后按这条调整');
                return;
              }
            } catch { /* fall back to the queue */ }
          }
          const next = [...(current.queue || []), { id: `${Date.now()}-${text.slice(0, 12)}`, text, pictures, threadKey: thread.key }].slice(-20);
          if (!override) {
            setAttachments([]);
            store.set({ input: '', queue: next });
          } else {
            store.set({ queue: next });
          }
          setModelNote(`已排队 ${next.length} 条，这一轮结束自动接着发`);
          return;
        }
        // Slash commands are handled here; the CLI never sees them.
        if (isActiveThread && text.startsWith('/')) {
          const note = runCommand(text);
          store.set({ input: '' });
          pushNote(text, note);
          return;
        }
        // An image-only turn still needs an instruction for the model.
        const prompt = text || '请查看附件，并说明你看到了什么、有什么值得注意的地方。';
        const history = thread.messages
          .filter((message) => message.text)
          .map((message) => ({ role: message.role, text: message.text }));
        const sessionId = thread.sessionId;
        stoppedThreads.current.delete(thread.key);
        appliedSeqByThread.current.delete(thread.key); // 新的一轮：服务端 seq 从 1 重新数
        store.set({
          ...(override ? {} : { input: '' }),
          runs: { ...(store.get().runs || {}), [thread.key]: { startedAt: Date.now(), turnId: null } },
          runningThread: thread.key,
        });
        if (!override) setAttachments([]);
        store.patchThreadByKey(thread.key, (target) => ({
          ...target,
          title: target.title || shownText.slice(0, 80),
          messages: [
            ...target.messages,
            { id: makeMessageId('u'), role: 'user', text: shownText, tools: [], images: pictures, origin: 'desktop', ts: Date.now() },
            { id: makeMessageId('a'), role: 'assistant', text: '', tools: [], error: '', done: false, startedAt: Date.now(), origin: 'desktop', ts: Date.now() },
          ],
        }));
        const patchTurn = (fn) => patchLastIn(thread.key, fn);

        let sawDone = false;
        let recovering = false;
        let lastSeq = 0;
        // ★ v1.4 断线续传：turnId 由客户端先生成并随请求带上 —— 就算 POST 的响应
        //   还没读到就断了（或页面刷新），也能用这个 id 去 /chat-stream 接回来。
        let turnId = (() => {
          try { if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID(); } catch { /* fall through */ }
          return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        })();
        // ★ v1.4 断线续传：把收到的事件统一交给 applyEvent（从 /chat 的流、以及断线后
        //   重连 /chat-stream 的流都走它）。同一个 seq 只处理一次，保证不重复不丢。
        const applyEvent = (event) => {
          if (!event || typeof event !== 'object') return;
          if (Number.isFinite(event.seq)) {
            if (event.seq <= lastSeq) return;
            lastSeq = event.seq;
          }
          // 服务端回的 turn id 才是权威的（它可能没采纳客户端提议的那个）。
          if (event.kind === 'turn') { if (typeof event.id === 'string' && event.id) turnId = event.id; return; }
          if (applyPanelEvent(thread.key, event)) sawDone = true;
        };
        // 读一条 SSE 流，把每个 data: 帧交给 applyEvent；返回 true 表示收到 done。
        const readStream = async (reader) => {
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index;
            while ((index = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, index).trim();
              buffer = buffer.slice(index + 2);
              if (!frame.startsWith('data:')) continue;
              let event;
              try { event = JSON.parse(frame.slice(5).trim()); } catch { continue; }
              applyEvent(event);
              if (sawDone) return true;
            }
          }
          return sawDone;
        };
        const controller = new AbortController();
        streamsByThread.current.set(thread.key, controller);
        const isStopped = () => stoppedThreads.current.has(thread.key);
        try {
          const res = await fetch('/dsh-ai-panel/chat', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              cli,
              prompt,
              threadKey: thread.key,
              turnId,
              openui: openuiMode || undefined,
              sessionId,
              history,
              model: (current.model || current.defaultModel || '').trim() || undefined,
              permission: current.permission || undefined,
              thinking: thinking || defaultThinking || undefined,
              images: pictures.length ? pictures : undefined,
            }),
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            const detail = await res.text().catch(() => '');
            throw new Error(`HTTP ${res.status} ${detail.slice(0, 200)}`);
          }
          let readError = null;
          try {
            await readStream(res.body.getReader());
          } catch (streamError) {
            if (isStopped() || (streamError && streamError.name === 'AbortError')) throw streamError;
            readError = streamError; // 连接断了（terminated / network error）：下面走重连
          }
          // ★ v1.4 断线续传：流断了但这一轮还在跑 —— 用 /chat-stream?turn=<id>&after=<seq>
          //   重连（最多 3 次，退避 1s/2s/4s），把断线期间的事件一条不丢地补回来。
          //   只有重连也失败、服务端说这一轮不在了，才退到原来的「自动接回」轮询。
          if (!sawDone && !isStopped()) {
            const runningTurnId = turnId;
            if (runningTurnId) {
              let resumed = false;
              for (let attempt = 0; attempt < 3 && !sawDone && !isStopped(); attempt += 1) {
                await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
                if (isStopped()) break;
                try {
                  const again = await fetch(`/dsh-ai-panel/chat-stream?turn=${encodeURIComponent(runningTurnId)}&after=${lastSeq + 1}`, {
                    headers: { accept: 'text/event-stream' },
                    signal: controller.signal,
                  });
                  if (again.ok && again.body) {
                    resumed = true;
                    await readStream(again.body.getReader());
                    // ★ 2026-12-30：重连的那条流也可能中途又断（没收到 done）——
                    //   以前这里无条件 break，第一次重连失败就没机会再试 2/3 次了。
                    if (sawDone) break;
                  }
                } catch { /* 再试一次 */ }
              }
              if (resumed && sawDone) {
                // 重连成功并收到 done：这一轮完整接回，不留「连接断了」的提示。
              } else if (!sawDone && !isStopped()) {
                throw readError || new Error('network error: stream ended before done');
              }
            } else {
              throw readError || new Error('network error: stream ended before done');
            }
          }
        } catch (error) {
          const aborted = Boolean(error) && error.name === 'AbortError';
          const dropped = !aborted && !isStopped() && isConnectionDrop(error);
          if (dropped) {
            // ★ 2026-12-21 统帅反馈「network error 又出现」：服务端不再因断开杀
            //   CLI，这一轮还在跑；这里不报错、不重发，改成轮询服务端直到跑完并
            //   把最终答复从转录里补回来（下面的 busy 轮询 effect 会接手）。
            recovering = true;
            patchTurn((message) => ({
              ...message,
              notices: [...(message.notices || []), '与面板的连接断了，这一轮还在服务端跑 —— 正在自动接回，不用重发'].slice(-6),
            }));
            setModelNote('连接断了，正在自动接回这一轮…');
          } else {
            patchTurn((message) => ({
              ...message,
              error: aborted ? (message.error || '已停止') : noteWriterConflict(error && error.message ? error.message : error, thread.key),
              done: true,
            }));
          }
        } finally {
          if (streamsByThread.current.get(thread.key) === controller) streamsByThread.current.delete(thread.key);
          if (!recovering) {
            clearRun(thread.key);
            patchTurn((message) => ({ ...message, done: true }));
            BUSY_HUB.refresh();
            const stopped = stoppedThreads.current.has(thread.key);
            stoppedThreads.current.delete(thread.key);
            // 只有「同一条会话」排队的消息才在这一轮结束后自动继续发
            const pending = STORES[cli].get().queue || [];
            const next = pending.find((item) => !item.threadKey || item.threadKey === thread.key) || null;
            if (next && !stopped) {
              store.set({ queue: pending.filter((item) => item !== next) });
              setModelNote('');
              setTimeout(() => { void send(next); }, 50);
            }
          }
        }
      };

      /** 内置技能集合：点「让 AI 帮我对接这个席位」→ 拉技能手册和自检 → 作为一条消息发给当前席位 agent。 */
      const aiSetupSeat = async (target) => {
        const selfRow = (health?.agents || []).find((a) => a.cli === cli);
        if (selfRow && !selfRow.exists) {
          setSetupMsg(`当前席位 ${label(cli)} 还没装好，没法让它代劳 —— 先选一个能用的席位再点「AI 帮装」`);
          return;
        }
        setSetupMsg(`正在读取 ${label(target)} 的对接手册…`);
        try {
          const res = await fetch(`/dsh-ai-panel/cli-setup?cli=${encodeURIComponent(target)}&prompt=1`);
          const data = await res.json();
          if (!data?.ok || !data.prompt) throw new Error(data?.error || '读取对接手册失败');
          setShowHealth(false);
          setSetupMsg(`已把 ${label(target)} 的对接手册交给当前席位，正在执行…`);
          const current = STORES[cli].get();
          if ((current.runs || {})[current.activeKey]) { setSetupMsg('这条会话正在跑，等这一轮结束再点一次'); return; }
          void send({ text: data.prompt, display: `【AI 对接】让 ${label(cli)} 按内置技能手册帮 ${label(target)} 对接` });
        } catch (error) {
          setSetupMsg(`对接助手失败：${String(error?.message || error)}`);
        }
      };

      /** Re-send the prompt of the turn that ends at `index`, after dropping it. */
      const retryTurn = (index) => {
        const current = STORES[cli].get();
        if ((current.runs || {})[current.activeKey]) { setModelNote('正在运行，先停下再重试'); return; }
        let userIndex = -1;
        for (let cursor = index; cursor >= 0; cursor -= 1) {
          if (current.messages[cursor]?.role === 'user') { userIndex = cursor; break; }
        }
        if (userIndex < 0) return;
        const prompt = current.messages[userIndex];
        store.patchThread((thread) => ({ ...thread, messages: thread.messages.slice(0, userIndex) }));
        setTimeout(() => { void send({ text: prompt.text, pictures: prompt.images || [] }); }, 30);
      };

      /** Copy this conversation up to `index` into a new thread (new CLI session). */
      const forkTurn = (index) => {
        const current = STORES[cli].get();
        const thread = newThreadFor(cli, null, `分叉 · ${String(current.title || '未命名').slice(0, 40)}`);
        thread.messages = current.messages.slice(0, index + 1).map((message) => ({ ...message, done: true }));
        thread.updatedAt = Date.now();
        store.addThread(thread);
        setModelNote('已分叉为新会话（CLI 侧从新会话开始，旧会话仍保留）');
      };

      const copyTurn = (index) => {
        const text = stripDeliveredTags(STORES[cli].get().messages[index]?.text || '', false);
        try {
          copyText(text).then((ok) => setModelNote(ok ? '已复制' : '复制失败'));
        } catch {
          setModelNote('复制失败');
        }
      };

      /**
       * 压缩上下文（内部指令）：让当前这家把这段对话压成一份交接摘要，追加在本会话末尾，
       * 原对话保留在上方可回看；sessionId 换成压缩后的新 CLI 会话，下一轮带干净上下文继续。
       * 走的是聊天同一条 /chat 路由且不传 sessionId，所以六家都能用；不改任何一家的配置。
       */
      const compactThread = async () => {
        const current = STORES[cli].get();
        const threadKey = current.activeKey;
        if ((current.runs || {})[threadKey]) { setModelNote('正在运行，先停下再压缩'); return; }
        const transcript = current.messages
          .filter((message) => message.text)
          .map((message) => `${message.role === 'user' ? '我' : label(cli)}：${message.text}`)
          .join('\n\n');
        if (!transcript.trim()) { setModelNote('还没有对话可以压缩'); return; }
        const prompt = '请把下面这段对话压缩成一份交接摘要，方便我在当前会话里接着干。'
          + '只输出摘要本身，不要寒暄，也不要改动任何文件。必须包含：目标、已经做了什么、当前状态、'
          + '关键决定与原因、还没做的事、涉及的文件路径。看不清的地方写「未确认」，不要编。控制在 800 字以内。\n\n'
          + transcript;
        setModelNote('正在压缩上下文…');
        try {
          const res = await fetch('/dsh-ai-panel/chat', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              cli,
              prompt,
              history: [],
              model: (current.model || current.defaultModel || '').trim() || undefined,
              permission: current.permission || undefined,
              thinking: thinking || defaultThinking || undefined,
            }),
          });
          if (!res.ok || !res.body) {
            const detail = await res.text().catch(() => '');
            throw new Error(`HTTP ${res.status} ${detail.slice(0, 200)}`);
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let summary = '';
          let session = null;
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index;
            while ((index = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, index).trim();
              buffer = buffer.slice(index + 2);
              if (!frame.startsWith('data:')) continue;
              let event;
              try { event = JSON.parse(frame.slice(5).trim()); } catch { continue; }
              if (event.kind === 'session' && event.id) session = event.id;
              else if (event.kind === 'text') summary = summary ? `${summary}\n\n${event.text}` : String(event.text || '');
              else if (event.kind === 'error') throw new Error(String(event.text || '它报错了'));
            }
          }
          if (!summary.trim()) throw new Error('它没有给出摘要');
          // ★ 2026-12-31：压缩上下文留在当前会话里 —— 不新开会话、不改 activeKey。
          //   摘要以两条消息（用户指令 + 答复）追加到原会话末尾，原对话完整保留在
          //   上面可以往回看；sessionId 换成压缩后的新 CLI 会话（摘要就是它的上下文），
          //   下一轮继续时带着这份干净上下文跑。
          const now = Date.now();
          store.patchThreadByKey(threadKey, (target) => ({
            ...target,
            sessionId: session || target.sessionId || null,
            messages: [
              ...target.messages,
              { id: makeMessageId('u'), role: 'user', text: '（压缩上下文）把上面这段对话压成一份交接摘要。', tools: [], ts: now, done: true },
              { id: makeMessageId('a'), role: 'assistant', text: summary.trim(), tools: [], ts: now + 1, done: true },
            ].slice(-200),
          }));
          setModelNote('已压缩：摘要追加在本会话末尾，原对话保留在上方，接着聊就行');
        } catch (error) {
          setModelNote(`压缩失败：${String(error?.message || error)}`);
        }
      };

      /** Thinking depth: each CLI names the levels differently, so the list is per-CLI. */
      const thinkingOptions = cli === 'claude'        ? ['low', 'medium', 'high', 'xhigh', 'max']
        : cli === 'codex'
          ? ['minimal', 'low', 'medium', 'high']
          : cli === 'opencode'
              // opencode calls it a "variant": provider-specific reasoning effort.
              ? ['minimal', 'low', 'medium', 'high', 'max']
              : cli === 'kimi'
                // kimi 没有逐轮 CLI 旗标，但支持 KIMI_MODEL_THINKING_EFFORT 环境变量按轮生效
                // （off=关思考 / low / medium / high / xhigh / max）。
                ? ['off', 'low', 'medium', 'high', 'xhigh', 'max']
              : cli === 'mcode'
                // mcode calls it `--effort`; a model that does not support it
                // answers with its own clear error instead of running.
                ? ['low', 'medium', 'high', 'xhigh', 'max']
                : ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];


      // Enter sends (the host's own composer does the same); Shift+Enter inserts
      // a line break so long prompts still work.
      const onKeyDown = (event) => {
        if (event.key !== 'Enter') return
        if (event.shiftKey) return
        if (event.isComposing || event.keyCode === 229) return
        event.preventDefault()
        send()
      };

      // ★ 2027-01-01：Ctrl/⌘+K 呼出全局搜索/命令面板（输入框里也生效；系统/浏览器占用时由浏览器先吃）。
      React.useEffect(() => {
        const onGlobalKey = (event) => {
          const key = String(event.key || '').toLowerCase();
          if (key !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey) return;
          event.preventDefault();
          event.stopPropagation();
          setPaletteOpen((value) => !value);
        };
        window.addEventListener('keydown', onGlobalKey, true);
        return () => window.removeEventListener('keydown', onGlobalKey, true);
      }, []);

      // Neutral accents from the host palette: all five panels should read like
      // one product; the agent's own icon carries its identity.
      const themeVars = {
        '--ap-tint': 'var(--dsw-text-secondary, #a1a1a6)',
        '--ap-tint-soft': 'rgba(237,237,237,.05)',
        '--ap-tint-line': 'rgba(237,237,237,.1)',
      };
      /** 它能不能不问你直接动文件（Claude 会在对话里弹审批卡）。 */
      const permissionOptions = cli === 'claude'
        ? [
          { value: '', label: '默认：动文件前问我' },
          { value: 'acceptEdits', label: '允许它直接改文件' },
          { value: 'plan', label: '只出方案，不动文件' },
          { value: 'bypassPermissions', label: '全部放行（慎用）' },
        ]
        : cli === 'pi'
            ? [
              { value: '', label: '默认：直接改文件' },
              { value: 'trust', label: '信任本项目（少问）' },
            ]
            : cli === 'opencode'
                ? [
                  { value: '', label: '默认：动文件前问我' },
                  { value: 'full', label: '全部放行（慎用）' },
                ]
                : cli === 'kimi'
                // Kimi `-p` is non-interactive: permissions are fixed and
                // --yolo / --auto are rejected together with --prompt.
                ? [{ value: '', label: '默认：非交互固定自动放行' }]
              : cli === 'mcode'
                  ? [
                    { value: '', label: '默认：按它自己的策略（smart）' },
                    { value: 'full', label: '全部放行（慎用）' },
                  ]
                  : [
            { value: '', label: '默认：只读，不改文件' },
            { value: 'full', label: '全部放行（可改可跑）' },
          ];
      const historySection = { padding: '8px 16px 2px', fontSize: '11px', color: FAINT };
      const historyRow = {
        display: 'flex', gap: '8px', alignItems: 'baseline', padding: '5px 16px',
        cursor: 'pointer', fontSize: '12px', borderRadius: '6px',
      };
      const diskSessions = disk === 'loading' ? null : (disk?.sessions ?? []);

      // Bottom status line, mirroring the host UI: turns/steps, speed, tokens
      // with the cache share, and the cost of the last run.
      // ★ 2026-12-31 修：三个对不上的地方 ——
      //   ① 「步」以前用 tools.length，而 tools 只留最近 24 条 ⇒ 永远显示 ≤24；
      //      现在记独立的 steps 计数（旧数据退回 tools.length）。
      //   ② 「$」以前直接取 lastRun.cost，而 claude 的 total_cost_usd 是整场会话累计
      //      ⇒ 单轮气泡和底部显示的是会话总成本。服务端现在发每轮增量（cost），
      //      旧数据（costCumulative）标注为「累计」。
      //   ③ 模型以前只显示 CLI 配置里的默认模型（models.current），选了别的模型后
      //      就对不上；本轮结果里带了 CLI 自报的实际模型（lastRun.model），优先显示它。
      const lastRun = [...messages].reverse().find((message) => message.role === 'assistant' && message.usage);
      const lastTurnModel = [...messages].reverse().find((message) => message.role === 'assistant' && message.model)?.model || '';
      const statusBits = [];
      if (lastRun) {
        const usage = lastRun.usage;
        const assistantTurns = messages.filter((message) => message.role === 'assistant').length;
        const steps = Number.isFinite(Number(lastRun.steps)) && Number(lastRun.steps) > 0
          ? Number(lastRun.steps)
          : (lastRun.tools ? lastRun.tools.length : 0);
        statusBits.push(`${lastRun.turns ?? assistantTurns} 轮 · ${steps} 步`);
        const durationMs = usage.durationMs ?? (lastRun.startedAt && lastRun.endedAt ? lastRun.endedAt - lastRun.startedAt : null);
        if (durationMs && usage.output) statusBits.push(`${Math.round(usage.output / (durationMs / 1000))} tok/s`);
        const total = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) + (usage.output ?? 0);
        if (total) {
          const cachePct = total ? Math.round(((usage.cacheRead ?? 0) / total) * 100) : 0;
          statusBits.push(`${(total / 1000).toFixed(total > 9999 ? 0 : 1)}k tok · 缓存 ${cachePct}%`);
        }
        if (lastRun.cost) statusBits.push(isIncrementalCost(lastRun) ? `$${Number(lastRun.cost).toFixed(4)}` : `$${Number(lastRun.cost).toFixed(4)} 累计`);
      }
      statusBits.push(lastTurnModel || model || defaultModel || models.current || 'CLI 默认');
      // A parked approval means the CLI is literally waiting for a click: say it
      // where the user is already looking (the composer), not only in the bubble.
      const pendingApproval = messages.reduce(
        (count, message) => count + (message.approvals || []).filter((item) => !item.decided).length,
        0,
      );
      if (pendingApproval) statusBits.push(`⚠ ${pendingApproval} 个审批待点`);

      // What the 「＋」 button offers: two things to add, then the internal commands
      // that act on this conversation itself (the host's menu lists the same kind).
      // Nothing here touches a CLI's own configuration.
      const plusItems = [
        { id: 'image', section: '添加', icon: 'image', label: '图片或视频', hint: '从电脑选文件；视频自动抽 3 帧', disabled: viewBusy, run: pickFiles },
        { id: 'arts', section: '添加', icon: 'box', label: '产物清单', hint: '这次对话交回来的文件', run: () => setShowArts(true) },
        { id: 'compact', section: '指令', icon: 'compact', label: '压缩上下文', hint: '把这段对话压成一份摘要，留在本会话接着干', disabled: viewBusy || !messages.some((message) => message.text), run: () => { void compactThread(); } },
        { id: 'new', section: '指令', icon: 'new', label: '新建对话', hint: '开一条新的，当前这条留在历史里', run: () => { store.startThread(); setShowHistory(false); } },
        { id: 'stop', section: '指令', icon: 'stop', label: '停止这一轮', hint: '它正在跑的那一轮', disabled: !viewBusy, run: stop },
        { id: 'history', section: '指令', icon: 'history', label: '历史会话', hint: '本面板记录的对话', run: openHistory },
        { id: 'export', section: '指令', icon: 'export', label: '导出为 Markdown', hint: '把当前对话存成 .md 文件', disabled: messages.length === 0, run: exportThread },
        { id: 'cost', section: '指令', icon: 'cost', label: '本会话成本', hint: '这条对话一共花了多少', disabled: messages.length === 0, run: () => pushNote('/cost', runCommand('/cost')) },
        { id: 'help', section: '指令', icon: 'help', label: '全部指令', hint: '在输入框里打 / 也能用', run: () => pushNote('/help', runCommand('/help')) },
      ];

      const statusLine = h('div', { className: 'ap-statusline' },
        statusBits.map((bit, index) => h('span', { key: index, className: 'ap-status-bit' }, bit)));

      return h(React.Fragment, null,
      h('style', { key: 'ap-style' }, PANEL_CSS),
      h('div', { className: 'ap-panel', 'data-cli': cli, style: { ...themeVars, '--ap-content': `${contentWidth}px` } },
      h('div', { className: 'ap-head' },
        h('img', {
          className: 'ap-icon',
          src: `/dsh-ai-panel/icon?cli=${cli}`,
          alt: '',
          title: label(cli),
          draggable: false,
        }),
        h('span', { className: 'ap-title' }, label(cli)),
        viewBusy ? h('span', { className: 'ap-work-spin', title: '这一轮正在跑', 'aria-label': '运行中' }) : null,
        h('span', { className: 'ap-status' }, viewBusy ? `运行中${elapsedSec ? ` · ${elapsedText}` : ''}`
          : (otherRunning.length ? `${otherRunning.length} 条其它会话运行中` : (sessionId ? '会话已建立' : '新会话'))),
        h('span', { className: 'ap-brand', title: 'Linux PI TOWER · 席位调度台' }, 'Linux PI TOWER'),
        h('span', { className: 'ap-ver', title: '面板版本（来自 package.json）' }, panelVer.version ? `v${panelVer.version}` : ''),
        h('div', { className: 'ap-actions' },
          FEISHU_UI_SEATS.has(cli) ? h('button', {
            className: `ap-chip${showFeishu ? ' is-on' : ''}`,
            'aria-pressed': showFeishu,
            onClick: () => setShowFeishu((value) => !value),
            title: '飞书接入：通过飞书远程和这个席位对话，与电脑端共用同一会话',
          }, '飞书') : null,
          h('button', {
            className: `ap-chip${showHome ? ' is-on' : ''}`,
            'aria-pressed': showHome,
            onClick: () => setShowHome((value) => !value),
            title: '总览：各家各擅长什么、现在能不能用',
          }, '总览'),
          h('button', {
            className: `ap-chip${showHistory ? ' is-on' : ''}`,
            'aria-pressed': showHistory,
            onClick: openHistory,
          }, showHistory ? '收起' : `历史 ${threads.length}`),
          h('button', {
            className: `ap-chip${showArts ? ' is-on' : ''}`,
            'aria-pressed': showArts,
            onClick: () => setShowArts((value) => !value),
            title: '产物：这次对话交回来的文件 + 工作目录里最近改过的文件',
          }, showArts ? '收起' : '产物'),
          messages.length > 0
            ? h('button', { className: 'ap-chip', onClick: exportThread }, '导出')
            : null,
          h('button', {
            className: `ap-chip${showHealth ? ' is-on' : ''}`,
            'aria-pressed': showHealth,
            onClick: toggleHealth,
            title: '体检：各席位 CLI 是否可用、谁在干活、上次失败原因',
          }, h('span', { className: `ap-chip-dot${healthBadge}` }), '体检'),
          h('button', {
            className: `ap-chip${showTerm ? ' is-on' : ''}`,
            'aria-pressed': showTerm,
            onClick: () => setShowTerm((value) => !value),
            title: '原生终端：直接跑它自己的交互界面（功能与命令行完全一致）',
          }, showTerm ? '返回对话' : '终端'),
          h('button', {
            className: `ap-chip${showRail ? ' is-on' : ''}`,
            'aria-pressed': showRail,
            onClick: toggleRail,
            title: '会话详情：会话列表、会话 id、本轮成本、改动文件',
          }, showRail ? '收起详情' : '会话详情'),
          h('button', {
            className: `ap-chip${paletteOpen ? ' is-on' : ''}`,
            'aria-pressed': paletteOpen,
            onClick: () => setPaletteOpen(true),
            title: '全局搜索与命令面板（Ctrl/⌘+K）：跨席位搜会话和消息、快速切席位',
          }, '搜索'),
          h('button', {
            className: `ap-chip${notifyOpen ? ' is-on' : ''}`,
            'aria-pressed': notifyOpen,
            onClick: () => setNotifyOpen(true),
            title: '完成提醒：页面在后台时答完了发桌面通知 / 响提示音，需要审批也会提醒',
          }, '提醒'),
          h('button', {
            className: 'ap-chip',
            onClick: () => { store.startThread(); setShowHistory(false); },
          }, '新对话'))),

      showFeishu && FEISHU_UI_SEATS.has(cli) ? h(FeishuConfigDrawer, { cli, onClose: () => setShowFeishu(false) }) : null,
      paletteOpen ? h(CommandPalette, { cli, onClose: () => setPaletteOpen(false) }) : null,
      notifyOpen ? h(NotifySettingsPopover, { onClose: () => setNotifyOpen(false) }) : null,
      showHistory ? h('div', { className: 'ap-drawer' },
      h('div', { className: 'ap-history-search' },
        h('input', {
          type: 'search',
          value: historyQuery,
          onChange: (event) => setHistoryQuery(event.target.value),
          placeholder: '搜索历史会话（标题 / 内容）',
          'aria-label': '搜索历史会话',
        })),
      h('div', { style: historySection }, '本面板记录'),
      threads
        .filter((thread) => {
          const needle = historyQuery.trim().toLowerCase();
          if (!needle) return true;
          const hay = [threadTitle(thread), ...(thread.messages || []).map((message) => message.text || '')].join('\n').toLowerCase();
          return hay.includes(needle);
        })
        .map((thread) => h('div', {
        key: thread.key,
        onClick: () => { store.openThread(thread.key); setShowHistory(false); },
        style: {
          ...historyRow,
          background: thread.key === activeKey ? 'rgba(237,237,237,0.18)' : 'transparent',
        },
      },
      h('span', {
        style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      }, threadTitle(thread)),
      (thread.origin === 'feishu' || String(thread.key).startsWith('im:')) ? h('span', {
        title: '这条会话与飞书绑定：飞书发来的消息和回复会同步显示在这里',
        style: { flex: '0 0 auto', fontSize: '11px', padding: '1px 6px', borderRadius: 999, background: 'rgba(224,168,60,.16)', color: '#e0a83c', border: '1px solid rgba(224,168,60,.35)' },
      }, '飞书') : null,
      h('span', { style: { color: FAINT, fontSize: '11px', whiteSpace: 'nowrap' } },
        `${thread.messages.length} 条 · ${timeAgo(thread.updatedAt)}`),
      h('button', {
        type: 'button',
        title: '删除这个会话',
        'aria-label': `删除会话：${threadTitle(thread)}`,
        onClick: (event) => {
          event.stopPropagation();
          const title = threadTitle(thread);
          if (typeof window !== 'undefined' && typeof window.confirm === 'function'
            && !window.confirm(`删除会话「${title}」？删除后不能恢复。`)) return;
          store.removeThread(thread.key);
        },
        style: { color: FAINT, background: 'none', border: 0, cursor: 'pointer', fontSize: '13px', minWidth: '24px', height: '24px', padding: '0 4px', lineHeight: '14px', borderRadius: '4px' },
      }, '×'))),
      historyQuery.trim() && !threads.some((thread) => {
        const needle = historyQuery.trim().toLowerCase();
        const hay = [threadTitle(thread), ...(thread.messages || []).map((message) => message.text || '')].join('\n').toLowerCase();
        return hay.includes(needle);
      })
        ? h('div', { style: { ...historySection, paddingTop: 0 } }, '没有匹配的会话')
        : null,

      cli === 'claude' ? h('div', null,
        h('div', { style: historySection }, 'Claude CLI 磁盘历史'),
        disk === 'loading'
          ? h('div', { style: { ...historySection, paddingTop: 0 } }, '读取中…')
          : diskSessions.length === 0
            ? h('div', { style: { ...historySection, paddingTop: 0 } }, disk?.note || '这个目录下没有历史会话')
            : diskSessions
              .filter((entry) => !historyQuery.trim() || String(entry.title || '').toLowerCase().includes(historyQuery.trim().toLowerCase()))
              .map((entry) => h('div', {
              key: entry.id,
              onClick: () => openDiskSession(entry),
              style: historyRow,
            },
            h('span', {
              style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, entry.title),
            h('span', { style: { color: FAINT, fontSize: '11px', whiteSpace: 'nowrap' } },
              `${Math.round(entry.bytes / 1024)} KB · ${timeAgo(entry.updatedAt)}`))))
        : h('div', { style: { ...historySection, paddingTop: 0 } },
          cli === 'mcode'
            ? 'MiniMax Code 的会话由它自己管理（面板不读它的数据目录），这里只显示本面板记录的会话。'
            : 'Codex 不把可列出的历史放在磁盘上，这里只显示本面板记录的会话。'),

      historyError ? h('div', { style: { ...historySection, color: '#e5484d' } }, historyError) : null
      ) : null,

      h('div', { className: 'ap-main' },
      showHome ? h('div', { className: 'ap-home' },
        h('div', { className: 'ap-home-head' },
          h('div', { className: 'ap-home-headtext' },
            h('div', { className: 'ap-home-title' }, 'Linux PI TOWER · 席位调度台'),
            h('div', { className: 'ap-home-sub' },
              '选一个席位，把任务用一句话交给它。不确定就先问 Claude Code。')),
          h('button', { className: 'ap-chip ap-home-go', onClick: closeHome }, `直接进入 ${label(cli)}`)),
        homeHint ? h('div', { className: 'ap-home-hint' }, homeHint) : null,
        (health?.agents || []).length
          ? h('div', { className: 'ap-home-grid' },
            health.agents.map((agent) => {
              const ready = agent.exists && agent.state === 'ok';
              const stateText = agent.bot?.state === 'working' ? '在干活'
                : !agent.exists ? '没装'
                  : agent.state === 'ok' ? '可用' : '要配一下';
              return h('button', {
                key: agent.cli,
                className: `ap-home-card${agent.cli === cli ? ' is-self' : ''}${ready ? '' : ' is-off'}`,
                onClick: () => goAgent(agent.cli),
                title: ready ? '点一下进入它的对话' : '现在还不能用，点进去看缺什么',
              },
              h('div', { className: 'ap-home-card-top' },
                h('img', {
                  className: 'ap-home-icon',
                  src: `/dsh-ai-panel/icon?cli=${agent.cli}`,
                  alt: '',
                  draggable: false,
                }),
                h('span', { className: 'ap-home-name' }, agent.label || label(agent.cli)),
                h('span', { className: `ap-health-dot is-${agent.bot?.state === 'working' ? 'work' : ready ? 'ok' : 'bad'}` }),
                h('span', { className: 'ap-home-state' }, stateText)),
              h('div', { className: 'ap-home-good' }, BRIEF[agent.cli]?.good || ''),
              ready ? null : h('div', { className: 'ap-home-bad' },
                agent.hint || '点右上角「体检」看缺什么'));
            }))
          : h('div', { className: 'ap-home-sub' }, '正在读取各家的状态…'))
        : null,
      h('div', { className: 'ap-left', style: showHome ? { display: 'none' } : undefined },
      models.stale
        ? h('div', {
          className: 'ap-notice',
          style: { margin: '0 18px', padding: '7px 10px', borderRadius: 8, border: '1px solid rgba(229,72,77,.4)', background: 'rgba(229,72,77,.1)', color: '#f0a3a6', fontSize: 12 },
        }, `面板的服务端还是旧版，不认识 ${label(cli)}（模型、图标都被当成了别家）——重启 DSH，或在插件页把派塔台关一次再开。`)
        : null,

      showArts ? h('div', { className: 'ap-drawer' }, h(ArtifactDrawer, { cli, messages })) : null,

      h('div', { className: `ap-body-wrap${showTerm ? ' is-term' : ''}` },
      h('div', {
        className: `ap-grip${dragging ? ' is-drag' : ''}`,
        'data-side': 'left',
        title: '拖动调整对话宽度（会记住）',
        onPointerDown: (event) => startResize(event, 'left'),
      }),
      h('div', {
        className: `ap-grip${dragging ? ' is-drag' : ''}`,
        'data-side': 'right',
        title: '拖动调整对话宽度（会记住）',
        onPointerDown: (event) => startResize(event, 'right'),
      }),
      // 右侧「提问刻度」：一列横杠 = 你的每一次提问（悬停看那句开头，点一下跳过去）。
      userTurns.length > 1
        ? h('div', {
          className: 'ap-mmap',
          title: `这一段对话里你有 ${userTurns.length} 次提问 · 点横杠跳过去`,
        },
        userTurns.map((item, k) => h('button', {
          key: item.index,
          className: `ap-mtick${k === tickAt ? ' is-on' : ''}`,
          title: String(item.message.text || '（这一条没有文字）').slice(0, 60),
          'aria-label': `第 ${k + 1} 次提问`,
          onClick: () => jumpToUser(k),
        })))
        : null,
      showHealth
        ? h('div', { className: 'ap-health' },
          h('div', { className: 'ap-health-line' },
            '每个席位可让 AI 按内置技能手册自动安装 CLI / 对接模型枢纽：',
            h('button', {
              type: 'button',
              className: 'ap-chip',
              style: { marginLeft: 6, padding: '2px 9px', fontSize: 11 },
              title: '把本席位的内置对接手册 + 当前自检结果发给当前对话的 agent，由它来装 CLI / 写配置 / 验证',
              onClick: () => { void aiSetupSeat(cli); },
            }, `让 AI 帮我对接 ${label(cli)}`)),
          setupMsg ? h('div', { className: 'ap-health-line' }, setupMsg) : null,
          health?.error
            ? h('div', { className: 'ap-health-line is-bad' }, `状态读不到：${health.error}`)
            : (health?.agents || []).length
              ? (health.agents).map((agent) => h('div', {
                key: agent.cli,
                className: `ap-health-row${agent.cli === cli ? ' is-self' : ''}`,
              },
              h('span', { className: `ap-health-dot is-${agent.bot?.state === 'working' ? 'work' : agent.bot?.state === 'error' ? 'bad' : agent.state === 'ok' ? 'ok' : agent.state === 'missing' ? 'bad' : 'warn'}` }),
              h('span', { className: 'ap-health-name' }, agent.label),
              h('span', { className: 'ap-health-ver' }, agent.version || (agent.exists ? '已安装' : '未安装')),
              updateFor(updates, agent.cli)
                ? h(UpgradeMark, { info: updateFor(updates, agent.cli), size: 13 })
                : null,
              h('span', { className: 'ap-health-bot' }, (() => {
                const bot = agent.bot || {};
                if (bot.state === 'working') return '在干活';
                if (!agent.exists) return '离线';
                const when = bot.lastAt ? `${Math.max(1, Math.round((Date.now() - bot.lastAt) / 60000))} 分钟前` : '还没聊过';
                return `${when} · 今日 ${bot.turnsToday || 0} 轮${bot.lastMs ? ` · 上轮 ${(bot.lastMs / 1000).toFixed(1)}s` : ''}`;
              })()),
              // 它自己的记忆从哪来 —— 面板不新建记忆，只把已有的说清楚
              agent.memory?.length
                ? h('span', { className: 'ap-health-mem', title: '这个 agent 自带的记忆' }, `记忆：${agent.memory.join(' · ')}`)
                : null,
              agent.hint
                ? h('span', { className: 'ap-health-hint' }, agent.hint)
                : agent.bot?.lastError
                  ? h('span', { className: 'ap-health-hint is-bad' }, `上次失败：${agent.bot.lastError}`)
                  : null,
              h('button', {
                type: 'button',
                className: 'ap-link',
                style: { width: 'auto', height: 'auto', padding: '1px 7px', fontSize: 11, border: '1px solid var(--dsw-border,rgba(237,237,237,.12))', borderRadius: 6, whiteSpace: 'nowrap' },
                title: `让当前席位 ${label(cli)} 按内置技能手册帮「${agent.label}」装 CLI 并对接`,
                onClick: () => { void aiSetupSeat(agent.cli); },
              }, 'AI 帮装')))
              : h('div', { className: 'ap-health-line' }, '正在读取状态…'),
          // L2：让 bot 自己干活 —— 定时跑一轮，结果进收件箱
          h('div', { className: 'ap-bots' },
            h('div', { className: 'ap-bots-head' },
              h('span', null, '自动任务'),
              h('button', {
                type: 'button',
                className: 'ap-chip',
                onClick: () => postBots({
                  cli,
                  prompt: '自检：用三句话报告你所在项目当前的状态、刚做完什么、下一步该做什么。',
                  everyMinutes: 60,
                }).then(loadBots),
                title: '让这个 agent 每小时自己汇报一次',
              }, '＋ 每小时自报')),
            (bots.jobs || []).length === 0
              ? h('div', { className: 'ap-health-line' }, '还没有自动任务。')
              : (bots.jobs || []).map((job) => h('div', { key: job.id, className: 'ap-bot-row' },
                h('span', { className: 'ap-health-name' }, label(job.cli)),
                h('span', { className: 'ap-health-bot' }, `每 ${job.everyMinutes} 分钟 · ${job.lastRunAt ? `${Math.max(1, Math.round((Date.now() - job.lastRunAt) / 60000))} 分钟前跑过` : '还没跑过'}`),
                h('span', { className: 'ap-bot-actions' },
                  h('button', { type: 'button', className: 'ap-link', onClick: () => postBots({ action: 'run', id: job.id }).then(loadBots) }, '立即跑'),
                  h('button', {
                    type: 'button',
                    className: 'ap-link',
                    title: '切换间隔：30 → 60 → 120 → 240 分钟',
                    onClick: () => {
                      const next = ({ 30: 60, 60: 120, 120: 240, 240: 30 })[job.everyMinutes] || 60;
                      postBots({
                        cli: job.cli, prompt: job.prompt, everyMinutes: next, watchPath: job.watchPath || '',
                      }).then(loadBots);
                    },
                  }, job.watchPath ? '监听' : `${job.everyMinutes}m`),
                  h('button', { type: 'button', className: 'ap-link', onClick: () => postBots({ action: 'remove', id: job.id }).then(loadBots) }, '删掉')))),
            h('button', {
              type: 'button',
              className: 'ap-chip',
              title: `监听 ${label(cli)} 的工作目录，一有改动就让它自己看一遍`,
              onClick: () => postBots({
                cli,
                prompt: '工作目录刚刚有改动：用三句话说明改了什么、有没有风险、下一步建议。',
                everyMinutes: 15,
                watchPath: health?.agents?.find((agent) => agent.cli === cli)?.cwd || '',
              }).then(loadBots),
            }, '＋ 监听目录变化'),
            (bots.inbox || []).length
              ? h('div', { className: 'ap-bot-inbox' },
                h('div', { className: 'ap-bots-head' }, h('span', null, '主动汇报（最新）')),
                h('div', { className: 'ap-health-line' }, (() => {
                  const item = bots.inbox[0];
                  const when = `${Math.max(1, Math.round((Date.now() - item.at) / 60000))} 分钟前`;
                  const body = String(item.text || '').slice(0, 300);
                  return `${label(item.cli)} · ${when}${item.error ? ` · 失败：${item.error}` : ''} —— ${body}`;
                })()))
              : null))
        : null,
      showTerm ? h(PtyTerminal, { key: `term-${cli}`, cli, session: sessionId || '', model: model || '', thinking: thinking || '' }) : null,
      h('div', { className: 'ap-body', ref: scrollRef, onScroll: onBodyScroll, style: showTerm ? { display: 'none' } : undefined },
      messages.length === 0
        ? h('div', { className: 'ap-empty' },
          h('div', { className: 'ap-empty-title' }, `${label(cli)} 已就绪`),
          h('div', { className: 'ap-empty-good' }, BRIEF[cli]?.good || '把任务用一句话交给它就行'),
          h('div', { className: 'ap-ex-list' },
            (BRIEF[cli]?.examples || []).map((text, index) => h('button', {
              key: index,
              className: 'ap-ex',
              title: '点一下填进输入框，改完再发',
              onClick: () => { store.set({ input: text }); inputRef.current?.focus(); },
            }, text))),
          h('div', { className: 'ap-empty-tip' },
            isMobileUi()
              ? '点输入框派任务，点右边「↑」发送 · 输入 /help 看面板命令'
              : 'Enter 发送 · Shift+Enter 换行 · 输入 /help 看面板命令'))
        : messages.map((message, index) => {
          // mcode 的交付物标记（<deliver-assets><media src="…"/></deliver-assets>）：抽成卡片、从正文剥掉。
          const displaySource = message.role === 'assistant'
            ? stripDeliveredTags(message.text, index === messages.length - 1 && !message.done)
            : message.text;
          // OpenUI 卡片（2026-12-16 试点）：回答定稿后若含 OpenUI Lang，就画成卡片，正文里不再重复源码。
          const openuiBlocks = message.role === 'assistant' && message.done ? collectOpenUILang(displaySource) : [];
          const viewText = openuiBlocks.length ? stripOpenUILang(displaySource) : displaySource;
          const deliveredPaths = message.role === 'assistant' ? collectDeliveredPaths(message.text) : [];
          // 本轮产物（服务端发来的 artifacts 事件）里，已经在正文里提到过的（会由 ArtifactList 画）不重复画。
          const mentionedPaths = new Set([...collectArtifactPaths(viewText), ...deliveredPaths]);
          const turnArtifacts = message.role === 'assistant' && Array.isArray(message.artifacts)
            ? message.artifacts.filter((item) => item && typeof item.path === 'string' && item.path && !isNoiseTurnArtifact(item.path) && !mentionedPaths.has(item.path))
            : [];
          return h('div', {
          key: index,
          className: `ap-turn${message.role === 'user' ? ' is-user' : ''}${openuiBlocks.length ? ' has-openui' : ''}`,
          'data-user': message.role === 'user' ? '1' : '0',
          'data-mid': message.id || undefined,
        },
        h('div', { className: 'ap-col' },
        (String(activeKey || '').startsWith('im:') || message.origin === 'feishu') ? h('div', {
          style: {
            fontSize: '11px', marginBottom: 2, lineHeight: 1.4,
            color: message.origin === 'feishu' ? '#e0a83c' : 'var(--dsw-text-muted,#8e8e93)',
          },
          title: message.origin === 'feishu' ? '这一条来自飞书（回复也发回了飞书，并在电脑端留档）' : '这一条是在电脑端直接发送或由电脑端回合产生的，不会发到飞书',
        }, message.origin === 'feishu' ? '飞书' : '电脑端') : null,
        h('div', {
          className: `ap-bubble ${message.role === 'user' ? 'is-user' : 'is-assistant'}`,
        },
        // Process first, answer last: tools / thinking / edits fold into one row so a
        // long run never buries the result the user actually asked for.
        message.role === 'user'
          ? null
          : h('div', null,
            (message.approvals || []).map((item) => h(ApprovalCard, {
              key: item.id, item, onDecide: decideApproval,
            })),
            h(ThinkBlock, {
              text: message.thinking || '',
              live: index === messages.length - 1 && !message.done && viewBusy,
            }),
            h(ActivityBlock, {
              message,
              live: index === messages.length - 1 && !message.done && viewBusy,
            })),
        message.error ? h(ErrBlock, { raw: message.error }) : null,
        message.deliveryError
          ? h('div', { className: 'ap-err' },
            h('div', { className: 'ap-err-title' }, '飞书回复没发出去'),
            h('div', { className: 'ap-err-fix' }, `这条回复在电脑端能看，但发回飞书失败：${message.deliveryError}`))
          : null,
        message.notices?.length
          ? h('div', { className: 'ap-notice' }, message.notices.join(' · '))
          : null,
        message.proactive
          ? h('div', { className: 'ap-proactive', title: '这一条是它按自动任务自己跑出来的，不是你问的' }, '主动汇报')
          : null,
        message.role === 'user'
          ? h('div', null,
            message.images?.length
              ? h('div', { className: 'ap-attachments', style: { marginBottom: 6 } },
                message.images.map((src, pictureIndex) => h('img', {
                  key: pictureIndex, src, className: 'ap-att-img', alt: '附件',
                })))
              : null,
            message.text)
          : viewText
            // The message still streaming is re-parsed every chunk anyway; finished
            // ones come from cache so they keep their DOM and stop reflowing.
            ? h('div', { className: 'ap-md' },
              index === messages.length - 1 && !message.done
                ? renderMarkdown(viewText)
                : renderMarkdownCached(viewText))
            : (openuiBlocks.length ? null : (message.done || viewBusy ? '' : h('span', { style: { opacity: 0.6 } }, '…')))),
        // Deliverables: whatever files the answer points at become cards.
        message.role === 'assistant' && (message.text || deliveredPaths.length)
          ? h(ArtifactList, { text: viewText, delivered: deliveredPaths })
          : null,
        // 本轮产物：这一轮在 agent 工作目录里新写/改过的文件 → 可直接点开的交付物卡片。
        turnArtifacts.length ? h(TurnArtifacts, { items: turnArtifacts }) : null,
        // OpenUI Lang → 官方渲染器画成可交互卡片（定稿后才画，流式期间仍显示原文）。
        openuiBlocks.map((lang, blockIndex) => h(OpenUIBlock, {
          key: `openui-${blockIndex}`,
          lang,
          // 卡片按钮回传的话带 `/openui ` 前缀填进输入框：回车后仍走卡片模式（命令被面板接住，不会发给 CLI 字面量）。
          onAsk: (text) => { store.set({ input: `/openui ${text}` }); try { inputRef.current && inputRef.current.focus(); } catch (e) { /* focus is best effort */ } },
        })),
        // Cost is metadata, not the answer: keep it outside the bubble.
        message.cost
          ? h('div', { className: 'ap-foot' }, isIncrementalCost(message)
            ? `本轮成本 ≈ $${Number(message.cost).toFixed(4)}`
            : `成本 ≈ $${Number(message.cost).toFixed(4)}（会话累计）`)
          : null,
        message.role === 'assistant' && message.done
          ? h('div', { className: 'ap-turn-actions' },
            h('button', {
              className: 'ap-link',
              onClick: () => retryTurn(index),
              title: '重试：删掉这一轮的回答，重发上一句',
              'aria-label': '重试',
            }, turnActionIcon('retry')),
            h('button', {
              className: 'ap-link',
              onClick: () => forkTurn(index),
              title: '分叉：从这里开一条新会话',
              'aria-label': '分叉',
            }, turnActionIcon('fork')),
            h('button', {
              className: 'ap-link',
              onClick: () => copyTurn(index),
              title: '复制这条回答',
              'aria-label': '复制',
            }, turnActionIcon('copy')))
          : null))})),

      showJump
        ? h('button', { className: 'ap-jump', onClick: jumpToBottom }, '↓ 有新的内容')
        : null),

            h('div', { className: 'ap-compose', style: showTerm ? { display: 'none' } : undefined },
      // Queued messages sit right above the input, numbered, each with ↑ (move
      // to the head) and × (drop) — the user asked to see what is waiting.
      queue.length
        ? h('div', { className: 'ap-queue' },
          queue.map((item, index) => h('div', { key: item.id || index, className: 'ap-queue-item' },
            h('span', { className: 'ap-queue-num' }, `${index + 1}`),
            h('span', { className: 'ap-queue-text', title: item.text }, item.text),
            h('button', {
              className: 'ap-queue-btn',
              title: '插进正在运行的那一轮（不支持中途插话时提到队首）',
              onClick: () => promoteQueued(item),
            }, '↑'),
            h('button', {
              className: 'ap-queue-btn',
              title: '取消这条排队',
              onClick: () => dropQueued(item.id),
            }, '×'))))
        : null,
      attachments.length
        ? h('div', { className: 'ap-attachments' },
          attachments.map((item) => h('div', { key: item.id, className: 'ap-att' },
            h('img', { src: item.dataUrl, alt: item.name, title: item.name }),
            h('button', {
              className: 'ap-att-x',
              title: '移除',
              onClick: () => setAttachments((list) => list.filter((entry) => entry.id !== item.id)),
            }, '×'))))
        : null,
      h(DraftBox, {
        store,
        inputRef,
        onKeyDown,
        onPaste,
        placeholder: pendingApproval
          ? `有 ${pendingApproval} 个审批等你点「允许 / 拒绝」`
          : viewBusy
            ? (isMobileUi() ? '正在运行… 点「↑」插话，■ 停止' : '正在运行…（Enter 把消息插进这一轮，■ 停止）')
            : (isMobileUi() ? `给 ${label(cli)} 派任务，点「↑」发送` : `给 ${label(cli)} 派任务，Enter 发送，Shift+Enter 换行`),
      }),
      h('input', {
        ref: fileRef,
        type: 'file',
        accept: 'image/*,video/*',
        multiple: true,
        style: { display: 'none' },
        onChange: onFiles,
      }),
      // Toolbar inside the card, the way the host's composer does it: quiet
      // controls on the left, the send action alone on the right.
      h('div', { className: 'ap-toolbar' },
        h('button', {
          ref: plusRef,
          className: `ap-tool${plusOpen ? ' is-on' : ''}`,
          onClick: togglePlus,
          'aria-haspopup': 'menu',
          'aria-expanded': plusOpen,
          title: '添加图片或视频，或挑一条常用指令',
        }, '＋'),
        plusOpen && plusAnchor
          ? h(PlusMenu, {
            items: plusItems,
            anchor: plusAnchor,
            anchorEl: plusRef.current,
            onClose: () => setPlusOpen(false),
          })
          : null,
        models.stale
          ? h('select', {
            className: 'ap-model',
            disabled: true,
            title: '面板的服务端还是旧版，不认识这一家（把它的模型请求当成了别家）——重启 DSH，或在插件页把派塔台关一次再开',
          }, h('option', { value: '' }, '重启 DSH 后才有这一家的模型'))
          : h('button', {
            ref: pickerRef,
            type: 'button',
            className: `ap-model ap-mpick${pickerOpen ? ' is-on' : ''}`,
            onClick: togglePicker,
            'aria-haspopup': 'dialog',
            'aria-expanded': pickerOpen,
            title: '模型与思考深度（点开一起选；底部可设为默认）',
          }, h('span', { className: 'ap-mpick-txt' }, model || (defaultModel ? `默认（${defaultModel}）` : (models.current ? `默认（${models.current}）` : '默认'))),
          h('span', { className: 'ap-mpick-think' }, thinking ? `思考 ${thinking}` : (defaultThinking ? `思考 ${defaultThinking}` : '思考跟随')),
          h('span', { className: 'ap-mpick-caret' }, '▾')),
        pickerOpen && pickerAnchor
          ? h(ModelPicker, {
            models,
            model,
            thinking,
            thinkingOptions,
            defaultModel: defaultModel || '',
            defaultThinking: defaultThinking || '',
            note: modelNote,
            anchor: pickerAnchor,
            anchorEl: pickerRef.current,
            onPickModel: (name) => store.set({ model: name }),
            onPickThinking: (value) => store.set({ thinking: value }),
            onPickCustom: (value) => store.set({ model: value }),
            onSetDefault: (pickedModel, pickedThinking) => {
              // 设为默认：写席位默认，并清掉本轮临时覆盖，让默认立刻成为生效值
              store.set({ defaultModel: pickedModel, defaultThinking: pickedThinking, model: '', thinking: '' });
              setModelNote(`已设为默认：${pickedModel}${pickedThinking ? ` · 思考 ${pickedThinking}` : ''}（下一轮起生效）`);
            },
            onClose: () => setPickerOpen(false),
          })
          : null,
        h('select', {
          className: 'ap-perm',
          value: permission,
          onChange: (event) => store.set({ permission: event.target.value }),
          title: '它能不能不问你直接动文件',
        },
        permissionOptions.map((option) => h('option', { key: option.value, value: option.value }, option.label))),
        h('span', { className: 'ap-note' },
          modelNote || (viewBusy ? '运行中…' : (sessionId ? '可继续追问' : '新会话'))),
        // Clicking must send the draft, so the handler takes no event argument:
        // send(override) would read `override.text` from the click event and send nothing.
        h(SendButton, {
          store,
          busy: viewBusy,
          hasAttachments: attachments.length > 0,
          onSend: () => { void send(); },
          onStop: () => stop(),
        }))),

      statusLine),

      showRail && !showHome ? h('aside', { className: 'ap-rail' },
      h('button', { type: 'button', className: 'ap-rail-close', onClick: toggleRail, title: '收起会话详情' }, '收起详情'),
      h('div', { className: 'ap-rail-lead' }, '这一栏是当前对话的只读信息：会话列表、模型与权限、会话 id、本轮成本、改过哪些文件。'),
      h('div', { className: 'ap-rail-title' }, '会话'),
      h('div', { className: 'ap-threads' },
        threads.map((thread) => h('button', {
          key: thread.key,
          className: `ap-thread${thread.key === activeKey ? ' is-on' : ''}${runMap[thread.key] ? ' is-running' : ''}`,
          title: runMap[thread.key] ? `${thread.title || '未命名'}（运行中）` : (thread.title || '未命名'),
          onClick: () => store.openThread(thread.key),
        },
        h('span', { className: 'ap-thread-bar' }),
        h('span', { className: 'ap-thread-title' }, thread.title || '未命名'),
        runMap[thread.key] ? h('span', { className: 'ap-thread-run', title: '这条会话正在跑', 'aria-label': '运行中' }) : null))),
      h('div', { className: 'ap-rail-row' }, h('span', { className: 'ap-rail-key' }, '模型'),
        h('span', { className: 'ap-rail-val', title: lastTurnModel || model || defaultModel || models.current || '' },
          (lastTurnModel || model || defaultModel || models.current || 'CLI 默认')
          + (modelHint(lastTurnModel || model || defaultModel || models.current) ? ` · ${modelHint(lastTurnModel || model || defaultModel || models.current)}` : ''))),
      h('div', { className: 'ap-rail-row' }, h('span', { className: 'ap-rail-key' }, '权限'),
        h('span', { className: 'ap-rail-val' },
          (permissionOptions.find((option) => option.value === (permission || '')) || permissionOptions[0]).label)),
      h('div', { className: 'ap-rail-row' }, h('span', { className: 'ap-rail-key' }, '会话 id'),
        h('span', { className: 'ap-rail-val', title: sessionId || '' }, sessionId || '未建立')),
      h('div', { className: 'ap-rail-row' }, h('span', { className: 'ap-rail-key' }, '会话成本'),
        h('span', { className: 'ap-rail-val' }, `$${totalCost(messages).toFixed(4)}`)),
      h('div', { className: 'ap-rail-title', style: { marginTop: 4 } },
        `改动文件 ${messages.reduce((sum, message) => sum + (message.diffs?.length ?? 0), 0)}`),
      (() => {
        const files = [...new Set(messages.flatMap((message) => (message.diffs || []).map((diff) => diff.path)).filter(Boolean))];
        return files.length
          ? files.slice(-14).map((file) => h('div', { key: file, className: 'ap-rail-file', title: file }, file))
          : h('div', { className: 'ap-rail-file', style: { color: FAINT } }, '这一轮还没有改文件');
      })(),
      h('div', { className: 'ap-rail-title', style: { marginTop: 4 } }, '提示'),
      h('div', { className: 'ap-rail-file', style: { whiteSpace: 'normal', lineHeight: 1.7, color: FAINT } },
        isMobileUi()
          ? '点「↑」发送 · 工具调用折在气泡顶部'
          : 'Enter 发送 · Shift+Enter 换行 · 工具调用折在气泡顶部')) : null)));
    }

    /**
     * Shared "who is working" poller for the sidebar icons. The panel's own store
     * only knows about turns started from this browser tab, and it stops being
     * rendered the moment another panel takes the main slot — which is exactly
     * when the user wants to know that an agent is still busy. So the truth comes
     * from the host (`/health`), polled once for all six icons.
     */
    const BUSY_HUB = (() => {
      const listeners = new Set()
      let snapshot = {}
      let timer = null
      let inFlight = false
      const tick = async () => {
        if (inFlight) return
        if (typeof document !== 'undefined' && document.hidden) return
        inFlight = true
        try {
          const response = await fetchTimeout('/dsh-ai-panel/health', {}, 8000)
          const data = await response.json()
          const next = {}
          for (const agent of data.agents ?? []) next[agent.cli] = agent.bot?.state === 'working'
          const changed = JSON.stringify(next) !== JSON.stringify(snapshot)
          snapshot = next
          if (changed) for (const notify of listeners) notify()
        } catch {
          /* host asleep: keep the last snapshot */
        } finally {
          inFlight = false
        }
      }
      return {
        get: () => snapshot,
        // 一轮刚结束时立刻刷一次（不等 2 秒轮询），谁在飞/侧栏转圈马上撤。
        refresh: () => { if (listeners.size) void tick() },
        subscribe: (notify) => {
          listeners.add(notify)
          if (!timer) {
            void tick()
            // 2026-12-25：5000 → 2000ms（统帅：18 号回完飞书「谁在飞」还挂着在工作）。
            // 服务端 BUSY_CLI 是即时清的，浮标慢是因为这里轮询间隔太长。
            timer = setInterval(tick, 2000)
          }
          return () => {
            listeners.delete(notify)
            if (!listeners.size) {
              clearInterval(timer)
              timer = null
            }
          }
        },
      }
    })()

    /**
     * 各席位升级提示（只读）：/dsh-ai-panel/updates 的结果全页面共用一份。
     * 只展示「有新版」这一个信号，不自动升级、不执行任何命令；用户自己决定何时升。
     */
    const UPDATE_HUB = (() => {
      const EMPTY = { loading: true, ok: false, agents: {}, updatable: [], checkedAt: null, error: '' }
      const listeners = new Set()
      let snapshot = EMPTY
      let timer = null
      let inFlight = false
      const tick = async () => {
        if (inFlight) return
        if (typeof document !== 'undefined' && document.hidden) return
        inFlight = true
        try {
          const response = await fetchTimeout('/dsh-ai-panel/updates', {}, 8000)
          const data = await response.json()
          const next = {
            loading: false,
            ok: Boolean(data.ok),
            agents: data.agents || {},
            updatable: data.updatable || [],
            checkedAt: data.checkedAt || null,
            error: data.error || '',
          }
          if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
            snapshot = next
            for (const notify of listeners) notify()
          }
        } catch (error) {
          const next = { ...snapshot, loading: false, error: String((error && error.message) || error) }
          if (next.error !== snapshot.error || snapshot.loading) {
            snapshot = next
            for (const notify of listeners) notify()
          }
        } finally {
          inFlight = false
        }
      }
      return {
        get: () => snapshot,
        tick,
        subscribe: (notify) => {
          listeners.add(notify)
          if (!timer) {
            void tick()
            // 2026-12-28 统帅令：坐席新版本检查 1 小时一次即可，不必太密集。
            timer = setInterval(tick, 60 * 60 * 1000)
          }
          return () => {
            listeners.delete(notify)
            if (!listeners.size) {
              clearInterval(timer)
              timer = null
            }
          }
        },
      }
    })()

    function updateFor(updates, cli) {
      const info = updates && updates.agents && updates.agents[cli]
      return info && info.available === true ? info : null
    }

    function updateTitle(info) {
      const installed = info.installedRaw || info.installed || '未知版本'
      let latest = info.latest || info.latestVersion || '上游有新提交'
      return `${info.label || '这个坐席'} 有新版本可升级：已装 ${installed}，最新 ${latest}`
    }

    /** 小小的向上箭头：绿色圆底，深浅主题都看得见；只有升级提示用它。 */
    function UpgradeMark({ info, size = 14 }) {
      return h('span', {
        className: 'ap-upgrade-mark',
        title: updateTitle(info),
        'aria-hidden': 'true',
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          flex: '0 0 auto', width: size + 2, height: size + 2, borderRadius: '50%',
          color: '#4cc38a', background: 'rgba(76,195,138,.18)',
          boxShadow: 'inset 0 0 0 1px rgba(76,195,138,.5)',
          lineHeight: 0, pointerEvents: 'none',
        },
      }, h('svg', {
        viewBox: '0 0 16 16', width: size - 3, height: size - 3, 'aria-hidden': 'true',
        style: { display: 'block' },
      }, h('path', { d: 'M8 2.2 L13.2 7.4 H10.1 V12.2 H5.9 V7.4 H2.8 Z', fill: 'currentColor' })))
    }

    /**
     * 左侧栏每个坐席行尾的升级标志（sidebar.panellist.trailing，同 id）。
     * 宿主规定槽内是非交互内容：这里只画图标和隐藏说明文字，点它等于点整行（切到该坐席）。
     */
    function UpgradeTrailing({ cli, wide }) {
      const updates = React.useSyncExternalStore(UPDATE_HUB.subscribe, UPDATE_HUB.get, UPDATE_HUB.get)
      const info = updateFor(updates, cli)
      if (!info) return null
      return h('span', {
        className: 'ap-upgrade-trailing',
        // 宿主展开行最右侧是 28px 的「取消固定」图钉（绝对定位 right:0）。
        // 留出 28px 右外边距，把升级箭头挪到图钉左边并留约 7px 间隙；
        // 折叠窄栏（wide=false）仍由宿主贴在图标右上角，不挪。
        style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginLeft: wide ? 6 : 0, marginRight: wide ? 28 : 0 },
      },
      h(UpgradeMark, { info, size: wide ? 15 : 12 }),
      h('span', {
        style: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' },
      }, '有新版可升级'))
    }

    /**
     * 找「整行」的盒子：图标格被宿主裁没或换掉时，用离它最近的、有真实尺寸的祖先来锚定浮标。
     */
    function rowBoxOf(node) {
      let el = node
      for (let i = 0; i < 6 && el; i += 1) {
        const rect = el.getBoundingClientRect()
        if (rect.height >= 16 && rect.width >= 20) return { el, rect }
        el = el.parentElement
      }
      return null
    }

    /**
     * The sidebar row shows our icon and the host's own label, so activity has
     * to ride on the icon: a turning ring on the icon while that CLI is
     * mid-turn.
     *
     * ★ 宿主在「这一行被选中」时很可能换渲染路径/裁剪宽度 ⇒ 图标格可能整体不可见。
     *   所以这里每 500ms 实测一次图标格，**一旦看不见就把转环改画到 body 上**
     *   （`.ap-side-float`，fixed 定位、锚定整行右侧），顺带把实测结果报给
     *   `/term-geom`（stage=side-probe），下次出问题不必再靠猜。
     */
    /**
     * 塔台的「谁在飞」浮标：左下角一条胶囊，列出此刻还在跑的 agent 与已跑时长。
     * ★ 为什么另起一个：侧栏那一行是**宿主的**，我们只借了个图标格，而宿主在
     *   「该行被选中」时的渲染方式我们控制不了（v61/v62 两次都被它吃掉）。
     *   这个浮标画在 document.body 上，与宿主布局无关，点进任何面板都看得见。
     */
    const BUSY_HUD = (() => {
      let box = null
      let started = new Map()
      let timer = null
      let unsubscribe = null
      let watcher = null
      let lastSig = ''
      const report = (payload) => {
        fetch('/dsh-ai-panel/term-geom', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ stage: 'hud', ...payload }),
        }).catch(() => {})
      }
      const ensure = () => {
        if (box && box.isConnected) return box
        if (!document.body) return null
        box = document.createElement('div')
        box.className = 'ap-hud'
        document.body.appendChild(box)
        return box
      }
      /**
       * 宿主在某些视图下会重排/清空 body 的直接子节点（我们的浮标也会被顺手摘掉）。
       * 与其每次解释「怎么又没了」，不如自己看着：一旦发现自己不在文档里，就挂回去。
       */
      const watch = () => {
        if (watcher || !document.body || typeof MutationObserver !== 'function') return
        watcher = new MutationObserver(() => {
          if (box && !box.isConnected) {
            box = null
            report({ reason: 'reattach' })
            paint()
          }
        })
        watcher.observe(document.body, { childList: true })
      }
      const clock = (ms) => {
        const total = Math.max(0, Math.round(ms / 1000))
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
      }
      const paint = () => {
        const snapshot = BUSY_HUB.get()
        const now = Date.now()
        for (const cli of Object.keys(snapshot)) {
          if (snapshot[cli]) { if (!started.has(cli)) started.set(cli, now) } else started.delete(cli)
        }
        const busy = Object.keys(snapshot).filter((cli) => snapshot[cli])
        const el = ensure()
        if (!el) return
        watch()
        const sig = JSON.stringify([busy, busy.length ? 1 : 0])
        if (sig !== lastSig) {
          lastSig = sig
          report({ shown: busy.length > 0, chips: busy })
        }
        if (!busy.length) {
          el.replaceChildren()
          el.style.display = 'none'
          if (timer) { clearInterval(timer); timer = null }
          return
        }
        el.style.display = 'flex'
        const chips = busy.map((cli) => {
          const chip = document.createElement('div')
          chip.className = 'ap-hud-chip'
          const dot = document.createElement('span')
          dot.className = 'ap-hud-dot'
          const name = document.createElement('b')
          name.textContent = label(cli)
          const time = document.createElement('span')
          time.className = 'ap-hud-time'
          time.textContent = `正在工作 ${clock(now - (started.get(cli) || now))}`
          chip.append(dot, name, time)
          return chip
        })
        el.replaceChildren(...chips)
        if (!timer) timer = setInterval(paint, 1000)
      }
      return {
        start() {
          ensureGlobalCss()
          if (unsubscribe) return
          unsubscribe = BUSY_HUB.subscribe(paint)
          paint()
        },
        stop() {
          if (unsubscribe) { unsubscribe(); unsubscribe = null }
          if (watcher) { watcher.disconnect(); watcher = null }
          if (timer) { clearInterval(timer); timer = null }
          if (box) { box.remove(); box = null }
          started = new Map()
          lastSig = ''
        },
      }
    })()

    function SidebarIcon({ cli, ...rest }) {
      const store = STORES[cli]
      const state = useStoreFields(store, BUSY_FIELDS)
      // Host truth as well: a turn keeps running while the user is looking at
      // another panel (or another browser tab), and that is when it matters.
      const live = React.useSyncExternalStore(BUSY_HUB.subscribe, BUSY_HUB.get, BUSY_HUB.get)
      const busy = Boolean(state.busy) || Boolean(live[cli])
      const hostRef = React.useRef(null)
      const floatRef = React.useRef(null)
      // 诊断用：图标何时被挂载/卸载（宿主在选中该行时是否换了渲染路径）
      React.useEffect(() => {
        const post = (stage) => fetch('/dsh-ai-panel/term-geom', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ stage, cli }),
        }).catch(() => {})
        post('icon-mount')
        return () => post('icon-unmount')
      }, [cli])
      React.useEffect(() => {
        const dropFloat = () => {
          if (floatRef.current) {
            floatRef.current.remove()
            floatRef.current = null
          }
        }
        if (!busy) {
          dropFloat()
          return undefined
        }
        let lastSig = ''
        let stopped = false
        let lastGood = null
        const report = (payload) => {
          fetch('/dsh-ai-panel/term-geom', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ stage: 'side-probe', cli, ...payload }),
          }).catch(() => {})
        }
        const sample = () => {
          if (stopped) return
          const node = hostRef.current
          let info = { connected: false, why: 'no-ref' }
          if (node && !node.isConnected) info = { connected: false, why: 'detached' }
          else if (node) {
            const rect = node.getBoundingClientRect()
            const style = window.getComputedStyle(node)
            const parent = node.parentElement
            const parentStyle = parent ? window.getComputedStyle(parent) : null
            info = {
              connected: true,
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              w: Math.round(rect.width),
              h: Math.round(rect.height),
              disp: style.display,
              vis: style.visibility,
              op: style.opacity,
              pOverflow: parentStyle ? parentStyle.overflow : '',
              pW: parent ? Math.round(parent.getBoundingClientRect().width) : 0,
              ringIn: Boolean(node.querySelector('.ap-side-ring')),
            }
          }
          const visible = Boolean(info.connected)
            && Number(info.w) >= 4 && Number(info.h) >= 4
            && info.disp !== 'none' && info.vis !== 'hidden' && Number(info.op || 1) > 0.05
          // 还有一种更阴的情况：图标格尺寸正常，但宿主把别的东西盖在它上面（高亮层/遮罩），
          // 于是我们的转环画了却看不见。用命中测试看它还在不在最上面几层。
          let occluded = false
          let onTop = ''
          if (visible && node && typeof document.elementsFromPoint === 'function') {
            const rect = node.getBoundingClientRect()
            const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) || []
            const mine = (el) => el === node || node.contains(el)
            if (stack.length && !stack.slice(0, 3).some(mine)) {
              occluded = true
              const cover = stack[0]
              onTop = `${cover.tagName}${cover.className && typeof cover.className === 'string' ? `.${cover.className.split(' ')[0]}` : ''}`
            }
          }
          // 图标格看不见（或被盖住）时：先用「它最后一次看得见时的位置」，那是唯一可靠的锚点
          // （宿主若把整行内容换掉，我们的节点会被摘掉，量任何东西都量不到）。
          let anchor = null
          if (visible && !occluded && node) {
            const rect = node.getBoundingClientRect()
            lastGood = { right: rect.right, top: rect.top, height: rect.height }
            anchor = null
          } else {
            const box = rowBoxOf(node)
            anchor = box ? { right: box.rect.right, top: box.rect.top, height: box.rect.height } : lastGood
          }
          if (anchor) {
            if (!floatRef.current || !floatRef.current.isConnected) {
              const float = document.createElement('span')
              float.className = 'ap-side-float'
              float.title = '正在工作'
              document.body.appendChild(float)
              floatRef.current = float
            }
            floatRef.current.style.left = `${Math.round(anchor.right - 13)}px`
            floatRef.current.style.top = `${Math.round(anchor.top + (anchor.height || 14) / 2 - 7)}px`
          } else {
            dropFloat()
          }
          const sig = JSON.stringify([info, visible, occluded, onTop, Boolean(anchor)])
          if (sig !== lastSig) {
            lastSig = sig
            report({ ...info, visible, occluded, onTop, floated: Boolean(anchor) })
          }
        }
        sample()
        const timer = setInterval(sample, 1000)
        return () => {
          stopped = true
          clearInterval(timer)
          dropFloat()
        }
      }, [cli, busy])
      return h('span', { className: `ap-side${busy ? ' is-busy' : ''}`, ref: hostRef, 'data-ap-cli': cli },
        h(Icon, { ...rest, cli }),
        // 转圈画在图标自己的格子里（用绝对定位叠在图标上），不再作为「图标旁边的兄弟节点」——
        // 宿主在选中该行时可能换渲染路径/裁剪宽度，兄弟节点会被吃掉，而叠在图标上的不会。
        busy ? h('span', { className: 'ap-side-ring', title: '正在工作', role: 'img', 'aria-label': '正在工作' }) : null);
    }

    const ClaudePanel = () => h(Boundary, null, h(Panel, { cli: 'claude' }));
    const CodexPanel = () => h(Boundary, null, h(Panel, { cli: 'codex' }));
    const PiPanel = () => h(Boundary, null, h(Panel, { cli: 'pi' }));
    const OpenCodePanel = () => h(Boundary, null, h(Panel, { cli: 'opencode' }));
    const KimiPanel = () => h(Boundary, null, h(Panel, { cli: 'kimi' }));
    const McodePanel = () => h(Boundary, null, h(Panel, { cli: 'mcode' }));
    const ClaudeIcon = (props) => h(SidebarIcon, { ...props, cli: 'claude' });
    const CodexIcon = (props) => h(SidebarIcon, { ...props, cli: 'codex' });
    const PiIcon = (props) => h(SidebarIcon, { ...props, cli: 'pi' });
    const OpenCodeIcon = (props) => h(SidebarIcon, { ...props, cli: 'opencode' });
    const KimiIcon = (props) => h(SidebarIcon, { ...props, cli: 'kimi' });
    const McodeIcon = (props) => h(SidebarIcon, { ...props, cli: 'mcode' });

    // ---------- 模型枢纽（apihub）设置页 ----------
    const HUB_CSS = `
/* 模型枢纽 · unslop 方向：夜间值班控制台。
   石墨中性灰（#141415 / #19191b / #232325），三档文本，一个琥珀强调色；
   不用渐变、发光、光斑、彩色阴影。全页唯一「丰富处」= 席位 → 网关拓扑（hb-map）。 */
.ap-hub{--hb-ink:var(--dsw-text-primary,#ededed);--hb-sec:var(--dsw-text-secondary,#a1a1a6);--hb-mut:var(--dsw-text-muted,#8e8e93);--hb-line:var(--dsw-border,rgba(237,237,237,.08));--hb-line-2:rgba(237,237,237,.14);--hb-accent:#e0a83c;--hb-good:#4cc38a;--hb-warn:#d9a441;--hb-bad:#f07075;position:relative;height:100%;max-height:100vh;min-height:0;box-sizing:border-box;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:0 28px 64px;color:var(--hb-ink);font-size:13px;line-height:1.55;background:var(--dsw-bg,#141415);scrollbar-width:thin;scrollbar-color:rgba(237,237,237,.18) transparent}
.ap-hub *{box-sizing:border-box}
.hb-wrap{max-width:1240px;margin:0 auto;padding-top:24px}
.ap-hub h1,.ap-hub h2,.ap-hub h3{margin:0;letter-spacing:0}
.ap-hub code{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px}
.ap-hub .muted{color:var(--hb-mut);font-size:12px}
.ap-hub .row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.ap-hub .grow{flex:1 1 auto}
/* 头部：不再是大渐变 hero，而是安静的控制台抬头 + 右侧拓扑 */
.hb-hero{position:relative;border-radius:14px;border:1px solid var(--hb-line);padding:24px 24px 24px;background:var(--hb-surface,#19191b)}
.hb-hero-grid{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(340px,.85fr);gap:32px;align-items:center}
.hb-brandline{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:16px}
.hb-brandmark{display:inline-flex;align-items:center;gap:6px;padding:0;border:0;background:none;color:var(--hb-sec);font-size:12px;font-weight:500;letter-spacing:0}
.hb-brandmark svg{color:var(--hb-accent)}
.hb-live{display:inline-flex;align-items:center;gap:6px;padding:2px 0;font-size:11.5px;font-weight:400;border:0;background:none;color:var(--hb-mut);font-variant-numeric:tabular-nums}
.hb-live i{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--hb-good)}
.hb-live.is-ok{color:var(--hb-mut)}
.hb-live.is-warn{color:var(--hb-warn)}
.hb-live.is-warn i{background:var(--hb-warn)}
.hb-live.is-bad{color:var(--hb-bad)}
.hb-live.is-bad i{background:var(--hb-bad)}
.hb-hero h1{font-size:28px;line-height:1.25;font-weight:600;letter-spacing:0;color:var(--hb-ink);max-width:620px}
.hb-hero h1 .hb-grad{color:var(--hb-ink);background:none;-webkit-text-fill-color:currentColor}
.hb-lead{margin:12px 0 0;max-width:600px;color:var(--hb-sec);font-size:13px;line-height:1.75}
.hb-lead b{color:var(--hb-ink);font-weight:500}
.hb-cta{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:20px}
.ap-hub .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 12px;border-radius:8px;border:1px solid var(--hb-line-2);background:var(--hb-surface,#19191b);color:var(--hb-ink);font:inherit;font-size:12px;font-weight:400;line-height:1.3;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s,color .12s}
.ap-hub .btn:hover:not(:disabled){background:#232325;border-color:rgba(237,237,237,.2)}
.ap-hub .btn.pri{background:var(--hb-accent);border-color:var(--hb-accent);color:#141415;font-weight:500}
.ap-hub .btn.pri:hover:not(:disabled){background:#e8b04a;border-color:#e8b04a}
.ap-hub .btn.danger{color:var(--hb-bad);border-color:rgba(229,72,77,.32);background:transparent}
.ap-hub .btn.danger:hover:not(:disabled){background:rgba(229,72,77,.12);border-color:rgba(229,72,77,.5)}
.ap-hub .btn.ghost{background:transparent;border-color:var(--hb-line);color:var(--hb-sec)}
.ap-hub .btn.ghost:hover:not(:disabled){background:#232325;color:var(--hb-ink)}
.ap-hub .btn:disabled{opacity:.45;cursor:default}
.hb-hero .btn:not(.pri){color:var(--hb-ink);border-color:var(--hb-line-2);background:transparent}
.hb-hero .btn:not(.pri):hover:not(:disabled){background:#232325}
.hb-hero .btn.pri{background:var(--hb-accent);border-color:var(--hb-accent);color:#141415}
.ap-hub .btn.lg{padding:9px 16px;border-radius:8px;font-size:12.5px}
.hb-trust{display:flex;flex-wrap:wrap;gap:6px 16px;margin-top:16px;color:var(--hb-mut);font-size:11px}
.hb-trust span{display:inline-flex;align-items:center;gap:5px}
.hb-trust svg{color:var(--hb-mut);flex:none}
/* 亮点：席位 → 网关拓扑（全页唯一用线和节点讲故事的地方） */
.hb-map{position:relative;border-radius:12px;border:1px solid var(--hb-line);padding:16px;background:#141415}
.hb-map:before{content:'';position:absolute;left:50%;top:64px;bottom:56px;width:1px;background:var(--hb-line-2);pointer-events:none}
.hb-map-core{position:relative;display:flex;align-items:center;justify-content:center;gap:8px;margin:0 auto 16px;width:fit-content;padding:6px 12px;border-radius:8px;color:var(--hb-ink);font-weight:500;font-size:12.5px;letter-spacing:0;border:1px solid var(--hb-line-2);background:#19191b}
.hb-map-core svg{color:var(--hb-accent)}
.hb-map-grid{position:relative;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.hb-map-node{position:relative;display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 6px;border-radius:8px;border:1px solid var(--hb-line);background:#19191b;transition:border-color .12s,background .12s}
.hb-map-node:hover{background:#232325;border-color:var(--hb-line-2)}
.hb-map-name{font-size:11px;line-height:1.2;color:var(--hb-sec);font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;font-variant-numeric:tabular-nums}
.hb-map-dot{position:absolute;right:8px;top:8px;width:5px;height:5px;border-radius:50%;background:var(--hb-good)}
.hb-map-dot.off{background:#5a5a5f}
.hb-seat-logo{flex:0 0 auto;display:inline-grid;place-items:center;border-radius:8px;border:1px solid var(--hb-line);background:#232325}
.hb-seat-logo img{display:block;object-fit:contain;pointer-events:none}
/* 指标：安静的数字卡（无光斑、无彩图标、无圆角 18px） */
.hb-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:16px 0}
.hb-metric{position:relative;display:flex;align-items:flex-start;gap:12px;min-width:0;padding:16px;border-radius:12px;border:1px solid var(--hb-line);background:var(--hb-surface,#19191b)}
.hb-metric-ico{flex:0 0 auto;display:grid;place-items:center;width:32px;height:32px;border-radius:8px;color:var(--hb-mut);border:1px solid var(--hb-line);background:transparent}
.hb-metric-body{min-width:0;flex:1 1 auto}
.hb-metric-k{font-size:11.5px;font-weight:400;color:var(--hb-mut);letter-spacing:0}
.hb-metric-v{margin-top:4px;font-size:26px;font-weight:500;line-height:1.15;color:var(--hb-ink);letter-spacing:0;font-variant-numeric:tabular-nums;white-space:nowrap}
.hb-metric-v small{margin-left:4px;font-size:12px;font-weight:400;color:var(--hb-mut);letter-spacing:0}
.hb-metric-s{margin-top:4px;font-size:11px;color:var(--hb-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hb-metric-s b{font-weight:500;color:var(--hb-sec)}
/* 分区 tab：安静的下划线式，不再渐变胶囊 */
.hb-tabs{display:flex;gap:4px;padding:0;margin:0 0 16px;width:fit-content;max-width:100%;border-bottom:1px solid var(--hb-line);overflow-x:auto}
.hb-tab{display:inline-flex;align-items:center;gap:6px;padding:8px 12px;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--hb-mut);cursor:pointer;font:inherit;font-size:12.5px;font-weight:400;white-space:nowrap;transition:color .12s,border-color .12s}
.hb-tab:hover{color:var(--hb-ink)}
.hb-tab.is-on{color:var(--hb-ink);border-bottom-color:var(--hb-accent);font-weight:500}
.hb-tab-n{display:inline-block;padding:0 4px;border-radius:4px;font-size:11px;line-height:1.5;font-weight:400;font-family:var(--dsw-font-mono,ui-monospace,monospace);background:rgba(237,237,237,.07);color:var(--hb-mut);font-variant-numeric:tabular-nums}
.hb-tab.is-on .hb-tab-n{color:var(--hb-accent)}
.ap-hub .card,.hb-panel{position:relative;border:1px solid var(--hb-line);border-radius:12px;padding:16px 20px;margin-bottom:12px;background:var(--hb-surface,#19191b)}
.hb-panel-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.hb-panel-head>.grow{flex:1 1 220px;min-width:0}
.hb-panel-ico{display:grid;place-items:center;width:32px;height:32px;border-radius:8px;flex:none;color:var(--hb-mut);border:1px solid var(--hb-line);background:transparent}
.hb-panel-title{font-size:14px;font-weight:500;letter-spacing:0}
.hb-panel-sub{margin-top:2px;color:var(--hb-mut);font-size:11.5px}
/* 状态胶囊 → 安静文本/小标签（保留少量语义色） */
.hb-pill{display:inline-flex;align-items:center;gap:5px;padding:1px 6px;border-radius:4px;border:1px solid var(--hb-line);background:transparent;color:var(--hb-mut);font-size:11px;line-height:1.5;white-space:nowrap;font-variant-numeric:tabular-nums}
.hb-pill.ok{color:var(--hb-good);border-color:rgba(76,195,138,.28);background:rgba(76,195,138,.07)}
.hb-pill.warn{color:var(--hb-warn);border-color:rgba(217,164,65,.3);background:rgba(217,164,65,.07)}
.hb-pill.bad{color:var(--hb-bad);border-color:rgba(229,72,77,.3);background:rgba(229,72,77,.07)}
.hb-pill.blue{color:var(--hb-sec);border-color:var(--hb-line-2);background:transparent}
.hb-pill.violet{color:var(--hb-sec);border-color:var(--hb-line-2);background:transparent}
.hb-dot{width:6px;height:6px;border-radius:50%;background:currentColor;display:inline-block}
.hb-usage-stack{height:10px;display:flex;gap:2px;padding:0;border-radius:4px;background:rgba(237,237,237,.06);overflow:hidden}
.hb-usage-seg{min-width:3px;height:100%;border-radius:2px;transition:width .3s ease}
.hb-usage-legend{display:flex;flex-wrap:wrap;gap:6px 16px;margin-top:12px}
.hb-legend-it{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--hb-mut)}
.hb-legend-it b{color:var(--hb-sec);font-weight:500;font-variant-numeric:tabular-nums}
.hb-legend-it i{width:7px;height:7px;border-radius:2px;display:inline-block}
.hb-usage-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.hb-usage-card{position:relative;overflow:hidden;min-width:0;padding:16px;border-radius:12px;border:1px solid var(--hb-line);background:var(--hb-surface,#19191b);transition:border-color .12s}
.hb-usage-card:hover{border-color:var(--hb-line-2)}
.hb-usage-head{position:relative;display:flex;align-items:center;gap:10px;min-width:0}
.hb-usage-name{font-size:13px;font-weight:500;color:var(--hb-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hb-usage-agent{margin-top:1px;font-size:11px;color:var(--hb-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hb-usage-state{margin-left:auto;flex:none}
.hb-usage-main{position:relative;display:flex;align-items:flex-end;justify-content:space-between;gap:8px;margin-top:16px;flex-wrap:wrap}
.hb-usage-big{font-size:26px;line-height:1.1;font-weight:500;letter-spacing:0;color:var(--hb-ink);font-variant-numeric:tabular-nums}
.hb-usage-unit{margin-left:4px;font-size:11px;color:var(--hb-mut)}
.hb-usage-tokens{text-align:right;font-size:12.5px;line-height:1.25;font-weight:400;color:var(--hb-sec);font-variant-numeric:tabular-nums}
.hb-usage-tokens small{display:block;font-size:11px;color:var(--hb-mut);font-weight:400;letter-spacing:0;text-transform:none}
.hb-usage-bar{position:relative;height:4px;margin-top:12px;border-radius:2px;background:rgba(237,237,237,.08);overflow:hidden}
.hb-usage-bar>span{display:block;height:100%;min-width:0;border-radius:2px;background:var(--hb-accent)}
.hb-usage-foot{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin-top:12px;font-size:11px;color:var(--hb-mut);line-height:1.6}
.hb-usage-foot b{color:var(--hb-sec);font-weight:500;font-variant-numeric:tabular-nums}
.hb-usage-foot .is-good{color:var(--hb-good)}
.hb-usage-foot .is-warn{color:var(--hb-warn)}
.hb-usage-foot .is-bad{color:var(--hb-bad)}
.hb-usage-meta{position:relative;display:flex;align-items:center;gap:4px 12px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px solid var(--hb-line);font-size:11px;color:var(--hb-mut);font-variant-numeric:tabular-nums}
.hb-usage-meta span{display:inline-flex;align-items:center;gap:4px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hb-direct{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:12px;padding:12px 16px;border-radius:12px;border:1px dashed var(--hb-line-2);background:transparent;font-size:12px;color:var(--hb-sec)}
.hb-direct b{color:var(--hb-ink);font-weight:500}
.hb-footnote{margin-top:12px;font-size:11px;color:var(--hb-mut);line-height:1.65}
.hb-alert{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:8px;margin-bottom:12px;font-size:12px;line-height:1.6;border:1px solid var(--hb-line);background:var(--hb-surface,#19191b)}
.hb-alert.is-err{color:#f0a3a6;border-color:rgba(229,72,77,.32);background:rgba(229,72,77,.08)}
.hb-alert.is-ok{color:#9ed9b9;border-color:rgba(76,195,138,.28);background:rgba(76,195,138,.07)}
.hb-alert.is-warn{color:#e5c47a;border-color:rgba(217,164,65,.3);background:rgba(217,164,65,.07)}
.hb-alert b{font-weight:500}
.hb-alert-ico{flex:none;margin-top:1px}
.ap-hub .err{padding:10px 12px;border-radius:8px;background:rgba(229,72,77,.08);border:1px solid rgba(229,72,77,.32);color:#f0a3a6;margin-bottom:12px;white-space:pre-wrap;word-break:break-word;font-size:12px}
.ap-hub .ok{padding:10px 12px;border-radius:8px;background:rgba(76,195,138,.07);border:1px solid rgba(76,195,138,.28);color:#9ed9b9;margin-bottom:12px;white-space:pre-wrap;word-break:break-word;font-size:12px}
.hb-loader{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;min-height:56vh;padding:24px;text-align:center}
.hb-orbit-load{position:relative;width:48px;height:48px;border-radius:50%;display:grid;place-items:center;color:var(--hb-mut);border:1px solid var(--hb-line);background:transparent}
.hb-orbit-load:before{content:'';position:absolute;inset:-6px;border-radius:50%;border:1.5px solid transparent;border-top-color:var(--hb-accent);animation:hbspin 1.2s linear infinite}
@keyframes hbspin{to{transform:rotate(360deg)}}
.hb-loader-title{font-size:15px;font-weight:500;color:var(--hb-ink)}
.hb-loader-sub{max-width:440px;font-size:12px;color:var(--hb-mut);line-height:1.7}
.hb-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:32px 16px;text-align:center;border-radius:8px;border:1px dashed var(--hb-line);color:var(--hb-mut)}
.hb-empty-ico{display:grid;place-items:center;width:40px;height:40px;border-radius:8px;color:var(--hb-mut);border:1px solid var(--hb-line);background:transparent}
.hb-empty b{font-size:13px;color:var(--hb-sec);font-weight:500}
.hb-empty span{font-size:11.5px;color:var(--hb-mut);max-width:360px;line-height:1.6}
.hb-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.hb-toolbar-note{font-size:11.5px;color:var(--hb-mut);display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.hb-table-wrap{border:1px solid var(--hb-line);border-radius:12px;overflow-x:auto;background:var(--hb-surface,#19191b)}
.ap-hub table{width:100%;border-collapse:collapse;font-size:12px}
.ap-hub th,.ap-hub td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--hb-line);vertical-align:middle}
.ap-hub th{padding-top:8px;padding-bottom:8px;color:var(--hb-mut);font-weight:400;font-size:11px;letter-spacing:0;background:transparent}
.ap-hub tbody tr{transition:background .12s}
.ap-hub tbody tr:hover{background:rgba(237,237,237,.035)}
.ap-hub tbody tr:last-child td{border-bottom:none}
.hb-cell-main{display:flex;align-items:center;gap:10px;min-width:0}
.hb-cell-ico{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:8px;border:1px solid var(--hb-line);background:transparent;color:var(--hb-mut)}
.hb-cell-name{font-weight:500;color:var(--hb-ink);line-height:1.35}
.hb-cell-note{font-size:11px;color:var(--hb-mut);margin-top:1px;line-height:1.45}
.hb-cell-code code{display:inline-block;padding:2px 6px;border-radius:4px;background:rgba(237,237,237,.06);color:var(--hb-sec);max-width:290px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}
.hb-row-actions{display:flex;gap:6px;justify-content:flex-end}
.ap-hub .tag{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:4px;background:transparent;border:1px solid var(--hb-line);color:var(--hb-sec);font-size:11px;line-height:1.5}
.ap-hub .tag.ok{background:rgba(76,195,138,.07);border-color:rgba(76,195,138,.28);color:var(--hb-good)}
.ap-hub .tag.warn{background:rgba(217,164,65,.07);border-color:rgba(217,164,65,.3);color:var(--hb-warn)}
.ap-hub .tag.bad{background:rgba(229,72,77,.07);border-color:rgba(229,72,77,.3);color:var(--hb-bad)}
.ap-hub input[type=text],.ap-hub input[type=password],.ap-hub input[type=number],.ap-hub select,.ap-hub textarea{background:var(--dsw-specific-input-major,#1f1f22);border:1px solid var(--hb-line-2);border-radius:8px;padding:6px 10px;color:var(--hb-ink);font:inherit;font-size:12px;outline:none;transition:border-color .12s}
.ap-hub input:focus,.ap-hub select:focus,.ap-hub textarea:focus{border-color:var(--hb-accent);box-shadow:0 0 0 2px rgba(224,168,60,.18)}
.ap-hub select{background:#1f1f22;color:var(--hb-ink);color-scheme:dark;cursor:pointer}
.ap-hub select option{background-color:#1f1f22;color:var(--hb-ink)}
.ap-hub select option:checked{background-color:#2a2a2e;color:#ffffff}
.ap-hub select option:disabled{color:var(--hb-mut)}
.ap-hub input[type=text],.ap-hub input[type=password]{min-width:180px}
.ap-hub label.fld{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--hb-mut);font-weight:400}
.hb-form{border:1px solid var(--hb-line-2);background:#1b1b1e;border-radius:12px;padding:16px;margin-bottom:12px}
.hb-form-head{display:flex;align-items:center;gap:8px;margin-bottom:12px;color:var(--hb-ink);font-weight:500;font-size:13px}
.ap-hub input[type=checkbox]{accent-color:var(--hb-accent);cursor:pointer}
.hb-seat{border:1px solid var(--hb-line);border-radius:12px;padding:16px;margin-bottom:12px;background:var(--hb-surface,#19191b);transition:border-color .12s}
.hb-seat:hover{border-color:var(--hb-line-2)}
.hb-seat.direct{border-style:dashed;background:transparent}
.hb-seat-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-width:0}
.hb-seat-title{font-size:13.5px;font-weight:500;color:var(--hb-ink)}
.hb-seat-desc{font-size:11px;color:var(--hb-mut);margin-top:2px}
.hb-seat-badges{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto}
.hb-model-grid{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0}
.hb-chk{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border-radius:6px;border:1px solid var(--hb-line);background:transparent;color:var(--hb-sec);font-size:11.5px;cursor:pointer;transition:border-color .12s,color .12s,background .12s}
.hb-chk:hover{border-color:var(--hb-line-2);color:var(--hb-ink)}
.hb-chk.is-on{color:var(--hb-ink);border-color:rgba(224,168,60,.55);background:rgba(224,168,60,.1);font-weight:400}
.hb-chk svg{opacity:.6}
.hb-chk.is-on svg{color:var(--hb-accent);opacity:1}
.hb-seat-foot{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--hb-line)}
.hb-sync-hero{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.hb-sync-ico{display:grid;place-items:center;flex:none;width:44px;height:44px;border-radius:8px;color:var(--hb-mut);border:1px solid var(--hb-line);background:transparent}
.hb-sync-title{font-size:14px;font-weight:500;color:var(--hb-ink)}
.hb-sync-sub{font-size:11.5px;color:var(--hb-mut);margin-top:3px;line-height:1.65;max-width:740px}
.hb-report{margin-top:12px;padding:12px 14px;border-radius:8px;border:1px solid rgba(76,195,138,.25);background:rgba(76,195,138,.05)}
.hb-report-title{font-size:11.5px;font-weight:500;color:var(--hb-good);letter-spacing:0;margin-bottom:6px;display:flex;align-items:center;gap:5px}
.hb-report-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 18px;font-size:11.5px;color:var(--hb-sec)}
.hb-report-row{display:flex;align-items:center;gap:5px;min-width:0}
.hb-report-row .ok{color:var(--hb-good)}
.hb-report-row .fail{color:var(--hb-bad)}
.hb-status-pill{display:inline-flex;align-items:center;gap:4px;padding:0 6px;border-radius:4px;font-size:11px;font-weight:400;font-variant-numeric:tabular-nums;border:1px solid var(--hb-line)}
.hb-status-pill.ok{color:var(--hb-good);background:rgba(76,195,138,.07);border-color:rgba(76,195,138,.28)}
.hb-status-pill.bad{color:var(--hb-bad);background:rgba(229,72,77,.07);border-color:rgba(229,72,77,.3)}
.hb-status-pill.mid{color:var(--hb-warn);background:rgba(217,164,65,.07);border-color:rgba(217,164,65,.3)}
.hb-recent-time{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px;color:var(--hb-mut);white-space:nowrap;font-variant-numeric:tabular-nums}
.hb-recent-seat{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-weight:400;color:var(--hb-sec)}
.hb-inv{display:grid;grid-template-columns:minmax(0,1fr) 220px;gap:28px;align-items:start}
.hb-inv-main{min-width:0}
.hb-inv-lead{font-size:13px;color:var(--hb-sec);line-height:1.85;margin:0 0 16px}
.hb-inv-lead b{color:var(--hb-ink);font-weight:500}
.hb-inv-field{margin-bottom:14px}
.hb-inv-k{font-size:11px;color:var(--hb-mut);letter-spacing:.06em;margin-bottom:6px}
.hb-inv-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.hb-inv-url{font-family:var(--dsw-font-mono,ui-monospace,Consolas,monospace);font-size:11.5px;color:var(--hb-ink);background:#141415;border:1px solid var(--hb-line);border-radius:6px;padding:7px 10px;overflow-wrap:anywhere}
.hb-inv-code{font-family:var(--dsw-font-mono,ui-monospace,Consolas,monospace);font-size:14px;letter-spacing:.12em;color:var(--hb-accent);background:rgba(224,168,60,.1);border:1px solid rgba(224,168,60,.4);border-radius:6px;padding:5px 12px;font-weight:500}
.hb-inv-note{font-size:11px;color:var(--hb-mut);line-height:1.8;margin:4px 0 0}
.hb-inv-qr{text-align:center}
.hb-inv-qrbox{display:inline-block;background:#fff;padding:10px;border-radius:8px;line-height:0}
.hb-inv-qrbox svg{display:block}
.hb-inv-qrcap{margin-top:8px;font-size:11px;color:var(--hb-mut)}
@media (max-width:850px){.hb-inv{grid-template-columns:1fr}}
.ap-hub .seat{border:1px solid var(--hb-line);border-radius:12px;padding:16px;margin-bottom:12px;background:var(--hb-surface,#19191b)}
.ap-hub .seat.direct{border-style:dashed;background:transparent}
.ap-hub .checks{display:flex;flex-wrap:wrap;gap:6px 12px;margin:8px 0}
.ap-hub .chk{display:flex;gap:4px;align-items:center;font-size:12px;cursor:pointer}
.ap-hub .grp-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
@media (max-width:1060px){.hb-hero-grid{grid-template-columns:1fr;gap:24px}.hb-map{max-width:480px}.hb-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.hb-usage-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:680px){.ap-hub{padding:0 16px 48px}.hb-hero{padding:20px;border-radius:12px}.hb-hero h1{font-size:24px}.hb-metrics,.hb-usage-grid,.hb-report-grid{grid-template-columns:1fr}.hb-tabs{width:100%}.hb-seat-badges{margin-left:0}}
`;


    async function hubCall(action, body) {
      const url = action ? `/dsh-ai-panel/hub?action=${encodeURIComponent(action)}` : '/dsh-ai-panel/hub';
      const opt = body === undefined ? { credentials: 'same-origin' }
        : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
      const opts = { ...opt };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') opts.signal = AbortSignal.timeout(15000);
      const res = await fetch(url, opts);
      let data = null;
      try { data = await res.json(); } catch { data = { ok: false, error: `HTTP ${res.status}` }; }
      if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
      return data;
    }

    function HubIcon({ size = 16 } = {}) {
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true, style: { display: 'block', pointerEvents: 'none' } },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('circle', { cx: 12, cy: 12, r: 2.2 }),
          h('circle', { cx: 5, cy: 6, r: 1.7 }), h('circle', { cx: 19, cy: 6, r: 1.7 }),
          h('circle', { cx: 5, cy: 18, r: 1.7 }), h('circle', { cx: 19, cy: 18, r: 1.7 }),
          h('path', { d: 'M6.4 7.1 10 10.4M17.6 7.1 14 10.4M6.4 16.9 10 13.6M17.6 16.9 14 13.6' })));
    }

    function HubField({ label, children }) {
      return h('label', { className: 'fld' }, h('span', null, label), children);
    }

    const HUB_SEAT_ORDER = ['claude', 'codex', 'pi', 'opencode', 'kimi'];
    const HUB_SEAT_META = {
      claude: { name: 'Claude Code', role: '综合代码开发', rgb: '245,158,11' },
      codex: { name: 'Codex', role: '综合席位', rgb: '56,189,248' },
      pi: { name: 'Pi', role: '推理编码', rgb: '167,139,250' },
      opencode: { name: 'OpenCode', role: '多文件改动', rgb: '52,211,153' },
      kimi: { name: 'Kimi Code', role: '长上下文', rgb: '251,146,60' },
      mcode: { name: 'MiniMax Code', role: 'MiniMax 官方直连', rgb: '34,211,238' },
    };
    const HUB_AGENT_KEY = { claude: 'claude', codex: 'codex', pi: 'pi', opencode: 'opencode', kimi: 'kimi' };

    const HUB_ICO_PATHS = {
      overview: ['M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z'],
      server: ['M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01M12 7h5M12 17h5'],
      cube: ['M12 3 4 7.5v9L12 21l8-4.5v-9L12 3zM4 7.5l8 4.5 8-4.5M12 12v9'],
      users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75'],
      sync: ['M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4'],
      activity: ['M22 12h-4l-3 8-6-16-3 8H2'],
      spark: ['m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM19 17l.7 1.8L21.5 20l-1.8.7L19 22.5l-.7-1.8L16.5 20l1.8-.7L19 17z'],
      bolt: ['m13 2-9 12h7l-1 8 9-12h-7l1-8z'],
      shield: ['M12 3 4 6v6c0 4.5 3.4 7.8 8 9 4.6-1.2 8-4.5 8-9V6l-8-3zM9 12l2 2 4-4'],
      key: ['M15 7a4 4 0 1 1-3.65 5.62L9 15H7v2H5v2H2v-3l7.38-7.38A4 4 0 0 1 15 7zM16.5 7.5h.01'],
      clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2'],
      plus: ['M12 5v14M5 12h14'],
      edit: ['M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z'],
      trash: ['M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5'],
      'check-circle': ['M22 11.1V12a10 10 0 1 1-5.93-9.14M22 4 12 14l-3-3'],
      check: ['M20 6 9 17l-5-5'],
      alert: ['M12 3 2 21h20L12 3zM12 9v5M12 17.5h.01'],
      refresh: ['M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6'],
      sliders: ['M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'],
      'arrow-right': ['M5 12h14M13 6l6 6-6 6'],
      layers: ['m12 2 9 5-9 5-9-5 9-5zM3 12l9 5 9-5M3 17l9 5 9-5'],
      gift: ['M20 12v9H4v-9M2 7h20v5H2zM12 21V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z'],
    };

    function HubIco({ name, size = 18, strokeWidth = 1.8 }) {
      if (name === 'hub') return h(HubIcon, { size });
      const paths = HUB_ICO_PATHS[name] ?? HUB_ICO_PATHS.spark;
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true, focusable: false, style: { display: 'block', flex: 'none', pointerEvents: 'none' } },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round' },
          paths.map((d, i) => h('path', { key: i, d }))));
    }

    function HubSeatLogo({ cli, size = 16 }) {
      const meta = HUB_SEAT_META[cli] ?? { rgb: '148,163,184' };
      const box = size + 12;
      return h('span', { className: 'hb-seat-logo', 'aria-hidden': true, style: { '--hb-rgb': meta.rgb, width: box, height: box, borderRadius: size >= 22 ? 11 : 9 } },
        h('img', { src: `/dsh-ai-panel/icon?cli=${encodeURIComponent(cli)}`, alt: '', width: size, height: size, draggable: false, onError: (e) => { e.currentTarget.style.visibility = 'hidden'; } }));
    }

    function hubCompact(n) {
      const v = Number(n);
      if (!Number.isFinite(v)) return '—';
      const a = Math.abs(v);
      if (a >= 1e9) return `${Number((v / 1e9).toFixed(1))}B`;
      if (a >= 1e6) return `${Number((v / 1e6).toFixed(1))}M`;
      if (a >= 1e4) return `${Number((v / 1e3).toFixed(1))}K`;
      return Math.round(v).toLocaleString('en-US');
    }

    function hubPct(v) {
      const n = Number(v);
      if (v === null || v === undefined || !Number.isFinite(n)) return '—';
      return `${Number(n.toFixed(1))}%`;
    }

    function hubLatency(ms) {
      if (ms === null || ms === undefined || ms === '') return '—';
      const n = Number(ms);
      if (!Number.isFinite(n) || n < 0) return '—';
      if (n >= 1000) return `${Number((n / 1000).toFixed(1))}s`;
      return `${Math.round(n)}ms`;
    }

    function hubShortTime(ts) {
      const raw = String(ts ?? '');
      const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
      return m ? `${m[2]}-${m[3]} ${m[4]}:${m[5]}` : raw.slice(0, 16);
    }

    function hubProtocolRgb(protocol) {
      const p = String(protocol ?? '').toLowerCase();
      if (p.includes('anthropic')) return '245,158,11';
      if (p.includes('responses')) return '167,139,250';
      if (p.includes('gemini')) return '52,211,153';
      if (p.includes('openai')) return '96,165,250';
      return '148,163,184';
    }

    function hubMetaForAgent(agentName) {
      const raw = String(agentName ?? '');
      const key = raw.startsWith('win-') ? raw.slice(4) : (HUB_AGENT_KEY[raw] ?? raw);
      return HUB_SEAT_META[key] ? { key, ...HUB_SEAT_META[key] } : null;
    }

    function HubSeatEditor({ seat, models, effortChoices, onSaved }) {
      const names = React.useMemo(() => [...new Set(models.filter((m) => m.enabled).map((m) => m.display_name || m.model_id).filter(Boolean))], [models]);
      const [allowed, setAllowed] = React.useState(seat.allowed ?? []);
      const [def, setDef] = React.useState(seat.defaultModel ?? '');
      const [effort, setEffort] = React.useState(seat.effort ?? '');
      const [msg, setMsg] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      React.useEffect(() => { setAllowed(seat.allowed ?? []); setDef(seat.defaultModel ?? ''); setEffort(seat.effort ?? ''); }, [seat.key, seat.syncedAt]);
      const effortInfo = effortChoices?.[seat.key]?.[def] ?? { options: [], source: 'cli' };
      const effortOptions = effortInfo.options ?? [];
      const meta = HUB_SEAT_META[seat.key] ?? { name: seat.label || seat.key, role: '', rgb: '148,163,184' };
      const toggle = (name, on) => {
        const next = on ? [...new Set([...allowed, name])] : allowed.filter((x) => x !== name);
        setAllowed(next);
        if (on && !def) setDef(name);
        if (!on && def === name) setDef(next[0] ?? '');
        setMsg(null);
      };
      const save = async () => {
        setBusy(true); setMsg(null);
        try {
          await hubCall('assign', { seat: seat.key, allowed, defaultModel: def, effort });
          await onSaved?.();
          setMsg({ ok: true, text: '已保存，点「应用并同步席位」后生效' });
        } catch (e) { setMsg({ ok: false, text: `保存失败：${e.message}` }); } finally { setBusy(false); }
      };
      return h('div', { className: 'hb-seat', style: { '--hb-rgb': meta.rgb } },
        h('div', { className: 'hb-seat-head' },
          h(HubSeatLogo, { cli: seat.key, size: 20 }),
          h('div', { style: { minWidth: 0 } },
            h('div', { className: 'hb-seat-title' }, meta.name),
            h('div', { className: 'hb-seat-desc' }, meta.role)),
          h('div', { className: 'hb-seat-badges' },
            h('span', { className: 'hb-pill violet', title: '接入协议' }, seat.protocol || '—'),
            seat.hasToken
              ? h('span', { className: 'hb-pill ok', title: 'apihub 仅保存此令牌，界面只显示末段' }, h('i', { className: 'hb-dot' }), `令牌就绪 …${seat.tokenTail || ''}`)
              : h('span', { className: 'hb-pill warn' }, h('i', { className: 'hb-dot' }), '尚未分配令牌'))),
        h('div', { className: 'hb-model-grid' },
          names.map((name) => {
            const on = allowed.includes(name);
            return h('label', { key: name, className: `hb-chk${on ? ' is-on' : ''}`, title: name },
              h('input', { type: 'checkbox', checked: on, onChange: (e) => toggle(name, e.target.checked) }),
              h(HubIco, { name: 'cube', size: 13 }),
              h('span', { style: { maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name));
          })),
        h('div', { className: 'hb-seat-foot' },
          h(HubField, { label: '默认模型' }, h('select', { style: { minWidth: 220, maxWidth: 320 }, value: def, onChange: (e) => {
            const next = e.target.value;
            setDef(next); setMsg(null);
            const nextOpts = effortChoices?.[seat.key]?.[next]?.options ?? [];
            if (effort && !nextOpts.includes(effort)) setEffort('');
          } },
            h('option', { value: '' }, '— 请选择默认模型 —'),
            allowed.map((n) => h('option', { key: n, value: n }, n)))),
          h(HubField, { label: `思维档位${effortInfo.source === 'model' ? ' · 来自模型元数据' : ' · 按本席 CLI 支持'}` }, h('select', {
            value: effort,
            style: { width: 184, minWidth: 0 },
            title: effortInfo.source === 'model' ? '选项来自该模型声明的档位（已按本席位 CLI 支持的档位过滤）' : '该模型没有可读的档位元数据，显示本席位 CLI 支持的档位',
            onChange: (e) => { setEffort(e.target.value); setMsg(null); },
          },
            h('option', { value: '' }, '默认（跟随 CLI 配置）'),
            effortOptions.map((lv) => h('option', { key: lv, value: lv }, lv)),
            effort && !effortOptions.includes(effort)
              ? h('option', { key: '__legacy', value: effort }, `${effort}（已保存，不在可选档位）`)
              : null)),
          h('div', { className: 'grow' }),
          msg ? h('span', { style: { fontSize: 11, color: msg.ok ? '#6ee7b7' : '#fda4af', flex: '1 1 180px', textAlign: 'right' } }, msg.text) : null,
          h('button', { type: 'button', className: 'btn pri', disabled: busy || !allowed.length || !def, onClick: save },
            h(HubIco, { name: 'check', size: 14 }), busy ? '保存中…' : '保存分配')));
    }

    function HubPanel() {
      const [snap, setSnap] = React.useState(null);
      const [tab, setTab] = React.useState('overview');
      const [loading, setLoading] = React.useState(true);
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [chDraft, setChDraft] = React.useState(null);
      const [mdDraft, setMdDraft] = React.useState(null);
      const [applyReport, setApplyReport] = React.useState(null);

      const load = React.useCallback(async (opts = {}) => {
        const quiet = opts === true || opts?.quiet === true;
        if (!quiet) setLoading(true);
        try { const j = await hubCall(''); setSnap(j); setError(''); }
        catch (e) { setError(String(e?.message ?? e)); }
        finally { if (!quiet) setLoading(false); }
      }, []);
      React.useEffect(() => {
        load();
        const timer = setInterval(() => { if (!document.hidden) load({ quiet: true }); }, 8000);
        const onVisible = () => { if (!document.hidden) load({ quiet: true }); };
        document.addEventListener('visibilitychange', onVisible);
        return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
      }, [load]);

      const act = async (action, body, okMsg) => {
        setBusy(true); setError(''); setNotice('');
        try {
          const r = await hubCall(action, body);
          if (okMsg) setNotice(okMsg);
          await load({ quiet: true });
          return r;
        } catch (e) { setError(String(e?.message ?? e)); return null; }
        finally { setBusy(false); }
      };
      const submitChannel = async () => {
        const d = chDraft;
        const r = await act('channel', { ...d, id: d.id || 0, priority: Number(d.priority || 100), enabled: d.enabled !== false }, d.id ? '渠道已更新' : '渠道已添加');
        if (r) setChDraft(null);
      };
      const submitModel = async () => {
        const d = mdDraft;
        const r = await act('model', { ...d, id: d.id || 0, channel_id: Number(d.channel_id || 0), context_len: Number(d.context_len || 0), enabled: d.enabled !== false }, d.id ? '模型已更新' : '模型已添加');
        if (r) setMdDraft(null);
      };
      const applyAll = async () => {
        setBusy(true); setError(''); setNotice(''); setApplyReport(null);
        try {
          const r = await hubCall('apply', {});
          setApplyReport(r); setNotice('已应用到 apihub');
          setTab('sync');
          await load({ quiet: true });
        } catch (e) { setError(String(e?.message ?? e)); } finally { setBusy(false); }
      };

      if (!snap) {
        return h('div', { className: 'ap-hub' }, h('style', null, HUB_CSS),
          h('div', { className: 'hb-wrap' }, h('div', { className: 'hb-loader', role: 'status' },
            h('div', { className: 'hb-orbit-load' }, h(HubIco, { name: 'hub', size: 26 })),
            h('div', { className: 'hb-loader-title' }, loading ? '正在连接模型枢纽…' : '暂时还没连上模型枢纽'),
            h('div', { className: 'hb-loader-sub' }, loading ? '检查 apihub 网关与管理接口，就绪后自动进入。' : '页面每 8 秒自动重试，apihub 恢复后会直接进入，不用手动刷新。'),
            error && !loading ? h('div', { className: 'hb-alert is-err', style: { maxWidth: 640, width: '100%', textAlign: 'left', marginTop: 4, marginBottom: 0 } },
              h('span', { className: 'hb-alert-ico' }, h(HubIco, { name: 'alert', size: 16 })),
              h('div', null, h('b', null, '连接失败：'), error)) : null,
            !loading ? h('button', { type: 'button', className: 'btn pri lg', onClick: () => load() }, h(HubIco, { name: 'refresh', size: 15 }), '立即重试') : null)));
      }

      const channels = snap.channels ?? [];
      const models = snap.models ?? [];
      const seats = snap.seats ?? [];
      const protocols = snap.protocols ?? [];
      const mcode = snap.mcode ?? {};
      const usage = snap.usage ?? null;
      const gateway = snap.gateway ?? {};
      const admin = snap.admin ?? {};
      const usageReady = Boolean(usage && usage.totals);
      const totals = usage?.totals ?? null;
      const enabledChannels = channels.filter((c) => c.enabled).length;
      const enabledModels = models.filter((m) => m.enabled);
      const uniqueEnabled = new Set(enabledModels.map((m) => m.display_name || m.model_id).filter(Boolean)).size;
      const hasTokenCount = seats.filter((s) => s.hasToken).length;
      const modelNames = [...new Set(enabledModels.map((m) => m.display_name || m.model_id).filter(Boolean))];
      const activeSeats = usage?.seats ?? {};

      const hero = h('section', { className: 'hb-hero' },
        h('div', { className: 'hb-hero-grid' },
          h('div', { className: 'hb-hero-copy' },
            h('div', { className: 'hb-brandline' },
              h('span', { className: 'hb-brandmark' }, h(HubIco, { name: 'hub', size: 14 }), 'PI TOWER · 模型枢纽'),
              gateway.reachable ? h('span', { className: 'hb-live is-ok' }, h('i'), '网关在线') : h('span', { className: 'hb-live is-bad' }, h('i'), '网关不可达'),
              admin.available ? h('span', { className: 'hb-live is-ok' }, h('i'), '管理接口已连接') : h('span', { className: 'hb-live is-warn' }, h('i'), '管理接口未连接'),
              h('span', { className: 'hb-live', title: gateway.baseUrl || '未配置 router.baseUrl', style: { fontFamily: 'ui-monospace,Consolas,monospace' } }, gateway.baseUrl || '未配置 router.baseUrl')),
            h('h1', null, '不折腾第三方 API，', h('br'), '让枢纽席位共用一套模型'),
            h('p', { className: 'hb-lead' },
              h('b', null, 'Claude Code 与 Codex'), ' 两个席位都能直接接入。渠道和密钥只在派塔台配置一次，每个席位各自获得独立令牌、默认模型和可用模型清单——',
              h('b', null, '不用逐个 CLI 手动研究 API。')),
            h('div', { className: 'hb-cta' },
              h('button', { type: 'button', className: 'btn pri lg', disabled: busy || !seats.length, onClick: applyAll }, h(HubIco, { name: busy ? 'refresh' : 'bolt', size: 15 }), busy ? '同步中…' : '应用并同步席位'),
              h('button', { type: 'button', className: 'btn lg', disabled: loading, onClick: () => load() }, h(HubIco, { name: 'refresh', size: 15 }), loading ? '刷新中…' : '刷新状态'),
              h('button', { type: 'button', className: 'btn lg', onClick: () => setTab('channels') }, h(HubIco, { name: 'sliders', size: 15 }), '管理渠道')),
            h('div', { className: 'hb-trust' },
              h('span', null, h(HubIco, { name: 'shield', size: 13 }), '密钥加密存于 apihub'),
              h('span', null, h(HubIco, { name: 'key', size: 13 }), '每席独立令牌'),
              h('span', null, h(HubIco, { name: 'check-circle', size: 13 }), '不改各家 CLI 配置'),
              h('span', null, h(HubIco, { name: 'cube', size: 13 }), '模型清单统一维护'))),
          h('div', { className: 'hb-map', 'aria-label': '枢纽席位统一接入 apihub 模型网关' },
            h('div', { className: 'hb-map-core' }, h(HubIco, { name: 'hub', size: 18 }), 'apihub · 模型网关'),
            h('div', { className: 'hb-map-grid' }, HUB_SEAT_ORDER.map((key) => {
              const meta = HUB_SEAT_META[key];
              const seat = seats.find((s) => s.key === key);
              const on = Boolean(seat?.hasToken);
              return h('div', { key, className: 'hb-map-node', title: `${meta.name} · ${on ? '令牌已分配' : '待配置令牌'}`, style: { '--hb-rgb': meta.rgb } },
                h(HubSeatLogo, { cli: key, size: 22 }),
                h('span', { className: 'hb-map-name' }, meta.name),
                h('i', { className: `hb-map-dot${on ? '' : ' off'}` }));
            })),
            h('div', { style: { position: 'relative', marginTop: 12, textAlign: 'center', fontSize: 11, color: 'var(--hb-mut)', lineHeight: 1.6 } }, '五席共享一个模型入口 · MiniMax Code 直连官方'))));

      const alerts = [];
      if (error) alerts.push(h('div', { key: 'err', className: 'hb-alert is-err', role: 'alert' },
        h('span', { className: 'hb-alert-ico' }, h(HubIco, { name: 'alert', size: 16 })),
        h('div', null, h('b', null, '操作未完成：'), error)));
      if (notice) alerts.push(h('div', { key: 'ok', className: 'hb-alert is-ok', role: 'status' },
        h('span', { className: 'hb-alert-ico' }, h(HubIco, { name: 'check-circle', size: 16 })),
        h('div', null, notice)));
      if (!error && (!gateway.reachable || !admin.available)) alerts.push(h('div', { key: 'warn', className: 'hb-alert is-warn' },
        h('span', { className: 'hb-alert-ico' }, h(HubIco, { name: 'alert', size: 16 })),
        h('div', null, h('b', null, '模型枢纽部分不可用：'), gateway.error || admin.error || '正在等待网关或管理接口就绪，页面每 8 秒自动重试。')));

      const metrics = h('div', { className: 'hb-metrics' },
        h('div', { className: 'hb-metric' },
          h('div', { className: 'hb-metric-ico' }, h(HubIco, { name: 'server', size: 19 })),
          h('div', { className: 'hb-metric-body' },
            h('div', { className: 'hb-metric-k' }, '渠道池 · 已启用'),
            h('div', { className: 'hb-metric-v' }, String(enabledChannels), h('small', null, `/ ${channels.length} 条`)),
            h('div', { className: 'hb-metric-s' }, `共 ${channels.length} 条渠道 · 密钥仅显示指纹`))),
        h('div', { className: 'hb-metric' },
          h('div', { className: 'hb-metric-ico' }, h(HubIco, { name: 'cube', size: 19 })),
          h('div', { className: 'hb-metric-body' },
            h('div', { className: 'hb-metric-k' }, '可用模型 · 按名称去重'),
            h('div', { className: 'hb-metric-v' }, String(uniqueEnabled), h('small', null, '个')),
            h('div', { className: 'hb-metric-s' }, `${models.length} 条渠道映射 · ${enabledModels.length} 条启用`))),
        h('div', { className: 'hb-metric' },
          h('div', { className: 'hb-metric-ico' }, h(HubIco, { name: 'users', size: 19 })),
          h('div', { className: 'hb-metric-body' },
            h('div', { className: 'hb-metric-k' }, '枢纽席位 · 令牌就绪'),
            h('div', { className: 'hb-metric-v' }, String(hasTokenCount), h('small', null, `/ ${HUB_SEAT_ORDER.length} 席`)),
            h('div', { className: 'hb-metric-s' }, '各自独立令牌、默认模型与可用清单'))),
        h('div', { className: 'hb-metric' },
          h('div', { className: 'hb-metric-ico' }, h(HubIco, { name: 'activity', size: 19 })),
          h('div', { className: 'hb-metric-body' },
            h('div', { className: 'hb-metric-k' }, '累计调用 · 枢纽席位合计'),
            h('div', { className: 'hb-metric-v' }, usageReady ? hubCompact(totals.requests) : '—', usageReady ? h('small', null, '次') : null),
            h('div', { className: 'hb-metric-s' }, usageReady ? `${hubCompact(totals.totalTokens)} tokens · 成功率 ${hubPct(totals.successRate)}` : '管理接口就绪后显示用量'))));

      const tabDefs = [
        ['overview', '总览与用量', 'activity', null],
        ['channels', '渠道 / 供应商', 'server', channels.length],
        ['models', '模型池', 'cube', models.length],
        ['seats', '席位分配', 'users', `${hasTokenCount}/${HUB_SEAT_ORDER.length}`],
        ['sync', '同步与记录', 'sync', null],
        ['invite', '邀请推荐', 'gift', null],
      ];
      const tabsBar = h('div', { className: 'hb-tabs', role: 'tablist', 'aria-label': '模型枢纽分区' },
        tabDefs.map(([k, label, ico, n]) => h('button', { key: k, type: 'button', role: 'tab', 'aria-selected': tab === k, className: `hb-tab${tab === k ? ' is-on' : ''}`, onClick: () => setTab(k) },
          h(HubIco, { name: ico, size: 16 }), label, n !== null ? h('span', { className: 'hb-tab-n' }, String(n)) : null)));

      let body = null;
      if (tab === 'overview') {
        const activeList = HUB_SEAT_ORDER.map((key) => ({ key, meta: HUB_SEAT_META[key], data: activeSeats[key] })).filter((x) => x.data && x.data.requests > 0);
        const totalRequests = usageReady ? (totals.requests || 0) : 0;
        let usageBlock = null;
        if (!usageReady) {
          usageBlock = h('div', { className: 'hb-empty' },
            h('div', { className: 'hb-empty-ico' }, h(HubIco, { name: 'activity', size: 21 })),
            h('b', null, '用量数据暂时读不到'),
            h('span', null, gateway.error || admin.error || '管理接口恢复后会自动显示，无需刷新页面。'));
        } else if (!activeList.length) {
          usageBlock = h('div', { className: 'hb-empty' },
            h('div', { className: 'hb-empty-ico' }, h(HubIco, { name: 'activity', size: 21 })),
            h('b', null, '还没有枢纽席位调用记录'),
            h('span', null, totalRequests > 0 ? `另有 ${totalRequests} 次请求未映射到枢纽席位。` : '从派塔台对话后，这里会按席位汇总调用次数与 token。'));
        } else {
          usageBlock = h('div', null,
            h('div', { className: 'hb-usage-stack', role: 'img', 'aria-label': '枢纽席位调用次数占比' }, activeList.map(({ key, meta, data }) => {
              const pct = totalRequests > 0 ? Math.max(0, Math.min(100, data.requests / totalRequests * 100)) : 0;
              const rank = activeList.findIndex((x) => x.key === key);
              const bg = rank === 0 ? 'var(--hb-accent)' : `rgba(237,237,237,${Math.max(0.1, 0.34 - rank * 0.06)})`;
              return h('span', { key, className: 'hb-usage-seg', title: `${meta.name}：${data.requests} 次（${hubPct(pct)}）`, style: { width: `${pct}%`, background: bg } });
            })),
            h('div', { className: 'hb-usage-legend' },
              activeList.map(({ key, meta, data }) => {
                const rank = activeList.findIndex((x) => x.key === key);
                const bg = rank === 0 ? 'var(--hb-accent)' : `rgba(237,237,237,${Math.max(0.1, 0.34 - rank * 0.06)})`;
                return h('span', { key, className: 'hb-legend-it' },
                h('i', { style: { background: bg } }), meta.name, h('b', null, `${hubCompact(data.requests)} 次`), `· ${hubCompact(data.totalTokens)} tokens`);
              }),
              h('span', { className: 'hb-legend-it' }, h(HubIco, { name: 'activity', size: 12 }), '成功率 ', h('b', null, hubPct(totals.successRate)), `· 失败 ${hubCompact(totals.errors)} 次`)));
        }

        const cards = h('div', { className: 'hb-usage-grid', style: { marginTop: 16 } }, HUB_SEAT_ORDER.map((key) => {
          const meta = HUB_SEAT_META[key];
          const cfg = seats.find((s) => s.key === key) ?? {};
          const s = activeSeats[key] ?? {};
          const hasToken = Boolean(cfg.hasToken);
          const allowedCount = Array.isArray(cfg.allowed) ? cfg.allowed.length : 0;
          const requests = s.requests ?? 0;
          const pct = usageReady && totals.requests > 0 ? requests / totals.requests * 100 : 0;
          const rate = s.successRate;
          const rateClass = rate === null || rate === undefined ? '' : (rate >= 90 ? 'is-good' : rate >= 70 ? 'is-warn' : 'is-bad');
          const stateText = !hasToken ? (requests > 0 ? '历史调用 · 无令牌' : '待配置令牌') : (!usageReady ? '令牌就绪 · 用量待读' : (requests > 0 ? '已有调用' : '待首次调用'));
          const stateClass = !hasToken ? 'warn' : (requests > 0 ? 'ok' : '');
          return h('div', { key, className: 'hb-usage-card', style: { '--hb-rgb': meta.rgb } },
            h('div', { className: 'hb-usage-head' },
              h(HubSeatLogo, { cli: key, size: 20 }),
              h('div', { style: { minWidth: 0 } },
                h('div', { className: 'hb-usage-name' }, meta.name),
                h('div', { className: 'hb-usage-agent', title: `已分配 ${allowedCount} 个模型` }, `已分配 ${allowedCount} 个模型`)),
              h('span', { className: `hb-usage-state hb-pill ${stateClass}` }, h('i', { className: 'hb-dot' }), stateText)),
            h('div', { className: 'hb-usage-main' },
              h('div', null, h('span', { className: 'hb-usage-big' }, usageReady ? hubCompact(requests) : '—'), usageReady ? h('span', { className: 'hb-usage-unit' }, '次') : null),
              h('div', { className: 'hb-usage-tokens' }, usageReady ? hubCompact(s.totalTokens) : '—', h('small', null, 'Tokens 总量'))),
            h('div', { className: 'hb-usage-bar', title: usageReady ? `占枢纽总调用 ${hubPct(pct)}` : '等待用量数据' },
              h('span', { style: { width: `${usageReady ? Math.max(0, Math.min(100, pct)) : 0}%` } })),
            usageReady
              ? h('div', { className: 'hb-usage-foot' },
                h('span', null, '输入 ', h('b', null, hubCompact(s.promptTokens))),
                h('span', null, '输出 ', h('b', null, hubCompact(s.completionTokens))),
                h('span', { className: rateClass }, `成功率 ${hubPct(rate)}`),
                (s.errors ?? 0) > 0 ? h('span', { className: 'is-bad' }, `失败 ${hubCompact(s.errors)} 次`) : null)
              : h('div', { className: 'hb-usage-foot' }, '管理接口返回后显示输入 / 输出与成功率'),
            h('div', { className: 'hb-usage-meta' },
              h('span', { title: s.lastActive || '' }, h(HubIco, { name: 'clock', size: 11 }), usageReady && s.lastActive ? `最近 ${hubShortTime(s.lastActive)}` : '暂无调用时间'),
              h('span', { title: '最近最多 100 条请求的平均耗时' }, h(HubIco, { name: 'bolt', size: 11 }), `平均 ${usageReady ? hubLatency(s.avgLatencyMs) : '—'}`),
              usageReady && s.lastModel ? h('span', { style: { marginLeft: 'auto', maxWidth: 132 }, title: s.lastModel }, h(HubIco, { name: 'cube', size: 11 }), s.lastModel) : null));
        }));

        const mcodeMeta = HUB_SEAT_META.mcode;
        body = h('div', null,
          h('div', { className: 'hb-panel' },
            h('div', { className: 'hb-panel-head' },
              h('div', { className: 'hb-panel-ico' }, h(HubIco, { name: 'activity', size: 19 })),
              h('div', { className: 'grow' },
                h('div', { className: 'hb-panel-title' }, '各席位用量统计'),
                h('div', { className: 'hb-panel-sub' }, 'apihub 已记录的累计调用 · 枢纽席位 · 每 8 秒自动刷新')),
              h('span', { className: 'hb-pill blue' }, h(HubIco, { name: 'clock', size: 12 }), usageReady ? '累计口径' : '等待管理接口')),
            usageBlock,
            cards,
            h('div', { className: 'hb-footnote' }, '统计口径：apihub 已记录的累计请求与 token，按「席位 × 模型」汇总；最近最多 100 条请求用于活跃时间与平均耗时。上游失败或流式中断时 token 可能记为 0，但请求仍会计数。')),
          h('div', { className: 'hb-direct' },
            h(HubSeatLogo, { cli: 'mcode', size: 18 }),
            h('div', { className: 'grow' },
              h('b', null, `${mcodeMeta.name} · 直连 MiniMax 官方`),
              '　不经过模型枢纽，不占枢纽令牌与额度，由 MiniMax Code 自己管理模型。'),
            h('span', { className: 'hb-pill blue' }, h(HubIco, { name: 'bolt', size: 12 }), '官方直连')));
      } else if (tab === 'channels') {
        const rows = channels.map((c) => {
          const rgb = hubProtocolRgb(c.protocol);
          return h('tr', { key: c.id },
            h('td', null, h('div', { className: 'hb-cell-main', style: { '--hb-rgb': rgb } },
              h('span', { className: 'hb-cell-ico' }, h(HubIco, { name: 'server', size: 16 })),
              h('div', { style: { minWidth: 0 } }, h('div', { className: 'hb-cell-name' }, c.name), c.note ? h('div', { className: 'hb-cell-note' }, c.note) : null))),
            h('td', null, h('span', { className: 'hb-pill violet' }, c.protocol)),
            h('td', null, h('div', { className: 'hb-cell-code', title: c.base_url }, h('code', null, c.base_url))),
            h('td', null, h('div', { className: 'hb-cell-code', title: c.key_fp || '' }, h('code', null, c.key_fp || '—'))),
            h('td', null, h('b', null, String(c.priority ?? '—'))),
            h('td', null, c.enabled ? h('span', { className: 'hb-pill ok' }, h('i', { className: 'hb-dot' }), '启用') : h('span', { className: 'hb-pill' }, h('i', { className: 'hb-dot' }), '停用')),
            h('td', null, h('div', { className: 'hb-row-actions' },
              h('button', { type: 'button', className: 'btn', onClick: () => setChDraft({ ...c, api_key: '' }) }, h(HubIco, { name: 'edit', size: 13 }), '编辑'),
              h('button', { type: 'button', className: 'btn danger', disabled: busy, onClick: () => act('channel-delete', { id: c.id }, '渠道已删除') }, h(HubIco, { name: 'trash', size: 13 }), '删除'))));
        });
        let draftBox = null;
        if (chDraft) {
          draftBox = h('div', { className: 'hb-form' },
            h('div', { className: 'hb-form-head' }, h(HubIco, { name: chDraft.id ? 'edit' : 'plus', size: 15 }), chDraft.id ? `编辑渠道 #${chDraft.id}` : '新增渠道（密钥只写不读）'),
            h('div', { className: 'row' },
              h(HubField, { label: '名称' }, h('input', { type: 'text', value: chDraft.name, placeholder: '例如：主渠道', onChange: (e) => setChDraft({ ...chDraft, name: e.target.value }) })),
              h(HubField, { label: '协议' }, h('select', { value: chDraft.protocol, onChange: (e) => setChDraft({ ...chDraft, protocol: e.target.value }) }, protocols.map((p) => h('option', { key: p.v, value: p.v }, p.n)))),
              h(HubField, { label: 'Base URL' }, h('input', { type: 'text', value: chDraft.base_url, placeholder: 'https://…/v1', style: { minWidth: 260 }, onChange: (e) => setChDraft({ ...chDraft, base_url: e.target.value }) }))),
            h('div', { className: 'row', style: { marginTop: 10 } },
              h(HubField, { label: chDraft.id ? 'API Key（留空 = 不修改）' : 'API Key' }, h('input', { type: 'password', autoComplete: 'new-password', value: chDraft.api_key, placeholder: chDraft.id ? '保持原密钥不变' : '加密保存，不回显', onChange: (e) => setChDraft({ ...chDraft, api_key: e.target.value }) })),
              h(HubField, { label: '优先级（小者优先）' }, h('input', { type: 'number', value: chDraft.priority, style: { width: 100, minWidth: 0 }, onChange: (e) => setChDraft({ ...chDraft, priority: e.target.value }) })),
              h(HubField, { label: '备注' }, h('input', { type: 'text', value: chDraft.note ?? '', placeholder: '可选', onChange: (e) => setChDraft({ ...chDraft, note: e.target.value }) })),
              h('label', { className: 'chk' }, h('input', { type: 'checkbox', checked: chDraft.enabled !== false, onChange: (e) => setChDraft({ ...chDraft, enabled: e.target.checked }) }), '启用'),
              h('div', { className: 'grow' }),
              h('button', { type: 'button', className: 'btn pri', disabled: busy || !chDraft.name || !chDraft.base_url, onClick: submitChannel }, h(HubIco, { name: 'check', size: 14 }), busy ? '保存中…' : '保存渠道'),
              h('button', { type: 'button', className: 'btn ghost', onClick: () => setChDraft(null) }, '取消')));
        }
        const empty = h('div', { className: 'hb-empty' }, h('div', { className: 'hb-empty-ico' }, h(HubIco, { name: 'server', size: 21 })), h('b', null, '还没有渠道'), h('span', null, '添加一个上游渠道并填入 API Key，就能在模型池里映射模型。'));
        body = h('div', null,
          h('div', { className: 'hb-toolbar' },
            h('div', { className: 'hb-toolbar-note' }, h(HubIco, { name: 'shield', size: 14 }), `${channels.length} 条渠道 · ${enabledChannels} 条启用 · 密钥加密存 apihub，仅显示指纹`),
            h('button', { type: 'button', className: 'btn pri', onClick: () => setChDraft({ name: '', protocol: 'openai-chat', base_url: '', api_key: '', priority: 100, enabled: true, note: '' }) }, h(HubIco, { name: 'plus', size: 14 }), '新增渠道')),
          draftBox,
          channels.length ? h('div', { className: 'hb-table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, '名称'), h('th', null, '协议'), h('th', null, 'Base URL'), h('th', null, '密钥指纹'), h('th', null, '优先级'), h('th', null, '状态'), h('th', { style: { textAlign: 'right' } }, '操作'))),
            h('tbody', null, rows))) : empty);
      } else if (tab === 'models') {
        const rows = models.map((m) => {
          const rgb = hubProtocolRgb(m.channel_protocol);
          return h('tr', { key: m.id },
            h('td', null, h('div', { className: 'hb-cell-main', style: { '--hb-rgb': rgb } },
              h('span', { className: 'hb-cell-ico' }, h(HubIco, { name: 'cube', size: 16 })),
              h('div', { style: { minWidth: 0 } }, h('div', { className: 'hb-cell-name' }, m.display_name || m.model_id), m.display_name ? h('div', { className: 'hb-cell-note' }, `显示名 · #${m.id}`) : null))),
            h('td', null, h('div', { className: 'hb-cell-code', title: m.model_id }, h('code', null, m.model_id))),
            h('td', null, m.channel_name || channels.find((c) => c.id === m.channel_id)?.name || String(m.channel_id ?? '—')),
            h('td', null, h('span', { className: 'hb-pill violet' }, m.channel_protocol || '—')),
            h('td', { title: m.context_len != null ? String(m.context_len) : '', style: { fontVariantNumeric: 'tabular-nums' } }, m.context_len ? hubCompact(m.context_len) : '—'),
            h('td', null, m.enabled ? h('span', { className: 'hb-pill ok' }, h('i', { className: 'hb-dot' }), '可用') : h('span', { className: 'hb-pill' }, h('i', { className: 'hb-dot' }), '停用')),
            h('td', null, h('div', { className: 'hb-row-actions' },
              h('button', { type: 'button', className: 'btn', onClick: () => setMdDraft({ ...m, display_name: m.display_name || '', enabled: m.enabled !== false }) }, h(HubIco, { name: 'edit', size: 13 }), '编辑'),
              h('button', { type: 'button', className: 'btn danger', disabled: busy, onClick: () => act('model-delete', { id: m.id }, '模型已删除') }, h(HubIco, { name: 'trash', size: 13 }), '删除'))));
        });
        let draftBox = null;
        if (mdDraft) {
          draftBox = h('div', { className: 'hb-form' },
            h('div', { className: 'hb-form-head' }, h(HubIco, { name: mdDraft.id ? 'edit' : 'plus', size: 15 }), mdDraft.id ? `编辑模型 #${mdDraft.id}` : '新增模型映射'),
            h('div', { className: 'row' },
              h(HubField, { label: '所属渠道' }, h('select', { value: mdDraft.channel_id, onChange: (e) => setMdDraft({ ...mdDraft, channel_id: e.target.value }) }, channels.map((c) => h('option', { key: c.id, value: c.id }, c.name)))),
              h(HubField, { label: '上游 model_id' }, h('input', { type: 'text', value: mdDraft.model_id, placeholder: '上游接口的模型名', onChange: (e) => setMdDraft({ ...mdDraft, model_id: e.target.value }) })),
              h(HubField, { label: '显示名（留空 = 同 model_id）' }, h('input', { type: 'text', value: mdDraft.display_name, placeholder: '在派塔台里显示的名字', onChange: (e) => setMdDraft({ ...mdDraft, display_name: e.target.value }) })),
              h(HubField, { label: '上下文长度（tokens）' }, h('input', { type: 'number', value: mdDraft.context_len, style: { width: 120, minWidth: 0 }, onChange: (e) => setMdDraft({ ...mdDraft, context_len: e.target.value }) })),
              h('label', { className: 'chk' }, h('input', { type: 'checkbox', checked: mdDraft.enabled !== false, onChange: (e) => setMdDraft({ ...mdDraft, enabled: e.target.checked }) }), '启用'),
              h('div', { className: 'grow' }),
              h('button', { type: 'button', className: 'btn pri', disabled: busy || !mdDraft.channel_id || !mdDraft.model_id, onClick: submitModel }, h(HubIco, { name: 'check', size: 14 }), busy ? '保存中…' : '保存模型'),
              h('button', { type: 'button', className: 'btn ghost', onClick: () => setMdDraft(null) }, '取消')));
        }
        const empty = h('div', { className: 'hb-empty' }, h('div', { className: 'hb-empty-ico' }, h(HubIco, { name: 'cube', size: 21 })), h('b', null, '还没有模型映射'), h('span', null, '先添加渠道，再把上游模型名映射为派塔台可勾选的模型。'));
        body = h('div', null,
          h('div', { className: 'hb-toolbar' },
            h('div', { className: 'hb-toolbar-note' }, h(HubIco, { name: 'layers', size: 14 }), `${models.length} 条模型映射 · ${models.filter((m) => m.enabled).length} 条启用 · 勾选后分配到席位`),
            h('button', { type: 'button', className: 'btn pri', disabled: !channels.length, title: channels.length ? '新增模型映射' : '请先添加渠道', onClick: () => setMdDraft({ channel_id: channels[0]?.id ?? 0, model_id: '', display_name: '', context_len: 0, enabled: true }) }, h(HubIco, { name: 'plus', size: 14 }), '新增模型')),
          draftBox,
          models.length ? h('div', { className: 'hb-table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, '显示名'), h('th', null, '上游 model_id'), h('th', null, '渠道'), h('th', null, '协议'), h('th', null, '上下文'), h('th', null, '状态'), h('th', { style: { textAlign: 'right' } }, '操作'))),
            h('tbody', null, rows))) : empty);
      } else if (tab === 'seats') {
        body = h('div', null,
          h('div', { className: 'hb-panel' },
            h('div', { className: 'hb-panel-head', style: { marginBottom: 0 } },
              h('div', { className: 'hb-panel-ico' }, h(HubIco, { name: 'sliders', size: 19 })),
              h('div', { className: 'grow' },
                h('div', { className: 'hb-panel-title' }, '席位令牌与模型分配'),
                h('div', { className: 'hb-panel-sub' }, '两个枢纽席位使用 apihub 已有令牌；勾选模型、选默认与思维档位后先「保存分配」，再到「同步与记录」点「应用并同步席位」写入 apihub 的可用模型 ACL 与默认模型。思维档位来自模型元数据；不改各家 CLI 配置。')))),
          seats.length ? seats.map((seat) => h(HubSeatEditor, { key: seat.key, seat, models, effortChoices: snap.effortChoices, onSaved: () => load({ quiet: true }) }))
            : h('div', { className: 'hb-empty' }, h('div', { className: 'hb-empty-ico' }, h(HubIco, { name: 'users', size: 21 })), h('b', null, '还没有席位分配数据'), h('span', null, 'apihub 管理接口就绪后会自动载入枢纽席位。')),
          h('div', { className: 'hb-seat direct', style: { '--hb-rgb': HUB_SEAT_META.mcode.rgb } },
            h('div', { className: 'hb-seat-head' },
              h(HubSeatLogo, { cli: 'mcode', size: 20 }),
              h('div', { style: { minWidth: 0 } },
                h('div', { className: 'hb-seat-title' }, mcode.label || HUB_SEAT_META.mcode.name),
                h('div', { className: 'hb-seat-desc' }, mcode.note || HUB_SEAT_META.mcode.role)),
              h('div', { className: 'hb-seat-badges' }, h('span', { className: 'hb-pill blue' }, h(HubIco, { name: 'bolt', size: 12 }), '直连 MiniMax 官方'))),
            h('div', { className: 'hb-model-grid' },
              (Array.isArray(mcode.models) && mcode.models.length ? mcode.models : ['由 MiniMax Code 官方管理']).map((name) => h('span', { key: name, className: 'hb-chk', style: { cursor: 'default' } }, h(HubIco, { name: 'cube', size: 13 }), name))),
            h('div', { className: 'hb-seat-desc' }, 'MiniMax Code 不经过模型枢纽，也不使用上面的席位令牌；这里只展示它自己管理的官方模型。')));
      } else if (tab === 'invite') {
        const INVITE_URL = 'https://vectide.cn/purchase.html?ref=2R3MANCZ';
        const INVITE_CODE = '2R3MANCZ';
        const copyInvite = (value, label) => {
          copyText(value).then((ok) => setNotice(ok ? `已复制${label}` : `复制${label}失败`));
        };
        body = h('div', null,
          h('div', { className: 'hb-panel' },
            h('div', { className: 'hb-panel-head' },
              h('div', { className: 'hb-panel-ico' }, h(HubIco, { name: 'gift', size: 19 })),
              h('div', { className: 'grow' },
                h('div', { className: 'hb-panel-title' }, '邀请好友 · 得通用重置卡'),
                h('div', { className: 'hb-panel-sub' }, '向量潮汐邀请计划 · 好友首购正式月卡及以上，你秒得 1 张通用重置卡 + ¥10 余额')),
              h('a', { className: 'btn pri', href: INVITE_URL, target: '_blank', rel: 'noopener noreferrer' }, h(HubIco, { name: 'arrow-right', size: 14 }), '打开邀请页')),
            h('div', { className: 'hb-inv' },
              h('div', { className: 'hb-inv-main' },
                h('p', { className: 'hb-inv-lead' }, '好友通过你的邀请链接注册，享 ', h('b', null, '¥9.9 体验升级 10 天 + ¥15 正式券'), '；好友首购正式月卡及以上，你秒得 ', h('b', null, '1 张通用重置卡 + ¥10 站内余额'), '。'),
                h('div', { className: 'hb-inv-field' },
                  h('div', { className: 'hb-inv-k' }, '邀请链接'),
                  h('div', { className: 'hb-inv-row' },
                    h('code', { className: 'hb-inv-url' }, INVITE_URL),
                    h('button', { type: 'button', className: 'btn', onClick: () => copyInvite(INVITE_URL, '邀请链接') }, h(HubIco, { name: 'check', size: 13 }), '复制链接'))),
                h('div', { className: 'hb-inv-field' },
                  h('div', { className: 'hb-inv-k' }, '邀请码'),
                  h('div', { className: 'hb-inv-row' },
                    h('code', { className: 'hb-inv-code' }, INVITE_CODE),
                    h('button', { type: 'button', className: 'btn', onClick: () => copyInvite(INVITE_CODE, '邀请码') }, h(HubIco, { name: 'check', size: 13 }), '复制邀请码'))),
                h('p', { className: 'hb-inv-note' }, '通过链接进入会自动归因（有效期 60 天）；好友首次下单前仍可补填邀请码。重置卡可用于任意活跃的正式 CodingPlan 套餐，一键清零当前 5 小时窗口与本周已用额度。')),
              h('div', { className: 'hb-inv-qr' },
                h('div', { className: 'hb-inv-qrbox', 'aria-label': '邀请链接二维码' },
                  h('svg', { viewBox: '0 0 35 35', width: 180, height: 180, shapeRendering: 'crispEdges' },
                    h('path', { fill: '#ffffff', d: 'M0 0h35v35H0z' }),
                    h('path', { stroke: '#000000', d: 'M1 1.5h7m1 0h1m3 0h2m1 0h2m6 0h1m2 0h7M1 2.5h1m5 0h1m2 0h1m1 0h1m1 0h2m3 0h2m6 0h1m5 0h1M1 3.5h1m1 0h3m1 0h1m2 0h2m1 0h1m1 0h5m1 0h4m2 0h1m1 0h3m1 0h1M1 4.5h1m1 0h3m1 0h1m1 0h2m1 0h1m4 0h2m3 0h2m3 0h1m1 0h3m1 0h1M1 5.5h1m1 0h3m1 0h1m1 0h2m1 0h3m2 0h1m2 0h1m4 0h1m1 0h1m1 0h3m1 0h1M1 6.5h1m5 0h1m1 0h1m1 0h4m1 0h1m1 0h2m1 0h1m1 0h2m2 0h1m5 0h1M1 7.5h7m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h7M9 8.5h1m3 0h1m4 0h1m1 0h4m1 0h1M1 9.5h1m3 0h1m1 0h4m5 0h1m1 0h1m3 0h9m2 0h1M2 10.5h5m1 0h1m1 0h2m1 0h1m1 0h5m2 0h1m1 0h1m1 0h1m3 0h2M1 11.5h2m1 0h1m1 0h3m1 0h2m1 0h5m1 0h1m4 0h1m5 0h1m1 0h1M1 12.5h1m1 0h3m2 0h1m2 0h1m1 0h2m8 0h3m6 0h2M2 13.5h2m1 0h1m1 0h2m1 0h2m1 0h2m1 0h2m2 0h1m2 0h1m3 0h1m2 0h1M3 14.5h2m3 0h2m4 0h2m3 0h3m3 0h1m2 0h1m2 0h1M6 15.5h2m1 0h1m1 0h2m1 0h3m4 0h2m1 0h9M1 16.5h6m1 0h2m1 0h2m2 0h5m2 0h1m1 0h6M1 17.5h1m1 0h1m1 0h1m1 0h6m1 0h2m2 0h1m1 0h1m1 0h1m4 0h1m1 0h1m2 0h1M10 18.5h2m2 0h3m2 0h1m4 0h1m5 0h2M2 19.5h2m3 0h1m1 0h1m1 0h1m2 0h3m1 0h1m2 0h6m1 0h1m1 0h1M1 20.5h1m1 0h3m2 0h3m4 0h2m1 0h5m3 0h1m1 0h1M2 21.5h2m1 0h1m1 0h1m2 0h1m1 0h2m5 0h1m1 0h1m3 0h3m1 0h2M1 22.5h3m2 0h1m2 0h1m2 0h4m1 0h2m1 0h1m1 0h3m2 0h1m2 0h3M5 23.5h4m1 0h5m2 0h2m1 0h1m3 0h3m2 0h1m2 0h1M5 24.5h1m3 0h1m1 0h1m1 0h1m4 0h1m1 0h4m1 0h1m1 0h1m4 0h1M1 25.5h2m1 0h4m2 0h2m1 0h1m1 0h2m1 0h1m2 0h3m1 0h5m3 0h1M9 26.5h2m1 0h2m2 0h4m1 0h2m2 0h1m3 0h1m1 0h2M1 27.5h7m1 0h1m1 0h1m2 0h1m1 0h1m2 0h1m5 0h1m1 0h1m1 0h2m1 0h1M1 28.5h1m5 0h1m3 0h1m3 0h1m1 0h1m2 0h2m1 0h1m1 0h1m3 0h1m2 0h1M1 29.5h1m1 0h3m1 0h1m1 0h1m2 0h2m1 0h1m1 0h1m5 0h1m1 0h6M1 30.5h1m1 0h3m1 0h1m2 0h1m1 0h1m2 0h1m3 0h3m2 0h2m1 0h6M1 31.5h1m1 0h3m1 0h1m2 0h2m3 0h2m1 0h1m2 0h1m1 0h1m3 0h5M1 32.5h1m5 0h1m2 0h2m3 0h5m2 0h1m1 0h2m4 0h1M1 33.5h7m1 0h2m3 0h1m2 0h2m1 0h4m6 0h1m2 0h1' }))),
                h('div', { className: 'hb-inv-qrcap' }, '扫码直达邀请页')))));
      } else {
        let reportBox = null;
        if (applyReport) {
          const rs = Array.isArray(applyReport.seats) ? applyReport.seats : [];
          const sync = Array.isArray(applyReport.sync) ? applyReport.sync : [];
          reportBox = h('div', { className: 'hb-report' },
            h('div', { className: 'hb-report-title' }, h(HubIco, { name: 'check-circle', size: 14 }), '上次同步报告'),
            rs.length || sync.length ? h('div', { className: 'hb-report-grid' },
              rs.map((s) => {
                const name = HUB_SEAT_META[s.seat]?.name ?? s.seat;
                const ok = s.ok !== false;
                return h('div', { key: `ap-${s.seat}`, className: 'hb-report-row' },
                  h('span', { className: ok ? 'ok' : 'fail', style: { display: 'inline-flex', alignItems: 'center', gap: 5 } },
                    h(HubIco, { name: ok ? 'check-circle' : 'alert', size: 13 }),
                    ok ? `${name} · ${s.allowed ?? '—'} 个模型 · 默认 ${s.defaultModel ?? '—'}` : `${name}：${s.error ?? '失败'}`));
              })) : h('div', { className: 'muted' }, '同步已完成，但上游未返回逐席详情。'));
        }
        const recent = Array.isArray(usage?.recent) ? usage.recent : [];
        let recentBox;
        if (!usageReady) {
          recentBox = h('div', { className: 'hb-empty' }, h('div', { className: 'hb-empty-ico' }, h(HubIco, { name: 'clock', size: 21 })), h('b', null, '最近请求等待管理接口'), h('span', null, gateway.error || admin.error || '恢复后每 8 秒自动刷新。'));
        } else if (!recent.length) {
          recentBox = h('div', { className: 'hb-empty' }, h('div', { className: 'hb-empty-ico' }, h(HubIco, { name: 'clock', size: 21 })), h('b', null, '还没有请求记录'), h('span', null, '从任一枢纽席位发起对话后，这里会显示时间、模型、状态码、耗时与 token。'));
        } else {
          const urows = recent.slice(0, 20).map((r, i) => {
            const meta = hubMetaForAgent(r.agent_name);
            const cls = r.status >= 200 && r.status < 300 ? 'ok' : (r.status >= 300 && r.status < 400 ? 'mid' : 'bad');
            const err = String(r.err_msg || '');
            return h('tr', { key: i },
              h('td', null, h('span', { className: 'hb-recent-time', title: String(r.ts || '') }, hubShortTime(r.ts))),
              h('td', null, h('span', { className: 'hb-recent-seat' }, meta ? h(HubSeatLogo, { cli: meta.key, size: 12 }) : null, meta ? meta.name : (r.agent_name || '—'))),
              h('td', null, h('div', { className: 'hb-cell-code', title: r.model_name || '' }, h('code', null, r.model_name || '—'))),
              h('td', null, h('span', { className: `hb-status-pill ${cls}` }, String(r.status ?? '—'))),
              h('td', { title: `输入 ${r.prompt_tk ?? 0} · 输出 ${r.completion_tk ?? 0}`, style: { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, `↑${hubCompact(r.prompt_tk ?? 0)} ↓${hubCompact(r.completion_tk ?? 0)}`),
              h('td', { style: { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, hubLatency(r.latency_ms)),
              h('td', { title: err, style: { maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: err ? '#fda4af' : 'var(--hb-mut)' } }, err ? err.slice(0, 120) : '—'));
          });
          recentBox = h('div', { className: 'hb-table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, '时间'), h('th', null, '席位'), h('th', null, '模型'), h('th', null, '状态'), h('th', null, 'Tokens 输入 / 输出'), h('th', null, '耗时'), h('th', null, '错误信息'))),
            h('tbody', null, urows)));
        }
        body = h('div', null,
          h('div', { className: 'hb-panel' },
            h('div', { className: 'hb-sync-hero' },
              h('div', { className: 'hb-sync-ico' }, h(HubIco, { name: 'sync', size: 23 })),
              h('div', { className: 'grow' },
                h('div', { className: 'hb-sync-title' }, '应用并同步席位'),
                h('div', { className: 'hb-sync-sub' }, '按「席位分配」把可用模型 ACL 与默认模型写入 apihub（沿用席位已有令牌）；不改各家 CLI 配置。MiniMax Code 直连，不会被改动。')),
              h('button', { type: 'button', className: 'btn pri lg', disabled: busy || !seats.length, onClick: applyAll }, h(HubIco, { name: 'sync', size: 15 }), busy ? '同步中…' : '应用并同步席位')),
            reportBox),
          h('div', { className: 'hb-panel' },
            h('div', { className: 'hb-panel-head' },
              h('div', { className: 'hb-panel-ico' }, h(HubIco, { name: 'clock', size: 19 })),
              h('div', { className: 'grow' },
                h('div', { className: 'hb-panel-title' }, '最近请求'),
                h('div', { className: 'hb-panel-sub' }, 'apihub 最近最多 100 条 · 这里显示最近 20 条 · 时间按网关原始记录展示')),
              recent.length ? h('span', { className: 'hb-pill blue' }, h(HubIco, { name: 'activity', size: 12 }), `最近 ${recent.length} 条样本`) : null),
            recentBox));
      }

      return h('div', { className: 'ap-hub' },
        h('style', null, HUB_CSS),
        h('div', { className: 'hb-wrap' },
          hero,
          alerts,
          metrics,
          tabsBar,
          body));
    }

    /* ---------- 设备授权（2027-01-01）：侧栏「设备授权」面板 ----------
       看「谁被授权了、谁在申请、随时吊销」。数据来自 /dsh-ai-panel/auth/devices（仅内网可读）；
       外网打开时面板只显示「需内网管理」，不影响面板其他功能。 */
    const AUTH_PANEL_CSS = `
.ap-auth{--ax-ink:var(--dsw-text-primary,#ededed);--ax-sec:var(--dsw-text-secondary,#a1a1a6);--ax-mut:var(--dsw-text-muted,#8e8e93);--ax-line:var(--dsw-border,rgba(237,237,237,.08));--ax-line2:rgba(237,237,237,.14);--ax-acc:#e0a83c;--ax-good:#4cc38a;--ax-bad:#f07075;position:relative;height:100%;max-height:100vh;min-height:0;box-sizing:border-box;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:0 28px 64px;color:var(--ax-ink);font-size:13px;line-height:1.55;background:var(--dsw-bg,#141415)}
.ap-auth *{box-sizing:border-box}
.ap-auth .ax-wrap{max-width:980px;margin:0 auto;padding-top:24px}
.ap-auth h1{font-size:22px;margin:0 0 4px;font-weight:600}
.ap-auth .ax-sub{color:var(--ax-mut);font-size:12px;margin:0 0 16px;line-height:1.6}
.ap-auth .ax-card{border:1px solid var(--ax-line);border-radius:12px;background:#19191b;padding:14px 16px;margin:0 0 12px}
.ap-auth .ax-card h2{font-size:13px;font-weight:600;margin:0 0 2px}
.ap-auth .ax-card .ax-hint{color:var(--ax-mut);font-size:11.5px;margin:0 0 10px;line-height:1.6}
.ap-auth .ax-row{display:flex;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--ax-line);border-radius:10px;background:#1f1f22;margin:8px 0;flex-wrap:wrap}
.ap-auth .ax-row .ax-meta{flex:1;min-width:160px}
.ap-auth .ax-row .ax-name{font-size:13px;font-weight:600;word-break:break-all}
.ap-auth .ax-row .ax-name .ax-code{font-family:ui-monospace,Consolas,monospace;color:var(--ax-acc);letter-spacing:.08em;margin-left:6px}
.ap-auth .ax-row .ax-info{font-size:11px;color:var(--ax-mut);line-height:1.6;word-break:break-all;margin-top:2px}
.ap-auth .ax-row .ax-acts{display:flex;gap:6px;flex:0 0 auto}
.ap-auth .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 12px;border-radius:8px;border:1px solid var(--ax-line2);background:#19191b;color:var(--ax-ink);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.ap-auth .btn:hover:not(:disabled){background:#232325}
.ap-auth .btn.pri{background:var(--ax-acc);border-color:var(--ax-acc);color:#141415;font-weight:500}
.ap-auth .btn.danger{color:var(--ax-bad);border-color:rgba(240,112,117,.32);background:transparent}
.ap-auth .btn.danger:hover:not(:disabled){background:rgba(240,112,117,.12)}
.ap-auth .btn:disabled{opacity:.45;cursor:default}
.ap-auth .ax-empty{font-size:12px;color:var(--ax-mut);padding:8px 2px}
.ap-auth .ax-msg{font-size:12px;border-radius:8px;padding:8px 10px;margin:0 0 10px;line-height:1.6}
.ap-auth .ax-msg.err{background:rgba(229,72,77,.1);border:1px solid rgba(229,72,77,.35);color:#f0a3a6}
.ap-auth .ax-msg.ok{background:rgba(76,195,138,.08);border:1px solid rgba(76,195,138,.35);color:#9fe3bf}
.ap-auth .ax-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:0 0 12px}
.ap-auth .ax-metric{border:1px solid var(--ax-line);border-radius:12px;background:#19191b;padding:12px 14px}
.ap-auth .ax-metric .k{font-size:11.5px;color:var(--ax-mut)}
.ap-auth .ax-metric .v{font-size:24px;font-weight:500;margin-top:4px;font-variant-numeric:tabular-nums}
.ap-auth .ax-metric .v small{font-size:12px;color:var(--ax-mut);font-weight:400;margin-left:4px}
.ap-auth .ax-metric .s{font-size:11px;color:var(--ax-mut);margin-top:2px}
.ap-auth .ax-badge{display:inline-block;padding:0 5px;border-radius:4px;font-size:11px;background:rgba(224,168,60,.12);color:var(--ax-acc);border:1px solid rgba(224,168,60,.35);margin-left:6px}
@media (max-width:850px){.ap-auth{padding:0 14px 48px}.ax-metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.ap-auth .ax-row .ax-acts{flex:1 1 100%;justify-content:flex-end}}
`;

    function AuthIcon({ size = 16 } = {}) {
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true, style: { display: 'block', pointerEvents: 'none' } },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('path', { d: 'M12 3 4 6v6c0 4.5 3.4 7.8 8 9 4.6-1.2 8-4.5 8-9V6l-8-3z' }),
          h('path', { d: 'M9 12l2 2 4-4' })));
    }

    function AuthPanel() {
      const [data, setData] = React.useState(null);
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState('');
      const [loading, setLoading] = React.useState(true);

      const load = React.useCallback(async (quiet) => {
        if (!quiet) setLoading(true);
        try {
          const res = await fetch('/dsh-ai-panel/auth/devices', { credentials: 'same-origin' });
          const d = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
          if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
          setData(d); setError('');
        } catch (e) { setError(String(e?.message ?? e)); }
        finally { if (!quiet) setLoading(false); }
      }, []);
      React.useEffect(() => {
        load(false);
        const timer = setInterval(() => { if (!document.hidden) load(true); }, 5000);
        const onVis = () => { if (!document.hidden) load(true); };
        document.addEventListener('visibilitychange', onVis);
        return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
      }, [load]);

      const act = async (sub, body, okMsg) => {
        setBusy(sub + ':' + (body.code || body.id || '')); setError(''); setNotice('');
        try {
          const res = await fetch('/dsh-ai-panel/auth/devices/' + sub, {
            method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
          });
          const d = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
          if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
          setNotice(okMsg || '已操作');
          await load(true);
        } catch (e) { setError(String(e?.message ?? e)); }
        finally { setBusy(''); }
      };

      const fmt = (ms) => { if (!ms) return '—'; try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); } catch { return String(ms); } };
      const devices = data?.devices ?? [];
      const pending = data?.pending ?? [];
      const lanDenied = data && data.lan === false;

      const head = h('div', null,
        h('h1', null, '设备授权'),
        h('p', { className: 'ax-sub' }, '这里是「谁能访问派塔台」的名单：待批准的申请（同意才放行）、已授权设备（可随时吊销，吊销后那台设备立刻进不来）。授权与吊销只在内网可操作（本机 127.0.0.1 或局域网）；外网不能批准。'));

      const msg = error
        ? h('div', { className: 'ax-msg err', role: 'alert' }, error)
        : (notice ? h('div', { className: 'ax-msg ok', role: 'status' }, notice) : null);

      const metrics = h('div', { className: 'ax-metrics' },
        h('div', { className: 'ax-metric' }, h('div', { className: 'k' }, '待批准'), h('div', { className: 'v' }, String(pending.length), h('small', null, '台')),
          h('div', { className: 's' }, pending.length ? '点「批准」放行' : '没有新的申请')),
        h('div', { className: 'ax-metric' }, h('div', { className: 'k' }, '已授权'), h('div', { className: 'v' }, String(devices.length), h('small', null, '台')),
          h('div', { className: 's' }, '可随时吊销')),
        h('div', { className: 'ax-metric' }, h('div', { className: 'k' }, '最近使用'), h('div', { className: 'v', style: { fontSize: 15, fontWeight: 500 } },
          devices.length ? fmt(Math.max(...devices.map((d) => d.lastSeenAt || 0))) : '—'),
          h('div', { className: 's' }, '最后活跃时间')));

      const pendingCard = h('div', { className: 'ax-card' },
        h('h2', null, '待批准的申请'),
        h('p', { className: 'ax-hint' }, '新设备第一次访问时会在登录页点「申请授权」拿到授权码，在这里看到后点「批准」，那台设备就能输 Token 登录了。15 分钟没批准会自动过期。'),
        pending.length === 0
          ? h('div', { className: 'ax-empty' }, '没有待批准的申请')
          : pending.map((item) => h('div', { className: 'ax-row', key: item.id },
            h('div', { className: 'ax-meta' },
              h('div', { className: 'ax-name' }, item.name || '设备', h('span', { className: 'ax-code' }, item.code || '')),
              h('div', { className: 'ax-info' }, '申请 ' + fmt(item.createdAt) + ' · IP ' + (item.ip || '—') + (item.ua ? ' · ' + item.ua : ''))),
            h('div', { className: 'ax-acts' },
              h('button', { type: 'button', className: 'btn pri', disabled: busy === 'approve:' + item.code || busy === 'approve:' + item.id,
                onClick: () => act('approve', { code: item.code }, '已批准 ' + (item.name || '设备') + '，它现在可以登录了') }, busy === 'approve:' + item.code ? '批准中…' : '批准'),
              h('button', { type: 'button', className: 'btn danger', disabled: busy === 'reject:' + item.code,
                onClick: () => act('reject', { code: item.code }, '已拒绝') }, '拒绝')))));

      const devicesCard = h('div', { className: 'ax-card' },
        h('h2', null, '已授权设备'),
        h('p', { className: 'ax-hint' }, '临时给谁授权（比如外网的手机），用完点「吊销」；吊销后那台设备的登录立刻失效，再访问要重新申请授权。'),
        devices.length === 0
          ? h('div', { className: 'ax-empty' }, '还没有授权任何设备')
          : devices.map((item) => h('div', { className: 'ax-row', key: item.id },
            h('div', { className: 'ax-meta' },
              h('div', { className: 'ax-name' }, item.name || '设备'),
              h('div', { className: 'ax-info' }, '授权 ' + fmt(item.approvedAt) + ' · 最后使用 ' + fmt(item.lastSeenAt) + ' · IP ' + (item.lastIp || item.ip || '—') + (item.ua ? ' · ' + item.ua : ''))),
            h('div', { className: 'ax-acts' },
              h('button', { type: 'button', className: 'btn danger', disabled: busy === 'revoke:' + item.id,
                onClick: () => act('revoke', { id: item.id }, '已吊销 ' + (item.name || '设备') + '，它现在进不来了') }, busy === 'revoke:' + item.id ? '吊销中…' : '吊销')))));

      if (lanDenied) {
        return h('div', { className: 'ap-auth' },
          h('style', null, AUTH_PANEL_CSS),
          h('div', { className: 'ax-wrap' },
            h('h1', null, '设备授权'),
            h('div', { className: 'ax-card' },
              h('p', { className: 'ax-hint', style: { margin: 0 } }, '设备授权只能在内网（或本机）操作，外网访问此页不能授权。'))));
      }

      return h('div', { className: 'ap-auth' },
        h('style', null, AUTH_PANEL_CSS),
        h('div', { className: 'ax-wrap' },
          head,
          msg,
          metrics,
          pendingCard,
          devicesCard,
          loading && !data ? h('div', { className: 'ax-empty' }, '正在读取设备名单…') : null));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 画在面板之外的东西（侧栏状态点、谁在飞浮标）必须有不随面板消失的样式
        ensureGlobalCss()
        // 右下角的「谁在飞」浮标：跟插件同生命周期（disable 时不留下孤儿节点）。
        // ctx.effect 是 Cordis 内核能力，不是服务；真机上按理都在，这里仍做一层防御，
        // 免得将来某版客户端容器少了它就带崩整个 apply（所有面板一起注册失败）。
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => {
            BUSY_HUD.start()
            return () => BUSY_HUD.stop()
          })
        } else {
          BUSY_HUD.start()
        }
        const entries = [
          { id: 'ai-claude', label: 'Claude', icon: ClaudeIcon, panel: ClaudePanel, updateCli: 'claude' },
          { id: 'ai-codex', label: 'Codex', icon: CodexIcon, panel: CodexPanel, updateCli: 'codex' },
          { id: 'ai-pi', label: 'Pi', icon: PiIcon, panel: PiPanel, updateCli: 'pi' },
          { id: 'ai-opencode', label: 'OpenCode', icon: OpenCodeIcon, panel: OpenCodePanel, updateCli: 'opencode' },
          { id: 'ai-kimi', label: 'Kimi Code', icon: KimiIcon, panel: KimiPanel, updateCli: 'kimi' },
          { id: 'ai-mcode', label: 'MiniMax Code', icon: McodeIcon, panel: McodePanel, updateCli: 'mcode' },
          { id: 'ai-hub', label: '模型枢纽', icon: HubIcon, panel: HubPanel },
          { id: 'ai-auth', label: '设备授权', icon: AuthIcon, panel: AuthPanel },
        ];
        for (const entry of entries) {
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist', id: entry.id, order: 60, label: entry.label,
          }, entry.icon));
          if (entry.updateCli) {
            // 同 id 的行尾内容：有新版时宿主把它排在标题后面（窄栏显示在图标右上角）。
            const UpgradeTrailingFor = (props) => h(UpgradeTrailing, { ...props, cli: entry.updateCli });
            ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
              name: 'sidebar.panellist.trailing', id: entry.id, order: 60,
            }, UpgradeTrailingFor));
          }
          // `main` is a KEYED slot: the layout resolves a panel by
          // `entry.options.key`, so the id must be passed as `key` — with
          // `id` alone, layout.selectPanel() throws "not registered" on click.
          ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main', key: entry.id, order: 60,
          }, entry.panel));
        }
      },
    };
  },
});
