/**
 * 派塔台 · 电脑端会话/设置的服务端持久化（所有席位通用）。
 *
 * 背景（2026-12-28）：面板的桌面会话原本只写在浏览器 localStorage 里
 * （`dsh-ai-panel:<cli>`），换浏览器 / 清缓存 / 换访问地址（localStorage 按
 * origin 隔离）就全丢，模型、权限、思考深度也一起回默认。
 * 这里在服务端存一份按席位归档的镜像（非飞书共享线程；飞书线程走
 * feishu-im.js 的 ai-panel-threads.json），页面重新打开时用「本地优先、
 * 服务端补齐」的方式恢复 —— 本地空白就整份采用服务端，本地有内容就按消息
 * id「只前进不倒退」合并。
 *
 * 数据文件：<feishuHome>/ai-panel-desktop.json
 */
import fs from 'node:fs'
import path from 'node:path'

/** 面板上所有有对话存储的席位（与 client.js 的 STORES 对应）。 */
export const DESKTOP_SEATS = Object.freeze(['claude', 'codex', 'pi', 'opencode', 'kimi', 'mcode'])

const MAX_THREADS = 24
const MAX_MESSAGES = 200
const MAX_TEXT = 200000
const MAX_IMAGES_PER_THREAD = 2_500_000 // 字符预算（base64 dataURL 很长，防止文件失控）

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value), 'utf8')
  try { fs.chmodSync(temp, 0o600) } catch { /* Windows 无 POSIX 位 */ }
  try {
    fs.renameSync(temp, file)
  } catch {
    try { fs.unlinkSync(file) } catch { /* 不存在 */ }
    fs.renameSync(temp, file)
  }
  try { fs.chmodSync(file, 0o600) } catch { /* Windows */ }
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

const clone = (value) => JSON.parse(JSON.stringify(value))
const clip = (value, limit) => {
  const text = String(value ?? '')
  return text.length > limit ? `${text.slice(0, limit)}\n…（已截断 ${text.length - limit} 字符）` : text
}
const longer = (a, b) => (String(b ?? '').length >= String(a ?? '').length ? (b ?? '') : (a ?? ''))
const longerArray = (a, b) => {
  const left = Array.isArray(a) ? a : []
  const right = Array.isArray(b) ? b : []
  return right.length >= left.length ? right : left
}
/**
 * 完全相同的消息只留第一条。
 * 老版本用例 legacy id（按 index 生成）把同一段答复在多次重传中重复存了十几遍：
 * 实测 claude 线程 200 条里 126 条是重复，JSON 3.8MB → 去重后 0.29MB。
 * 不改变顺序、不合并不同内容；只删「角色 / 时间 / 正文 / 思考 / 工具」全等的那几条。
 * ★ 2026-12-30：legacy/hc 这两类「导入生成」的 id 不看时间与下标 —— 它们的 ts 是
 *   上传时的 Date.now()，同一段对话每次上传都不一样，按 ts 去重永远删不掉。
 */
function legacyDedupeKey(message) {
  return [
    message.role || '',
    String(message.text || '').slice(0, 2000),
    String(message.thinking || '').slice(0, 2000),
    JSON.stringify(message.tools || []),
  ].join('|')
}
function isGeneratedId(id) {
  return typeof id === 'string' && (id.startsWith('legacy-') || id.startsWith('hc-'))
}
function dedupeMessages(messages) {
  const seen = new Set()
  const out = []
  for (const message of (Array.isArray(messages) ? messages : [])) {
    if (!message || typeof message !== 'object') continue
    const key = isGeneratedId(message.id)
      ? `gen|${legacyDedupeKey(message)}`
      : [
        message.id || '',
        message.role || '',
        message.ts || '',
        String(message.text || '').slice(0, 2000),
        String(message.thinking || '').slice(0, 2000),
        JSON.stringify(message.tools || []),
      ].join('|')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(message)
  }
  return out
}

/**
 * ★ 2026-12-30：导入来源的消息（同步到对话 / 历史会话 / 压缩摘要）没有稳定 id。
 * 以前按「下标 + ts」生成 legacy id —— 下标会因数组变长而变、ts 是上传时的
 * Date.now()，同一段对话每传一次就是一条新 id，反复上传就在同一个线程里堆几十遍
 * （claude 线程 200 条里 170 条 legacy，同一段答复 85 份）。现在按「内容指纹」发号：
 * 内容一样就是同一个 id，重传多少次都只留一条。
 * 算法必须与 client.js 的 messageContentId 完全一致（同一指纹 → 同一个 id），
 * 否则浏览器与服务端各发一个 id，合并时同一条消息会被算成两条。
 */
function contentMessageId(message) {
  const text = [message?.role || '', String(message?.text ?? ''), String(message?.thinking ?? ''), JSON.stringify(message?.tools || [])].join('|')
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0
  return `hc-${hash.toString(36)}-${text.length.toString(36)}`
}

/**
 * 2026-12-31：整段正文被追加了两遍（text === A + "\n\n" + A）。
 * 成因：刷新页面后挂回那一轮的流（attachTurnStream）没有 seq 去重，同一条 text
 * 事件应用了两次。前端已加去重；这里把历史数据折叠回一份（只在正好是两份时折叠）。
 */
function collapseDoubledText(raw) {
  const text = typeof raw === 'string' ? raw : ''
  if (text.length < 120) return text
  for (const sep of ['\n\n', '\n']) {
    const cut = (text.length - sep.length) / 2
    if (Number.isInteger(cut) && cut > 0 && text.slice(0, cut) === text.slice(cut + sep.length)) {
      return text.slice(0, cut)
    }
  }
  return text
}

function sanitizeMessage(raw, cli, threadKey, index, imageBudget) {
  if (!raw || typeof raw !== 'object') return null
  const role = raw.role === 'assistant' ? 'assistant' : 'user'
  const text = clip(collapseDoubledText(typeof raw.text === 'string' ? raw.text : ''), MAX_TEXT)
  const id = typeof raw.id === 'string' && raw.id && !isGeneratedId(raw.id)
    ? raw.id.slice(0, 200)
    : contentMessageId({ role, text, thinking: typeof raw.thinking === 'string' ? raw.thinking : '', tools: Array.isArray(raw.tools) ? raw.tools : [] })
  const stored = {
    id,
    role,
    text,
    ts: Number(raw.ts) || Date.now(),
    done: raw.done !== false,
  }
  if (raw.origin === 'feishu' || raw.origin === 'desktop') stored.origin = raw.origin
  if (typeof raw.error === 'string' && raw.error) stored.error = raw.error.slice(0, 2000)
  if (Array.isArray(raw.tools) && raw.tools.length) stored.tools = raw.tools.slice(-24)
  if (typeof raw.thinking === 'string' && raw.thinking) stored.thinking = clip(raw.thinking, 8000)
  if (Array.isArray(raw.artifacts) && raw.artifacts.length) stored.artifacts = raw.artifacts.slice(0, 12)
  if (Array.isArray(raw.diffs) && raw.diffs.length) stored.diffs = raw.diffs.slice(-24)
  if (Array.isArray(raw.notices) && raw.notices.length) stored.notices = raw.notices.slice(-12)
  if (Array.isArray(raw.approvals) && raw.approvals.length) stored.approvals = raw.approvals.slice(-12)
  if (raw.usage && typeof raw.usage === 'object') stored.usage = raw.usage
  if (raw.cost != null) stored.cost = raw.cost
  if (raw.turns != null) stored.turns = raw.turns
  if (raw.steps != null) stored.steps = Number(raw.steps) || 0
  if (typeof raw.model === 'string' && raw.model) stored.model = raw.model.slice(0, 120)
  if (raw.sessionCost != null) stored.sessionCost = raw.sessionCost
  if (raw.costCumulative === true || raw.costCumulative === false) stored.costCumulative = raw.costCumulative === true
  if (typeof raw.deliveryError === 'string' && raw.deliveryError) stored.deliveryError = raw.deliveryError.slice(0, 2000)
  if (raw.proactive === true) stored.proactive = true
  if (raw.startedAt) stored.startedAt = raw.startedAt
  if (raw.endedAt) stored.endedAt = raw.endedAt
  if (raw.fromTerminal === true) stored.fromTerminal = true
  if (typeof raw.feishuMessageId === 'string' && raw.feishuMessageId) stored.feishuMessageId = raw.feishuMessageId.slice(0, 200)
  if (Array.isArray(raw.images) && raw.images.length && imageBudget.left > 0) {
    const kept = []
    for (const src of raw.images) {
      if (typeof src !== 'string') continue
      if (src.length > imageBudget.left) break
      kept.push(src)
      imageBudget.left -= src.length
    }
    if (kept.length) stored.images = kept
  }
  return stored
}

function sanitizeThread(raw, cli) {
  if (!raw || typeof raw.key !== 'string' || !raw.key || raw.key.startsWith('im:')) return null
  const key = raw.key.slice(0, 120)
  const imageBudget = { left: MAX_IMAGES_PER_THREAD }
  const messages = dedupeMessages((Array.isArray(raw.messages) ? raw.messages : [])
    .slice(-MAX_MESSAGES)
    .map((message, index) => sanitizeMessage(message, cli, key, index, imageBudget))
    .filter(Boolean))
  return {
    key,
    sessionId: typeof raw.sessionId === 'string' && raw.sessionId ? raw.sessionId : null,
    title: typeof raw.title === 'string' ? raw.title.slice(0, 300) : '',
    updatedAt: Number(raw.updatedAt) || Date.now(),
    messages,
  }
}

/**
 * 同一消息 id 的两份快照「只前进不倒退」。
 * 两边都在流式（done=false）时以新到的快照为准（流式正文在工具调用后会被搬进
 * thinking、正文清空，不能拿「更长」规则把口播又塞回正文）；都已结束则字段取更完整。
 */
function mergeMessage(existing, incoming) {
  const exDone = existing.done === true
  const inDone = incoming.done === true
  if (exDone && !inDone) return existing
  const merged = {
    ...existing,
    ...incoming,
    id: existing.id || incoming.id,
    role: existing.role || incoming.role,
    ts: existing.ts || incoming.ts,
  }
  if (!exDone && !inDone) {
    merged.text = incoming.text ?? ''
    merged.done = false
  } else {
    merged.text = longer(existing.text, incoming.text)
    merged.done = true
  }
  merged.thinking = longer(existing.thinking, incoming.thinking)
  merged.tools = longerArray(existing.tools, incoming.tools)
  merged.artifacts = longerArray(existing.artifacts, incoming.artifacts)
  merged.diffs = longerArray(existing.diffs, incoming.diffs)
  merged.notices = longerArray(existing.notices, incoming.notices)
  merged.approvals = longerArray(existing.approvals, incoming.approvals)
  merged.images = longerArray(existing.images, incoming.images)
  if (incoming.error || existing.error) merged.error = incoming.error || existing.error
  if (incoming.deliveryError || existing.deliveryError) merged.deliveryError = incoming.deliveryError || existing.deliveryError
  if (incoming.usage || existing.usage) merged.usage = incoming.usage || existing.usage
  if (incoming.cost != null || existing.cost != null) merged.cost = incoming.cost ?? existing.cost
  if (incoming.turns != null || existing.turns != null) merged.turns = incoming.turns ?? existing.turns
  if (incoming.steps != null || existing.steps != null) merged.steps = incoming.steps ?? existing.steps
  if (incoming.model || existing.model) merged.model = incoming.model || existing.model
  if (incoming.sessionCost != null || existing.sessionCost != null) merged.sessionCost = incoming.sessionCost ?? existing.sessionCost
  if (incoming.costCumulative === true || incoming.costCumulative === false) merged.costCumulative = incoming.costCumulative === true
  else if (existing.costCumulative === true || existing.costCumulative === false) merged.costCumulative = existing.costCumulative === true
  if (incoming.startedAt || existing.startedAt) merged.startedAt = existing.startedAt || incoming.startedAt
  if (incoming.endedAt || existing.endedAt) merged.endedAt = incoming.endedAt || existing.endedAt
  if (incoming.proactive === true || existing.proactive === true) merged.proactive = true
  if (incoming.fromTerminal === true || existing.fromTerminal === true) merged.fromTerminal = true
  if (merged.images && !merged.images.length) delete merged.images
  return merged
}

function mergeThread(stored, incoming) {
  // incoming 是某个浏览器上传的「整条线程快照」：
  //   - 两边都有的消息按 id 只前进不倒退地合并；
  //   - 服务端独有的消息只有在「比这份快照最新一条还新」时才保留（另一个浏览器刚写的）；
  //     否则认为客户端已经把它删了（重试上一轮 / 删掉一轮），不复活。
  const incomingById = new Map()
  for (const message of incoming.messages) incomingById.set(message.id, message)
  const maxIncomingTs = incoming.messages.reduce((max, message) => Math.max(max, Number(message.ts) || 0), 0)
  const byId = new Map()
  for (const message of stored.messages || []) {
    const fresh = incomingById.get(message.id)
    if (fresh) {
      // 飞书来源的消息只认服务端（飞书回合写进来的），浏览器上传的快照不能覆盖它
      if (message.origin === 'feishu') byId.set(message.id, message)
      else byId.set(message.id, mergeMessage(message, fresh))
    } else if (message.origin === 'feishu' || (Number(message.ts) || 0) > maxIncomingTs) {
      byId.set(message.id, message)
    }
  }
  for (const message of incoming.messages) {
    // 客户端不能写/覆盖飞书来源的消息（只有服务端的飞书回合能写）
    if (message.origin === 'feishu') continue
    if (!byId.has(message.id)) byId.set(message.id, message)
  }
  const messages = [...byId.values()]
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
    .slice(-MAX_MESSAGES)
  const fresh = (incoming.updatedAt || 0) >= (stored.updatedAt || 0)
  return {
    key: stored.key,
    sessionId: fresh
      ? (incoming.sessionId ?? stored.sessionId ?? null)
      : (stored.sessionId ?? incoming.sessionId ?? null),
    title: (fresh ? incoming.title : stored.title) || stored.title || incoming.title || '',
    updatedAt: Math.max(stored.updatedAt || 0, incoming.updatedAt || 0),
    messages,
  }
}

export function createDesktopStateStore({ filePath, log = () => {} } = {}) {
  const loaded = readJson(filePath, { version: 1, seats: {} })
  const data = {
    version: 1,
    seats: loaded.seats && typeof loaded.seats === 'object' ? loaded.seats : {},
  }
  let loadedChanged = false
  for (const [cli, seat] of Object.entries(data.seats)) {
    if (!seat || typeof seat !== 'object') { delete data.seats[cli]; continue }
    if (!Array.isArray(seat.threads)) seat.threads = []
    if (typeof seat.model !== 'string') seat.model = ''
    if (typeof seat.permission !== 'string') seat.permission = ''
    if (typeof seat.thinking !== 'string') seat.thinking = ''
    // v107：面板「设为默认」写入的席位默认（模型 / 思考深度），与 CLI 自己的配置无关
    if (typeof seat.defaultModel !== 'string') seat.defaultModel = ''
    if (typeof seat.defaultThinking !== 'string') seat.defaultThinking = ''
    if (typeof seat.activeKey !== 'string') seat.activeKey = ''
    // 启动时就把历史重复消息清掉（文件里曾堆出 4.7MB，拖垮浏览器连接）
    // ★ 2026-12-30：同时把旧 legacy 消息改发「内容指纹」id（与 client.js 同算法），
    //   这样浏览器再上传同一段对话时按 id 命中，不再堆出新的副本。
    for (const thread of seat.threads) {
      if (!thread || !Array.isArray(thread.messages)) continue
      const before = thread.messages.length
      for (const message of thread.messages) {
        if (message && typeof message.text === 'string') {
          const fixed = collapseDoubledText(message.text)
          if (fixed !== message.text) { message.text = fixed; loadedChanged = true }
        }
        if (!message || !isGeneratedId(message.id)) continue
        const nextId = contentMessageId(message)
        if (message.id !== nextId) { message.id = nextId; loadedChanged = true }
      }
      const deduped = dedupeMessages(thread.messages)
      thread.messages = deduped
      if (deduped.length !== before) loadedChanged = true
    }
  }
  const save = () => writeJsonAtomic(filePath, data)
  if (loadedChanged) {
    try { save() } catch { /* 写失败不影响使用 */ }
    try { log('已清理历史重复消息') } catch { /* 忽略 */ }
  }

  const snapshot = (seat) => ({
    threads: clone(seat.threads),
    activeKey: seat.activeKey || '',
    model: seat.model || '',
    permission: seat.permission || '',
    thinking: seat.thinking || '',
    defaultModel: seat.defaultModel || '',
    defaultThinking: seat.defaultThinking || '',
    updatedAt: seat.updatedAt || 0,
  })

  const findSeatThread = (cli, threadKey) => {
    if (!DESKTOP_SEATS.includes(cli)) return null
    const seat = data.seats[cli]
    if (!seat || !Array.isArray(seat.threads)) return null
    return { seat, thread: seat.threads.find((item) => item.key === threadKey) || null }
  }

  const api = {
    filePath,
    seats: DESKTOP_SEATS,
    list(cli) {
      if (!DESKTOP_SEATS.includes(cli)) return null
      const seat = data.seats[cli]
      return seat ? snapshot(seat) : null
    },
    /** 面板当前正在看的那条桌面会话（activeKey 指向的线程）；没有则 null。 */
    activeThread(cli) {
      if (!DESKTOP_SEATS.includes(cli)) return null
      const seat = data.seats[cli]
      if (!seat || !Array.isArray(seat.threads) || !seat.threads.length) return null
      const key = seat.activeKey || ''
      return seat.threads.find((thread) => thread.key === key) || null
    },
    getThread(cli, threadKey) {
      return findSeatThread(cli, threadKey)?.thread || null
    },
    /** 往桌面线程追加一条消息（飞书入站/回复写进面板当前会话）。 */
    appendMessage(cli, threadKey, message = {}) {
      const found = findSeatThread(cli, threadKey)
      if (!found || !found.thread) return null
      const { seat, thread } = found
      if (!Array.isArray(thread.messages)) thread.messages = []
      const id = typeof message.id === 'string' && message.id
        ? message.id.slice(0, 200)
        : `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      const stored = sanitizeMessage({ ...message, id }, cli, threadKey, thread.messages.length, { left: MAX_IMAGES_PER_THREAD })
      if (!stored) return null
      thread.messages.push(stored)
      if (thread.messages.length > MAX_MESSAGES) thread.messages = thread.messages.slice(-MAX_MESSAGES)
      thread.updatedAt = Date.now()
      seat.updatedAt = Date.now()
      save()
      return stored
    },
    /** 更新桌面线程里的一条消息（飞书回合的答复/错误/思考写回）。 */
    updateMessage(cli, threadKey, id, patch = {}) {
      const found = findSeatThread(cli, threadKey)
      const message = found?.thread?.messages?.find((item) => item.id === id)
      if (!message) return null
      for (const field of ['text', 'error', 'done', 'tools', 'usage', 'endedAt', 'startedAt', 'deliveryError', 'thinking', 'artifacts', 'diffs', 'notices', 'approvals', 'cost', 'turns', 'steps', 'model', 'sessionCost', 'costCumulative', 'proactive']) {
        if (patch[field] !== undefined) message[field] = patch[field]
      }
      found.thread.updatedAt = Date.now()
      found.seat.updatedAt = Date.now()
      save()
      return message
    },
    /** 桌面线程的 CLI 会话 id 变了（飞书回合带回新的 sessionId）就写回。 */
    setSessionId(cli, threadKey, sessionId) {
      const found = findSeatThread(cli, threadKey)
      if (!found || !found.thread) return false
      if (typeof sessionId !== 'string' || !sessionId || found.thread.sessionId === sessionId) return false
      found.thread.sessionId = sessionId
      found.thread.updatedAt = Date.now()
      found.seat.updatedAt = Date.now()
      save()
      return true
    },
    /**
     * 合并一次客户端上报：线程按 key 合并、消息按 id 合并、设置取最新写入，
     * `removed` 是客户端主动删除的线程 key（「新对话」删除/清理）。
     */
    save(cli, incoming = {}) {
      if (!DESKTOP_SEATS.includes(cli)) throw new Error(`unknown seat: ${cli}`)
      const seat = data.seats[cli] || (data.seats[cli] = {
        threads: [], activeKey: '', model: '', permission: '', thinking: '', defaultModel: '', defaultThinking: '', updatedAt: 0,
      })
      let changed = false
      const removed = new Set((Array.isArray(incoming.removed) ? incoming.removed : [])
        .filter((key) => typeof key === 'string' && key && !key.startsWith('im:')))
      if (removed.size) {
        const before = seat.threads.length
        seat.threads = seat.threads.filter((thread) => !removed.has(thread.key))
        if (seat.threads.length !== before) changed = true
      }
      const threads = Array.isArray(incoming.threads) ? incoming.threads.slice(0, MAX_THREADS * 2) : []
      for (const raw of threads) {
        const clean = sanitizeThread(raw, cli)
        if (!clean || removed.has(clean.key)) continue
        const index = seat.threads.findIndex((thread) => thread.key === clean.key)
        if (index < 0) {
          seat.threads.push(clean)
          changed = true
        } else {
          const merged = mergeThread(seat.threads[index], clean)
          const before = seat.threads[index]
          if (JSON.stringify(merged) !== JSON.stringify(before)) {
            seat.threads[index] = merged
            changed = true
          }
        }
      }
      seat.threads.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      if (seat.threads.length > MAX_THREADS) {
        seat.threads = seat.threads.slice(0, MAX_THREADS)
        changed = true
      }
      for (const field of ['model', 'permission', 'thinking', 'defaultModel', 'defaultThinking']) {
        if (typeof incoming[field] === 'string' && seat[field] !== incoming[field]) {
          seat[field] = incoming[field].slice(0, 200)
          changed = true
        }
      }
      if (typeof incoming.activeKey === 'string' && incoming.activeKey
        && seat.activeKey !== incoming.activeKey
        && seat.threads.some((thread) => thread.key === incoming.activeKey)) {
        seat.activeKey = incoming.activeKey
        changed = true
      }
      if (!seat.threads.some((thread) => thread.key === seat.activeKey)) {
        seat.activeKey = seat.threads[0]?.key || ''
      }
      if (changed) {
        seat.updatedAt = Date.now()
        save()
        log(`${cli} ${seat.threads.length} 条线程`)
      }
      return snapshot(seat)
    },
  }
  return api
}