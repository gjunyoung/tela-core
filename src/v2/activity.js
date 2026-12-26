import crypto from 'node:crypto'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { writeJsonAtomic } from './config.js'

const STORE_VERSION = 1
const DEFAULT_MAX_ITEMS = 500
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'canceled', 'interrupted'])
const VALID_STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'canceled', 'interrupted'])

function noopLogger() {
  return { debug() {}, info() {}, warn() {}, error() {} }
}

function cleanText(value, maxLen = 120) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text ? text.slice(0, maxLen) : null
}

function cleanErrorSummary(raw, fallbackCode = 'request_failed') {
  if (!raw) return null
  let code = fallbackCode
  let message = ''
  if (typeof raw === 'string') {
    message = raw
  } else if (typeof raw === 'object') {
    if (typeof raw.code === 'string' && raw.code) code = raw.code
    message = typeof raw.message === 'string' ? raw.message
      : (typeof raw.error === 'string' ? raw.error : '')
  }
  message = cleanText(message, 500) || fallbackCode
  return { code: cleanText(code, 80) || fallbackCode, message }
}

/**
 * Metadata-only activity ledger for Agent HTTP generation requests passing
 * through Core. Stores no images or videos and never renders previews; the GUI
 * shows plain text status, rule attribution and error summaries.
 */
export class ActivityLedger {
  constructor({ dataDir, maxItems = DEFAULT_MAX_ITEMS, logger = noopLogger() }) {
    this.dataDir = dataDir
    this.storeFile = path.join(dataDir, 'activity.json')
    this.maxItems = Math.min(2000, Math.max(50, Number(maxItems) || DEFAULT_MAX_ITEMS))
    this.logger = logger
    this.items = []
    this.byId = new Map()
    this.byJobId = new Map()
    this.persistChain = Promise.resolve()
    this.persistTimer = null
    this.initialized = false
  }

  async init() {
    if (this.initialized) return
    try {
      const raw = JSON.parse(await readFile(this.storeFile, 'utf8'))
      this.items = Array.isArray(raw?.items) ? raw.items.filter((x) => x && x.id).slice(0, this.maxItems) : []
    } catch (error) {
      if (error?.code !== 'ENOENT') this.logger.warn(`[activity] could not read activity.json: ${error.message}`)
      this.items = []
    }
    this.rebuildIndexes()
    const now = new Date().toISOString()
    let interrupted = 0
    for (const item of this.items) {
      if (!TERMINAL_STATUSES.has(item.status)) {
        item.status = 'interrupted'
        item.finishedAt = item.finishedAt || now
        if (item.durationMs === null || item.durationMs === undefined) {
          item.durationMs = Math.max(0, Date.parse(item.finishedAt) - Date.parse(item.startedAt || item.finishedAt))
        }
        item.error = item.error || { code: 'core_restarted', message: 'Core 重启前该请求仍在进行中，结果未在台账确认。' }
        interrupted += 1
      }
    }
    this.initialized = true
    if (interrupted) await this.persistNow()
  }

  rebuildIndexes() {
    this.byId.clear()
    this.byJobId.clear()
    for (const item of this.items) {
      this.byId.set(item.id, item)
      if (item.jobId) this.byJobId.set(String(item.jobId), item)
    }
  }

  persistNow() {
    clearTimeout(this.persistTimer)
    this.persistTimer = null
    const snapshot = { version: STORE_VERSION, items: [...this.items] }
    this.persistChain = this.persistChain
      .catch(() => undefined)
      .then(() => writeJsonAtomic(this.storeFile, snapshot))
      .catch((error) => this.logger.warn(`[activity] persist failed: ${error.message}`))
    return this.persistChain
  }

  schedulePersist() {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistNow()
    }, 150)
    this.persistTimer.unref?.()
  }

  async flush() {
    clearTimeout(this.persistTimer)
    this.persistTimer = null
    await this.persistNow()
    await this.persistChain
  }

  begin({
    kind = 'request',
    use = null,
    method = 'POST',
    path: routePath = '',
    client = 'http',
    profileId = null,
    profileName = null,
    profileSource = 'default',
  } = {}) {
    const nowMs = Date.now()
    const item = {
      id: `act_${nowMs.toString(36)}_${crypto.randomBytes(5).toString('hex')}`,
      kind,
      use: cleanText(use, 60),
      method,
      path: cleanText(routePath, 200) || '',
      client: cleanText(client, 60) || 'http',
      profileId: cleanText(profileId, 80),
      profileName: cleanText(profileName, 120),
      profileSource: profileSource === 'explicit' ? 'explicit' : 'default',
      status: 'running',
      jobId: null,
      progress: null,
      startedAt: new Date(nowMs).toISOString(),
      finishedAt: null,
      durationMs: null,
      file: null,
      error: null,
    }
    this.items.unshift(item)
    if (this.items.length > this.maxItems) {
      const removed = this.items.splice(this.maxItems)
      for (const old of removed) {
        this.byId.delete(old.id)
        if (old.jobId && this.byJobId.get(String(old.jobId))?.id === old.id) this.byJobId.delete(String(old.jobId))
      }
    }
    this.byId.set(item.id, item)
    this.schedulePersist()
    return item
  }

  update(id, patch = {}) {
    const item = this.byId.get(String(id || ''))
    if (!item) return null
    if (patch.status && VALID_STATUSES.has(patch.status)) item.status = patch.status
    if (patch.jobId !== undefined && patch.jobId !== null) {
      item.jobId = String(patch.jobId)
      this.byJobId.set(item.jobId, item)
    }
    if (patch.progress !== undefined) {
      item.progress = Number.isFinite(Number(patch.progress)) ? Number(patch.progress) : null
    }
    if (patch.profileId !== undefined) item.profileId = cleanText(patch.profileId, 80)
    if (patch.profileName !== undefined) item.profileName = cleanText(patch.profileName, 120)
    if (patch.file !== undefined) {
      const f = cleanText(patch.file, 1024)
      item.file = f && path.isAbsolute(f) ? f : item.file
    }
    if (patch.error !== undefined) item.error = cleanErrorSummary(patch.error)
    if (TERMINAL_STATUSES.has(item.status)) {
      if (!item.finishedAt) item.finishedAt = new Date().toISOString()
      if (item.durationMs === null || item.durationMs === undefined) {
        item.durationMs = Math.max(0, Date.parse(item.finishedAt) - Date.parse(item.startedAt))
      }
    } else {
      item.finishedAt = null
      item.durationMs = null
    }
    this.schedulePersist()
    return item
  }

  updateByJobId(jobId, patch = {}) {
    if (!jobId) return null
    return this.update(this.byJobId.get(String(jobId))?.id, patch)
  }

  attachActivityToJob(activityId, jobId) {
    if (!activityId || !jobId) return null
    return this.update(activityId, { jobId })
  }

  /** Apply a polled official video job view to both its ledger row and timestamps. */
  applyVideoView(jobView, activityIdHint = null) {
    if (!jobView || typeof jobView !== 'object' || !jobView.id) return null
    const jobId = String(jobView.id)
    let item = this.byJobId.get(jobId) || null
    if (!item && activityIdHint) {
      item = this.byId.get(String(activityIdHint)) || null
      if (item) this.update(item.id, { jobId })
    }
    if (!item) return null
    const map = {
      queued: 'queued',
      in_progress: 'running',
      running: 'running',
      completed: 'succeeded',
      succeeded: 'succeeded',
      failed: 'failed',
      canceled: 'canceled',
      cancelled: 'canceled',
    }
    const mapped = map[String(jobView.status || '')] || null
    const patch = {}
    if (mapped) patch.status = mapped
    if (jobView.progress !== undefined) patch.progress = jobView.progress
    if (mapped === 'failed' || mapped === 'canceled') {
      patch.error = jobView.error || { code: `video_${jobView.status}`, message: `Video job ${jobView.status}` }
    }
    return this.update(item.id, patch)
  }

  reportDelivery({ activityId = null, jobId = null, file = '' } = {}) {
    const f = cleanText(file, 1024)
    if (!f || !path.isAbsolute(f)) return null
    if (activityId && this.byId.has(String(activityId))) {
      this.update(activityId, { file: f })
      if (!TERMINAL_STATUSES.has(this.byId.get(String(activityId)).status)) {
        this.update(activityId, { status: 'succeeded' })
      }
      return this.byId.get(String(activityId))
    }
    if (jobId && this.byJobId.has(String(jobId))) {
      this.update(this.byJobId.get(String(jobId)).id, { file: f })
      return this.byJobId.get(String(jobId))
    }
    return null
  }

  list({ limit = 200, status = '', use = '' } = {}) {
    const max = Math.min(this.maxItems, Math.max(1, Number(limit) || 200))
    const st = String(status || '').trim()
    const us = String(use || '').trim()
    return this.items
      .filter((item) => (!st || item.status === st) && (!us || item.use === us))
      .slice(0, max)
      .map((item) => ({ ...item }))
  }
}
