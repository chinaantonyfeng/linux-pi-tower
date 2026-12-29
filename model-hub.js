/**
 * 模型中心（只读视角）
 *
 * 2026-12-19 统帅令：所有 CLI 的配置归它自己所有，派塔台和 apihub 只是调用方。
 * 本模块只做「读」：列出通道与模型的清单、读取凭据值、拉路由目录 ——
 * 绝不写任何 CLI 的配置文件（旧版的 syncModelHub / syncRouterModels / applyClaude
 * 写配置函数已全部删除）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 默认的三条通道（面板配置里不写 `modelHub` 时用这份）。 */
export const DEFAULT_HUB = [
  {
    key: 'minimax-cn',
    label: 'MiniMax（国内）',
    apiKeyEnv: 'MINIMAX_GO_API_KEY',
    openaiBaseUrl: 'https://api.minimaxi.com/v1',
    anthropicBaseUrl: 'https://api.minimaxi.com/anthropic',
    models: ['MiniMax-M4', 'MiniMax-M3.1-Flash'],
  },
  {
    key: 'vectide',
    label: 'Vectide',
    apiKeyEnv: 'VECTIDE_API_KEY',
    openaiBaseUrl: 'https://vectide.cn/v1',
    anthropicBaseUrl: 'https://vectide.cn',
    models: ['deepseek-v4.1-flash-1214'],
  },
  {
    key: 'teleai',
    label: 'TeleAI（电信）',
    apiKeyEnv: 'TELEAI_API_KEY',
    openaiBaseUrl: 'https://api-maas.teleai.com.cn/v1',
    anthropicBaseUrl: 'https://api-maas.teleai.com.cn',
    models: ['xing4.1-preview'],
  },
]

/**
 * 使用模型中心清单的席位（只用于把清单展示给下拉框，不写它们任何配置）。
 */
export const HUB_CLIS = ['claude', 'codex', 'pi', 'opencode', 'kimi']

/**
 * 统一内部 API 路由（new-api 等网关）：面板配置里写了 `router.baseUrl` 时，
 * 模型中心变成**一条通道**——模型目录实时取自路由的 /v1/models，路由后台
 * 添加/作废模型，七家下拉跟着变；真 key 只存在路由里，各家配置只引用
 * 路由令牌的环境变量名（默认 LLM_ROUTER_KEY，值在 DSH 凭据库）。
 * 不配 router 时行为与旧版完全一致（三条通道直连），开源用户不受影响。
 */
const ROUTER_CACHE = { at: 0, models: [] }

export function routerConfig(config) {
  const raw = config?.router ?? {}
  const baseUrl = String(raw.baseUrl ?? '').trim().replace(/\/+$/, '')
  const tokenEnv = String(raw.tokenEnv ?? '').trim() || 'LLM_ROUTER_KEY'
  return { baseUrl, tokenEnv, enabled: Boolean(baseUrl) }
}

/** 拉路由模型目录（5 秒缓存；失败保留上一份目录，绝不清空）。 */
export async function refreshRouterCatalog(config, maxAgeMs = 5000) {
  const { baseUrl, tokenEnv, enabled } = routerConfig(config)
  if (!enabled) return []
  if (ROUTER_CACHE.models.length > 0 && Date.now() - ROUTER_CACHE.at < maxAgeMs) return ROUTER_CACHE.models
  try {
    const token = credentialValue(tokenEnv)
    const res = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4000),
    })
    const data = await res.json()
    const ids = (Array.isArray(data?.data) ? data.data : [])
      .map((m) => String(m?.id ?? '').trim()).filter(Boolean)
    if (ids.length > 0) {
      ROUTER_CACHE.at = Date.now()
      ROUTER_CACHE.models = [...new Set(ids)]
    }
  } catch { /* 路由不可达：沿用上一份目录 */ }
  return ROUTER_CACHE.models
}

export function hubProviders(config) {
  const router = routerConfig(config)
  if (router.enabled && ROUTER_CACHE.models.length > 0) {
    return [{
      key: 'router',
      label: 'LLM Router',
      apiKeyEnv: router.tokenEnv,
      openaiBaseUrl: `${router.baseUrl}/v1`,
      anthropicBaseUrl: router.baseUrl,
      models: [...ROUTER_CACHE.models],
    }]
  }
  const list = Array.isArray(config?.modelHub) && config.modelHub.length > 0
    ? config.modelHub
    : DEFAULT_HUB
  return list
    .filter((item) => item && typeof item.key === 'string' && item.key.trim())
    .map((item) => ({
      key: item.key.trim(),
      label: String(item.label ?? item.key),
      apiKeyEnv: String(item.apiKeyEnv ?? '').trim(),
      openaiBaseUrl: String(item.openaiBaseUrl ?? '').trim(),
      anthropicBaseUrl: String(item.anthropicBaseUrl ?? '').trim(),
      models: (Array.isArray(item.models) ? item.models : []).filter((m) => typeof m === 'string' && m.trim()),
    }))
    .filter((item) => item.models.length > 0)
}

/** 下拉里显示的模型名：`provider/model` 那几家带前缀，codex / claude 用裸 id。 */
export function hubOptions(config, cli) {
  const providers = hubProviders(config)
  const prefixed = cli === 'pi' || cli === 'opencode' || cli === 'kimi'
  const names = []
  for (const provider of providers) {
    for (const model of provider.models) names.push(prefixed ? `${provider.key}/${model}` : model)
  }
  return [...new Set(names)]
}

/** `provider/model` 或裸 id → 命中的通道。 */
export function hubProviderOf(config, model) {
  const wanted = String(model ?? '').trim()
  if (!wanted) return null
  for (const provider of hubProviders(config)) {
    if (provider.models.some((id) => wanted === `${provider.key}/${id}` || wanted === id)) return provider
  }
  return null
}

/** 凭据库里的值（只读，不回显）。 */
export function credentialValue(name) {
  if (!name) return ''
  try {
    const raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const match = raw.match(new RegExp(`^\\s*${name}:\\s*(\\S+)\\s*$`, 'm'))
    if (match && match[1].length > 10) return match[1]
  } catch { /* no store */ }
  return process.env[name] ?? ''
}