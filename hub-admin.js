/**
 * 模型枢纽（apihub）管理代理 —— 派塔台「模型枢纽」页的后端（Linux 独立版）。
 *
 * 设计契约：
 *   - 派塔台只写 apihub（渠道 / 模型池 / 席位 ACL / 默认模型）；各家 CLI 的配置
 *     归它自己所有，派塔台不改写。
 *   - 上游 key 只经管理 API 写入 apihub（加密存库），派塔台不落明文、不回显。
 *   - 席位：Claude Code、Codex 走 apihub 的 agent 与令牌；
 *     MiniMax Code 直连官方，不进枢纽、不发令牌、不进分配矩阵。
 *   - agentName 是 apihub 里的席位（agent）名，label 是界面显示名（CLI 产品名）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { credentialValue } from './model-hub.js'

export const HUB_SEATS = [
  { key: 'claude', label: 'Claude Code', cli: 'Claude Code', agentName: 'claude', protocol: 'Anthropic Messages', rgb: '245,158,11' },
  { key: 'codex', label: 'Codex', cli: 'Codex', agentName: 'codex', protocol: 'OpenAI Responses', rgb: '56,189,248' },
  { key: 'pi', label: 'Pi', cli: 'Pi', agentName: 'pi', protocol: 'OpenAI Chat', rgb: '167,139,250' },
  { key: 'opencode', label: 'OpenCode', cli: 'OpenCode', agentName: 'opencode', protocol: 'OpenAI Chat', rgb: '52,211,153' },
  { key: 'kimi', label: 'Kimi Code', cli: 'Kimi Code', agentName: 'kimi', protocol: 'OpenAI Chat', rgb: '251,146,60' },
]
export const HUB_SEAT_KEYS = HUB_SEATS.map((s) => s.key)
export const MCODE_DIRECT = {
  key: 'mcode', label: 'MiniMax Code', direct: true,
  note: '直连 MiniMax 官方，不走枢纽、不发令牌、不记枢纽账',
  models: ['MiniMax-M4', 'MiniMax-M3.1-Flash', 'DeepSeek-Flash'],
}
export const PROTOCOLS = [
  { v: 'openai-chat', n: 'OpenAI Chat' },
  { v: 'openai-responses', n: 'OpenAI Responses' },
  { v: 'anthropic', n: 'Anthropic Messages' },
  { v: 'gemini', n: 'Gemini' },
]

function usageNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * 把 apihub `/admin/api/usage?scope=...`（新结构：kpis / seats / models / recent / trend）
 * 整理成「模型枢纽」用量看板要用的形状。不改 apihub，也不估算上游没有返回的 token。
 */
export function summarizeHubUsage(u) {
  const k = u?.kpis ?? {}
  const totals = {
    requests: usageNumber(k.requests),
    promptTokens: usageNumber(k.prompt_tk),
    completionTokens: usageNumber(k.completion_tk),
    totalTokens: usageNumber(k.prompt_tk) + usageNumber(k.completion_tk),
    errors: usageNumber(k.errors),
    successRate: null,
  }
  totals.successRate = totals.requests > 0
    ? Math.round(Math.max(0, totals.requests - totals.errors) / totals.requests * 1000) / 10
    : null
  const seatRows = Array.isArray(u?.seats) ? u.seats : []
  const sample = Array.isArray(u?.recent) ? u.recent : []
  const seats = {}
  const known = new Set()
  for (const seat of HUB_SEATS) {
    const r = seatRows.find((x) => String(x?.agent_name ?? '') === seat.agentName) || {}
    const ownRecent = sample.filter((x) => String(x?.agent_name ?? '') === seat.agentName)
    const req = usageNumber(r.requests)
    const err = usageNumber(r.errors)
    const own = {
      key: seat.key,
      label: seat.label,
      agentName: seat.agentName,
      requests: req,
      promptTokens: usageNumber(r.prompt_tk),
      completionTokens: usageNumber(r.completion_tk),
      totalTokens: usageNumber(r.prompt_tk) + usageNumber(r.completion_tk),
      errors: err,
      successRate: req > 0 ? Math.round(Math.max(0, req - err) / req * 1000) / 10 : null,
      avgLatencyMs: Number.isFinite(Number(r.avg_latency_ms)) ? Number(r.avg_latency_ms) : null,
      lastActive: String(r.last_ts ?? ownRecent[0]?.ts ?? ''),
      lastModel: String(r.top_model ?? ownRecent[0]?.model_name ?? ''),
      lastStatus: ownRecent[0] && Number.isFinite(Number(ownRecent[0].status)) ? Number(ownRecent[0].status) : null,
      models: [],
    }
    seats[seat.key] = own
    known.add(seat.agentName)
  }
  const other = { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, errors: 0 }
  for (const r of seatRows) {
    if (known.has(String(r?.agent_name ?? ''))) continue
    other.requests += usageNumber(r.requests)
    other.promptTokens += usageNumber(r.prompt_tk)
    other.completionTokens += usageNumber(r.completion_tk)
    other.errors += usageNumber(r.errors)
  }
  other.totalTokens = other.promptTokens + other.completionTokens
  return {
    totals,
    seats,
    other,
    recent: sample,
    sampleCount: sample.length,
    trend: Array.isArray(u?.trend) ? u.trend : [],
    trendUnit: u?.trend_unit || 'day',
    scope: u?.scope || 'all',
    updatedAt: new Date().toISOString(),
  }
}

// 各 CLI 自己接受的思考档位。真正展示给用户的选项还会先和「模型元数据里声明的档位」
// 取交集；没有模型元数据时才退回这里。
const SEAT_EFFORT_LEVELS = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  opencode: ['minimal', 'low', 'medium', 'high', 'max'],
  kimi: [],
}

/**
 * 从本机已有的模型元数据里读「这个模型支持哪些思考档位」。
 *  1) DSH provider 配置里的 reasoningEfforts；
 *  2) Codex 的 models.json（supported_reasoning_levels）。
 * 只取档位名字，不读取/返回任何 key。
 */
function readModelEffortCatalog(config) {
  const map = new Map()
  const add = (name, level) => {
    const n = String(name ?? '').trim()
    const l = String(level ?? '').trim()
    if (!n || !l || l === 'null') return
    if (!map.has(n)) map.set(n, new Set())
    map.get(n).add(l)
  }
  try {
    const file = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml')
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
    let model = null, modelIndent = -1, inEfforts = false, effortsIndent = -1
    for (const raw of lines) {
      if (!raw.trim() || raw.trim().startsWith('#')) continue
      const indent = raw.length - raw.trimStart().length
      const text = raw.trim()
      if (inEfforts) {
        if (indent <= effortsIndent) inEfforts = false
        else {
          const m = text.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
          if (m) add(model, m[1])
          continue
        }
      }
      const idm = text.match(/^-\s+id\s*:\s*([^\s#]+)/)
      if (idm) { model = idm[1].replace(/^['"]|['"]$/g, ''); modelIndent = indent; continue }
      if (model && indent > modelIndent && /^reasoningEfforts\s*:\s*$/.test(text)) {
        inEfforts = true; effortsIndent = indent; continue
      }
      if (model && indent <= modelIndent) model = null
    }
  } catch { /* 没有 DSH 配置就跳过 */ }
  const codexCandidates = []
  if (config?.codexHome) codexCandidates.push(String(config.codexHome))
  if (process.env.CODEX_HOME) codexCandidates.push(process.env.CODEX_HOME)
  if (config?.codexPath) {
    const dir = path.dirname(String(config.codexPath))
    codexCandidates.push(path.join(path.dirname(dir), 'codex-home'), path.join(dir, 'codex-home'))
  }
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    try {
      if (fs.existsSync(path.join(dir, 'codex.exe')) || fs.existsSync(path.join(dir, 'codex.cmd'))) {
        codexCandidates.push(path.join(path.dirname(dir), 'codex-home'), path.join(dir, 'codex-home'))
      }
    } catch { /* ignore */ }
  }
  codexCandidates.push(path.join(os.homedir(), '.codex'))
  for (const dir of new Set(codexCandidates)) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8'))
      const list = Array.isArray(data?.models) ? data.models : (Array.isArray(data) ? data : [])
      for (const m of list) {
        const name = m?.slug || m?.id
        for (const lv of m?.supported_reasoning_levels ?? []) add(name, typeof lv === 'string' ? lv : lv?.effort)
      }
    } catch { /* 该目录没有 Codex 模型目录 */ }
  }
  return map
}

/** 每个席位 × 每个可选模型 → 下拉选项（模型声明的档位 ∩ CLI 接受的档位）。 */
function effortChoicesBySeat(config, modelNames) {
  const catalog = readModelEffortCatalog(config)
  const out = {}
  for (const seat of HUB_SEATS) {
    const cli = SEAT_EFFORT_LEVELS[seat.key] ?? []
    out[seat.key] = {}
    for (const name of modelNames) {
      const declared = catalog.get(name)
      const options = declared ? cli.filter((lv) => declared.has(lv)) : []
      out[seat.key][name] = options.length
        ? { options, source: 'model' }
        : { options: cli.slice(), source: 'cli' }
    }
  }
  return out
}

export function hubStateFile() {
  return process.env.AI_PANEL_HUB_STATE || path.join(os.homedir(), '.dsh', 'ai-panel-hub.json')
}

export function readHubState() {
  try {
    const j = JSON.parse(fs.readFileSync(hubStateFile(), 'utf8'))
    if (j && typeof j === 'object') return { version: 1, seats: {}, ...j }
  } catch { /* no state yet */ }
  return { version: 1, seats: {} }
}

export function writeHubState(state) {
  const file = hubStateFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, 0o600) } catch { /* best effort */ }
}

export function hubBase(config) {
  return String(config?.hubAdminBaseUrl ?? config?.router?.hubAdminBaseUrl ?? config?.router?.baseUrl ?? '').trim().replace(/\/+$/, '')
}

function adminTokenFileOf(config) {
  return config?.hubAdminTokenFile ?? config?.router?.hubAdminTokenFile ?? config?.router?.adminTokenFile
}

function adminToken(config) {
  const r = config?.router ?? {}
  const envName = String(config?.hubAdminTokenEnv ?? r.hubAdminTokenEnv ?? r.adminTokenEnv ?? '').trim() || 'HUB_ADMIN_TOKEN'
  let tok = credentialValue(envName)
  const tokenFile = adminTokenFileOf(config)
  if (!tok && tokenFile) {
    try { tok = fs.readFileSync(String(tokenFile), 'utf8').trim() } catch { /* missing file */ }
  }
  return tok
}

function hubDbPath(config) {
  const explicit = config?.hubDbPath || process.env.APIHUB_DB_PATH
  if (explicit) return String(explicit)
  const f = adminTokenFileOf(config)
  if (f) return path.join(path.dirname(String(f)), 'hub.db')
  return ''
}

/** apihub SQLite 里「某 agent 的默认模型 id」（管理 API 没暴露 is_default，仅此一读）。 */
async function readDefaultModelIds(config) {
  const dbFile = hubDbPath(config)
  if (!dbFile) return {}
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(dbFile, { readOnly: true })
    try {
      const rows = db.prepare('SELECT agent_id, model_id FROM agent_models WHERE is_default=1').all()
      const out = {}
      for (const r of rows) out[Number(r.agent_id)] = Number(r.model_id)
      return out
    } finally { db.close() }
  } catch { return {} }
}

async function adminFetch(config, pathname, options = {}) {
  const base = hubBase(config)
  if (!base) throw new Error('尚未配置 router.baseUrl（apihub 地址）')
  const tok = adminToken(config)
  if (!tok) throw new Error('缺少 apihub 管理令牌：请配置 hubAdminTokenFile 或在 DSH 凭据库设置 HUB_ADMIN_TOKEN')
  const headers = { authorization: `Bearer ${tok}` }
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${base}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
  })
  const text = await res.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = { error: text.slice(0, 500) } }
  if (!res.ok) throw new Error(data?.error || `apihub 管理接口 HTTP ${res.status}`)
  return data
}

const modelNameOf = (m) => String(m?.display_name || m?.model_id || '')

/** 把「派塔台保存的期望值（state）」与「apihub 实际值」合并成页面展示用的一席。 */
function seatView(state, seat, live) {
  const saved = state?.seats?.[seat.key] ?? {}
  const agents = live?.agents ?? []
  const models = live?.models ?? []
  const acl = live?.acl ?? {}
  const tokens = live?.tokens ?? []
  const defaults = live?.defaults ?? {}
  const agent = agents.find((a) => a.name === seat.agentName)
  const agentId = Number(agent?.id ?? saved.agentId ?? 0) || 0
  const byId = new Map(models.map((m) => [Number(m.id), m]))
  const liveIds = agentId ? (acl?.[String(agentId)] ?? acl?.[agentId] ?? []) : []
  const aclSet = Boolean(agentId) && (Object.prototype.hasOwnProperty.call(acl ?? {}, String(agentId)) || Object.prototype.hasOwnProperty.call(acl ?? {}, agentId))
  let allowed = []
  if (agentId && !aclSet) {
    // 空 ACL = 不限制（apihub 语义）：列出全部启用模型
    for (const m of models) {
      if (!m.enabled) continue
      const nm = modelNameOf(m)
      if (nm && !allowed.includes(nm)) allowed.push(nm)
    }
  } else {
    for (const id of liveIds) {
      const nm = modelNameOf(byId.get(Number(id)))
      if (nm && !allowed.includes(nm)) allowed.push(nm)
    }
  }
  const defRow = byId.get(Number(defaults[agentId] ?? 0))
  let defaultModel = defRow ? modelNameOf(defRow) : ''
  const savedAllowed = Array.isArray(saved.allowed) ? saved.allowed.map(String).filter(Boolean) : []
  if (savedAllowed.length) {
    allowed = [...new Set(savedAllowed)]
    if (saved.defaultModel && allowed.includes(saved.defaultModel)) defaultModel = saved.defaultModel
    else if (!allowed.includes(defaultModel)) defaultModel = allowed[0] ?? ''
  }
  if (!allowed.includes(defaultModel)) defaultModel = allowed[0] ?? ''
  const own = tokens.filter((t) => Number(t.agent_id) === agentId && t.enabled !== false)
  const tail = String(saved.tokenTail || (own.length ? own[own.length - 1].token_tail : '') || '').slice(-8)
  return {
    allowed,
    defaultModel,
    effort: String(saved.effort ?? ''),
    agent: seat.agentName,
    agentName: seat.agentName,
    agentId,
    tokenTail: tail,
    hasToken: own.length > 0 || Boolean(saved.tokenTail),
    syncedAt: String(saved.syncedAt ?? ''),
  }
}

export async function hubSnapshot(config) {
  const base = hubBase(config)
  const state = readHubState()
  const out = {
    ok: true,
    gateway: { baseUrl: base, reachable: false, health: null, error: '' },
    admin: { tokenPresent: Boolean(adminToken(config)), available: false, error: '' },
    channels: [], models: [], agents: [], acl: {}, tokens: [], usage: null,
    seats: HUB_SEATS.map((s) => ({ ...s, ...seatView(state, s, {}) })),
    effortChoices: {},
    mcode: MCODE_DIRECT,
    protocols: PROTOCOLS,
  }
  if (!base) { out.gateway.error = '尚未配置 router.baseUrl'; return out }
  try {
    const res = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(2500) })
    out.gateway.reachable = res.ok
    try { out.gateway.health = await res.json() } catch { out.gateway.health = null }
  } catch (error) { out.gateway.error = String(error?.message ?? error) }
  if (!out.admin.tokenPresent) { out.admin.error = '未找到 apihub 管理令牌（hubAdminTokenFile / HUB_ADMIN_TOKEN）'; return out }
  try {
    const [channels, models, agents, acl, tokens, usage, defaults] = await Promise.all([
      adminFetch(config, '/admin/api/channels'),
      adminFetch(config, '/admin/api/models'),
      adminFetch(config, '/admin/api/agents'),
      adminFetch(config, '/admin/api/acl'),
      adminFetch(config, '/admin/api/tokens'),
      adminFetch(config, '/admin/api/usage?scope=all').catch(() => null),
      readDefaultModelIds(config),
    ])
    out.channels = Array.isArray(channels) ? channels : []
    out.models = Array.isArray(models) ? models : []
    out.agents = Array.isArray(agents) ? agents : []
    out.acl = acl && typeof acl === 'object' ? acl : {}
    out.tokens = Array.isArray(tokens) ? tokens.map((t) => ({ id: t.id, agent_id: t.agent_id, agent_name: t.agent_name, token_tail: t.token_tail, enabled: t.enabled, created_at: t.created_at })) : []
    const live = { agents: out.agents, models: out.models, acl: out.acl, tokens: out.tokens, defaults }
    out.seats = HUB_SEATS.map((s) => ({ ...s, ...seatView(state, s, live) }))
    const names = [...new Set(out.models.filter((m) => m.enabled).map((m) => m.display_name || m.model_id).filter(Boolean))]
    out.effortChoices = effortChoicesBySeat(config, names)
    if (usage && typeof usage === 'object' && usage.kpis) out.usage = summarizeHubUsage(usage)
    out.admin.available = true
  } catch (error) {
    out.admin.error = String(error?.message ?? error)
  }
  return out
}

export async function saveChannel(config, body) {
  const b = body ?? {}
  const payload = {
    id: Number(b.id ?? 0) || 0,
    name: String(b.name ?? '').trim(),
    protocol: String(b.protocol ?? '').trim(),
    base_url: String(b.base_url ?? '').trim(),
    api_key: String(b.api_key ?? ''),
    enabled: b.enabled === undefined ? true : Boolean(b.enabled),
    priority: Number(b.priority ?? 100) || 100,
    note: String(b.note ?? ''),
  }
  if (!PROTOCOLS.some((p) => p.v === payload.protocol)) throw new Error('协议必须是 openai-chat / openai-responses / anthropic / gemini 之一')
  return adminFetch(config, '/admin/api/channel', { method: 'POST', body: payload })
}

export async function deleteChannel(config, id) {
  return adminFetch(config, `/admin/api/channels?id=${encodeURIComponent(Number(id))}`, { method: 'DELETE' })
}

export async function saveModel(config, body) {
  const b = body ?? {}
  const payload = {
    id: Number(b.id ?? 0) || 0,
    channel_id: Number(b.channel_id ?? 0) || 0,
    model_id: String(b.model_id ?? '').trim(),
    display_name: String(b.display_name ?? '').trim(),
    context_len: Number(b.context_len ?? 0) || 0,
    enabled: b.enabled === undefined ? true : Boolean(b.enabled),
  }
  return adminFetch(config, '/admin/api/model', { method: 'POST', body: payload })
}

export async function deleteModel(config, id) {
  return adminFetch(config, `/admin/api/models?id=${encodeURIComponent(Number(id))}`, { method: 'DELETE' })
}

/** 保存某席位的期望可用模型 / 默认模型 / 思维档位（只写派塔台 state；点「应用并同步」才推 apihub）。 */
export function saveSeatAssignment(body) {
  const seat = String(body?.seat ?? '').trim()
  if (!HUB_SEAT_KEYS.includes(seat)) throw new Error('只能给枢纽席位分配模型（MiniMax Code 直连，不参与）')
  const allowed = [...new Set((Array.isArray(body.allowed) ? body.allowed : []).map((x) => String(x).trim()).filter(Boolean))]
  const defaultModel = String(body.defaultModel ?? '').trim()
  if (!allowed.length) throw new Error('至少允许一个模型')
  if (!defaultModel || !allowed.includes(defaultModel)) throw new Error('默认模型必须在允许清单里')
  const st = readHubState()
  st.seats = st.seats ?? {}
  const old = st.seats[seat] ?? {}
  st.seats[seat] = { ...old, allowed, defaultModel, effort: String(body.effort ?? old.effort ?? '') }
  writeHubState(st)
  return { allowed, defaultModel, effort: st.seats[seat].effort }
}

/**
 * 把期望态推到 apihub：为每个席位写入可用模型 ACL 与默认模型。
 * 不创建/轮换令牌（沿用 apihub 已有的席位 agent 与令牌），也不改写各家 CLI 配置。
 */
export async function ensureHubSeats(config) {
  const st = readHubState()
  const [models, agents, acl, tokens, defaults] = await Promise.all([
    adminFetch(config, '/admin/api/models'),
    adminFetch(config, '/admin/api/agents'),
    adminFetch(config, '/admin/api/acl'),
    adminFetch(config, '/admin/api/tokens'),
    readDefaultModelIds(config),
  ])
  // 同一显示名会按协议登记在多条渠道上（chat / anthropic / responses 各一行），
  // ACL 必须把这些行全部放行，否则网关按「同协议优先」选到原生渠道后会被 ACL 过滤。
  const modelsByName = new Map()
  for (const m of models ?? []) {
    const name = modelNameOf(m)
    if (!name || !m.enabled) continue
    if (!modelsByName.has(name)) modelsByName.set(name, [])
    modelsByName.get(name).push(m)
  }
  const live = { agents, models, acl, tokens, defaults }
  const report = []
  for (const seat of HUB_SEATS) {
    const agent = (agents ?? []).find((a) => a.name === seat.agentName)
    if (!agent?.id) {
      report.push({ seat: seat.key, ok: false, error: `apihub 里没有 agent「${seat.agentName}」` })
      continue
    }
    try {
      const view = seatView(st, seat, live)
      const allowedNames = view.allowed
      if (!allowedNames.length) throw new Error('还没有为该席位分配任何模型')
      const allowedIds = []
      for (const name of allowedNames) {
        const rows = modelsByName.get(name)
        if (!rows?.length) throw new Error(`模型「${name}」不在枢纽启用模型里`)
        for (const m of rows) if (!allowedIds.includes(m.id)) allowedIds.push(m.id)
      }
      if (!allowedNames.includes(view.defaultModel)) throw new Error('默认模型不在允许清单里')
      const defaultId = modelsByName.get(view.defaultModel)[0].id
      await adminFetch(config, '/admin/api/acl', { method: 'POST', body: { agent_id: agent.id, model_ids: allowedIds, default_model_id: defaultId } })
      st.seats = st.seats ?? {}
      st.seats[seat.key] = {
        ...(st.seats[seat.key] ?? {}),
        allowed: allowedNames,
        defaultModel: view.defaultModel,
        effort: view.effort,
        agent: seat.agentName,
        agentId: agent.id,
        syncedAt: new Date().toISOString(),
      }
      report.push({ seat: seat.key, ok: true, agent: seat.agentName, agentId: agent.id, allowed: allowedNames.length, defaultModel: view.defaultModel })
    } catch (error) {
      report.push({ seat: seat.key, ok: false, error: String(error?.message ?? error) })
    }
  }
  writeHubState(st)
  return report
}