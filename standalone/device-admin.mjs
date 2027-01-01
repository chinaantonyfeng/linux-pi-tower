#!/usr/bin/env node
/**
 * 派塔台 · 设备授权管理（本机 CLI，2027-01-01）
 *
 * 用途：新设备第一次访问派塔台需要先授权。本机（127.0.0.1）可以：
 *   node standalone/device-admin.mjs pending            # 看待批准的申请（申请码 + 设备名 + IP）
 *   node standalone/device-admin.mjs list               # 看已授权设备
 *   node standalone/device-admin.mjs approve <申请码>    # 批准（例：approve A7K2-9M4Q）
 *   node standalone/device-admin.mjs reject  <申请码>    # 拒绝
 *   node standalone/device-admin.mjs revoke  <设备id>    # 吊销已授权设备
 *
 * 走本机 HTTP 接口（127.0.0.1:3111），改的是运行中服务的同一份内存状态，不用重启。
 * 端口可用 PI_TOWER_PORT 覆盖；也可用 --port 指定。
 */
const args = process.argv.slice(2)
let port = Number(process.env.PI_TOWER_PORT || 3111)
const rest = []
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--port' && args[i + 1]) { port = Number(args[i + 1]); i += 1; continue }
  rest.push(args[i])
}
const cmd = rest[0] || 'pending'
const arg = rest[1] || ''
const BASE = `http://127.0.0.1:${port}`

function fmt(ms) {
  if (!ms) return '—'
  try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }) } catch { return String(ms) }
}

async function call(pathname, method = 'GET', body) {
  const res = await fetch(BASE + pathname, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

async function main() {
  if (cmd === 'pending' || cmd === 'list') {
    const data = await call('/dsh-ai-panel/auth/devices')
    if (cmd === 'pending') {
      if (!data.pending.length) { console.log('没有待批准的申请'); return }
      for (const item of data.pending) {
        console.log(`${item.code}  ${item.name || '设备'}  IP ${item.ip || '—'}  ${fmt(item.createdAt)}  ${item.ua || ''}`)
      }
      console.log('\n批准：node standalone/device-admin.mjs approve <申请码>')
      return
    }
    if (!data.devices.length) { console.log('还没有授权任何设备'); return }
    for (const d of data.devices) {
      console.log(`${d.id}  ${d.name || '设备'}  授权 ${fmt(d.approvedAt)}  最后使用 ${fmt(d.lastSeenAt)}  IP ${d.lastIp || '—'}`)
    }
    return
  }
  if (cmd === 'approve') {
    if (!arg) { console.error('用法：device-admin.mjs approve <申请码>'); process.exit(1) }
    const data = await call('/dsh-ai-panel/auth/devices/approve', 'POST', { code: arg })
    console.log(`已批准：${data.device?.name || arg}（设备 id ${data.device?.id || '?'}）`)
    return
  }
  if (cmd === 'reject') {
    if (!arg) { console.error('用法：device-admin.mjs reject <申请码>'); process.exit(1) }
    await call('/dsh-ai-panel/auth/devices/reject', 'POST', { code: arg })
    console.log('已拒绝')
    return
  }
  if (cmd === 'revoke') {
    if (!arg) { console.error('用法：device-admin.mjs revoke <设备id>'); process.exit(1) }
    await call('/dsh-ai-panel/auth/devices/revoke', 'POST', { id: arg })
    console.log('已吊销（该设备的登录 cookie 立刻失效）')
    return
  }
  console.error('未知命令。用法：device-admin.mjs pending|list|approve <码>|reject <码>|revoke <id>')
  process.exit(1)
}

main().catch((error) => { console.error('失败：' + (error?.message || error)); process.exit(1) })
