/**
 * 派塔台版本号唯一来源：package.json 的 `version`。
 *
 * 规范（2026-12-29 统帅定）：派塔台 Linux 版按标准语义化版本 `MAJOR.MINOR.PATCH`
 * 发布，从 `1.0.0` 起；
 *   - MAJOR：不兼容的界面/接口变更
 *   - MINOR：新功能
 *   - PATCH：修 bug
 * 改版本只改 package.json 一处：面板顶栏、左下角、静态资源缓存参数、
 * /dsh-ai-panel/version 都会自动跟着变。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
let cached = null

/** 当前面板版本号（如 "1.0.0"）。读 package.json，读不到退回 "0.0.0"。 */
export function panelVersion() {
  if (cached) return cached
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    cached = String(pkg?.version || '0.0.0').trim() || '0.0.0'
  } catch {
    cached = '0.0.0'
  }
  return cached
}

/** 发行名（左下角与 /version 接口用）。2026-12-29 统帅定：Linux 版就叫 Linux PI TOWER，不再叫 dsh-pi-tower。 */
export const PANEL_EDITION = 'Linux PI TOWER'
