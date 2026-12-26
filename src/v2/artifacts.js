import { existsSync, statSync, createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import { writeJsonAtomic } from './config.js'

const STORE_VERSION = 1
const MAX_TRACKED_ITEMS = 500
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024 // 2 GiB relay cache cap
const DEFAULT_MAX_AGE_MS = 72 * 60 * 60 * 1000 // 72 hours

function noopLogger() {
  return { debug() {}, info() {}, warn() {}, error() {} }
}

function safeFileStem(id) {
  return String(id || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || `item_${Date.now()}`
}

function isFreshEnough(timestampMs, now, maxAgeMs) {
  return Number.isFinite(timestampMs) && now - timestampMs <= maxAgeMs
}

/**
 * Relay cache and ownership registry for generated artifacts.
 *
 * Tela serve keeps video job state and /content URLs in its own process memory.
 * Switching profiles restarts that process, which would otherwise make finished
 * videos (and image URLs) unreachable before the Agent picked them up. Core
 * archives completed outputs into its own cache dir before the old serve exits
 * and serves /content and status reads from that archive once present.
 *
 * This is transport reliability only — nothing here is rendered in the Core GUI.
 */
export class ArtifactStore {
  constructor({
    dataDir,
    cacheDir,
    maxBytes = DEFAULT_MAX_BYTES,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
    fetchImpl = globalThis.fetch,
    logger = noopLogger(),
    onJobSnapshot = null,
  }) {
    this.dataDir = dataDir
    this.cacheDir = cacheDir || path.join(dataDir, 'artifacts')
    this.storeFile = path.join(dataDir, 'artifacts.json')
    this.maxBytes = Math.max(64 * 1024 * 1024, Number(maxBytes) || DEFAULT_MAX_BYTES)
    this.maxAgeMs = Math.max(60 * 1000, Number(maxAgeMs) || DEFAULT_MAX_AGE_MS)
    this.fetchImpl = fetchImpl
    this.logger = logger
    this.onJobSnapshot = onJobSnapshot
    this.videos = new Map()
    this.images = new Map()
    this.inflight = new Map()
    this.harvestPromise = null
    this.persistChain = Promise.resolve()
    this.initialized = false
  }

  filePathFor(fileName) {
    if (!fileName) return null
    const safe = path.basename(fileName)
    return path.join(this.cacheDir, safe)
  }

  resolveExistingPath(entry) {
    if (!entry || !entry.fileName) return null
    const full = this.filePathFor(entry.fileName)
    return full && existsSync(full) ? full : null
  }

  async init() {
    if (this.initialized) return
    await mkdir(this.cacheDir, { recursive: true })
    try {
      const raw = JSON.parse(await readFile(this.storeFile, 'utf8'))
      for (const item of Array.isArray(raw?.videos) ? raw.videos : []) {
        if (item && item.id) this.videos.set(String(item.id), { ...item, id: String(item.id) })
      }
      for (const item of Array.isArray(raw?.images) ? raw.images : []) {
        if (item && item.id) this.images.set(String(item.id), { ...item, id: String(item.id) })
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') this.logger.warn(`[artifacts] could not read artifacts.json: ${error.message}`)
    }
    this.trimMaps()
    await this.prune()
    this.initialized = true
  }

  trimMaps() {
    for (const map of [this.videos, this.images]) {
      if (map.size <= MAX_TRACKED_ITEMS) continue
      const sorted = [...map.values()].sort((a, b) => String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')))
      for (const item of sorted.slice(0, map.size - MAX_TRACKED_ITEMS)) {
        map.delete(item.id)
      }
    }
  }

  serialize() {
    return {
      version: STORE_VERSION,
      videos: [...this.videos.values()],
      images: [...this.images.values()],
    }
  }

  persist() {
    const snapshot = this.serialize()
    this.persistChain = this.persistChain
      .catch(() => undefined)
      .then(() => writeJsonAtomic(this.storeFile, snapshot))
      .catch((error) => this.logger.warn(`[artifacts] persist failed: ${error.message}`))
    return this.persistChain
  }

  flush() {
    return this.persistChain
  }

  /** Wait (bounded) for in-flight background archive downloads, then persist. */
  async drain(timeoutMs = 8000) {
    if (this.inflight.size > 0) {
      let timer
      try {
        await Promise.race([
          Promise.allSettled([...this.inflight.values()]),
          new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs) }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    await this.persistChain.catch(() => undefined)
  }

  /** Register or update a video job metadata snapshot from an engine response. */
  noteVideoJob(jobView, { runtime = null, use = null, activityId = null } = {}) {
    if (!jobView || typeof jobView !== 'object' || !jobView.id) return null
    const id = String(jobView.id)
    const prev = this.videos.get(id) || {}
    const now = new Date().toISOString()
    const next = {
      ...prev,
      id,
      use: use || prev.use || null,
      activityId: activityId || prev.activityId || null,
      profileId: runtime?.profileId !== undefined && runtime?.profileId !== null ? runtime.profileId : (prev.profileId ?? null),
      profileName: runtime?.name || prev.profileName || null,
      runtimeKey: runtime?.key || prev.runtimeKey || null,
      status: jobView.status || prev.status || 'unknown',
      jobView: { ...jobView },
      createdAt: prev.createdAt || now,
      updatedAt: now,
    }
    this.videos.set(id, next)
    this.videos.delete(id)
    this.videos.set(id, next) // keep insertion order fresh for LRU pruning
    this.trimMaps()
    this.persist().catch(() => undefined)
    if (typeof this.onJobSnapshot === 'function') {
      try { this.onJobSnapshot(jobView, { activityId: next.activityId, use: next.use }) } catch { /* ledger best-effort */ }
    }
    return next
  }

  listCachedCompletedVideos(limit = 30) {
    return [...this.videos.values()]
      .filter((entry) => entry.status === 'completed' && entry.jobView)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, Math.max(0, Number(limit) || 30))
      .map((entry) => ({ ...entry.jobView, status: 'completed', progress: 100 }))
  }

  noteImageIds(ids, { runtime = null, use = null, activityId = null } = {}) {
    if (!Array.isArray(ids) || ids.length === 0) return
    const now = new Date().toISOString()
    for (const rawId of ids) {
      const id = String(rawId || '').trim()
      if (!id) continue
      const prev = this.images.get(id) || {}
      const next = {
        ...prev,
        id,
        use: use || prev.use || null,
        activityId: activityId || prev.activityId || null,
        profileId: runtime?.profileId !== undefined && runtime?.profileId !== null ? runtime.profileId : (prev.profileId ?? null),
        profileName: runtime?.name || prev.profileName || null,
        runtimeKey: runtime?.key || prev.runtimeKey || null,
        createdAt: prev.createdAt || now,
        updatedAt: now,
      }
      this.images.set(id, next)
      this.images.delete(id)
      this.images.set(id, next)
    }
    this.trimMaps()
    this.persist().catch(() => undefined)
  }

  getVideo(id) {
    const entry = this.videos.get(String(id || ''))
    if (!entry) return null
    return { ...entry, filePath: this.resolveExistingPath(entry) }
  }

  getImage(id) {
    const entry = this.images.get(String(id || ''))
    if (!entry) return null
    return { ...entry, filePath: this.resolveExistingPath(entry) }
  }

  /** Record a terminal status and attach a cached metadata view for later reads. */
  updateVideoStatus(id, jobView, extra = {}) {
    if (!jobView || typeof jobView !== 'object') return null
    const entry = this.videos.get(String(id))
    if (entry && entry.status === 'completed' && jobView.status !== 'completed') {
      // Never regress a locally archived completed video because a new engine
      // no longer knows about its id.
      return entry
    }
    return this.noteVideoJob(jobView, { ...extra })
  }

  authHeaders(client) {
    const headers = { Accept: '*/*' }
    if (client?.apiKey) headers.Authorization = `Bearer ${client.apiKey}`
    return headers
  }

  async archiveVideo(id, client, jobView = null, { timeoutMs = 90000 } = {}) {
    const key = `video:${id}`
    if (this.inflight.has(key)) return this.inflight.get(key)
    const existing = this.getVideo(id)
    if (existing?.filePath && (!jobView || jobView.status === 'completed')) return existing
    if (!client?.baseUrl) return null

    const run = (async () => {
      const safeStem = safeFileStem(id)
      const fileName = `${safeStem}.mp4`
      const destPath = this.filePathFor(fileName)
      const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`
      const res = await this.fetchImpl(`${client.baseUrl}/v1/videos/${encodeURIComponent(id)}/content`, {
        method: 'GET',
        headers: this.authHeaders(client),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok || !res.body) {
        try { await res.arrayBuffer() } catch { /* discard */ }
        return null
      }
      await mkdir(this.cacheDir, { recursive: true })
      try {
        await pipeline(Readable.fromWeb(res.body), createWriteStream(tmpPath))
        await rename(tmpPath, destPath)
      } catch (error) {
        await rm(tmpPath, { force: true }).catch(() => undefined)
        throw error
      }
      const size = statSync(destPath).size
      const now = new Date().toISOString()
      const prev = this.videos.get(String(id)) || {}
      const view = jobView || prev.jobView || { id: String(id), status: 'completed', progress: 100 }
      const next = {
        ...prev,
        id: String(id),
        status: 'completed',
        jobView: { ...view, id: view.id || String(id), status: 'completed', progress: 100 },
        fileName,
        bytes: size,
        contentType: 'video/mp4',
        archivedAt: now,
        updatedAt: now,
        createdAt: prev.createdAt || now,
      }
      this.videos.delete(String(id))
      this.videos.set(String(id), next)
      await this.persist()
      if (typeof this.onJobSnapshot === 'function') {
        try { this.onJobSnapshot(next.jobView, { activityId: next.activityId, use: next.use }) } catch { /* ledger best-effort */ }
      }
      await this.prune()
      return { ...next, filePath: this.resolveExistingPath(next) }
    })()

    this.inflight.set(key, run)
    try {
      return await run
    } catch (error) {
      this.logger.warn(`[artifacts] archive video ${id} failed: ${error.message}`)
      return null
    } finally {
      this.inflight.delete(key)
    }
  }

  async archiveImage(id, client, { timeoutMs = 60000 } = {}) {
    const key = `image:${id}`
    if (this.inflight.has(key)) return this.inflight.get(key)
    const existing = this.getImage(id)
    if (existing?.filePath) return existing
    if (!client?.baseUrl) return null
    const prev = this.images.get(String(id)) || {}
    // Skip images the engine already evicted (or non-Core jobs) for a few minutes.
    if (prev.lastMissAt && Date.now() - Date.parse(prev.lastMissAt) < 5 * 60 * 1000) return null

    const run = (async () => {
      const safeStem = safeFileStem(id)
      const fileName = `${safeStem}.png`
      const destPath = this.filePathFor(fileName)
      const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`
      const res = await this.fetchImpl(`${client.baseUrl}/v1/images/${encodeURIComponent(id)}/content`, {
        method: 'GET',
        headers: this.authHeaders(client),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok || !res.body) {
        try { await res.arrayBuffer() } catch { /* discard */ }
        this.images.set(String(id), { ...prev, lastMissAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        await this.persist()
        return null
      }
      await mkdir(this.cacheDir, { recursive: true })
      try {
        await pipeline(Readable.fromWeb(res.body), createWriteStream(tmpPath))
        await rename(tmpPath, destPath)
      } catch (error) {
        await rm(tmpPath, { force: true }).catch(() => undefined)
        throw error
      }
      const size = statSync(destPath).size
      const contentType = String(res.headers.get('content-type') || prev.contentType || 'image/png')
      const now = new Date().toISOString()
      const next = {
        ...prev,
        id: String(id),
        fileName,
        bytes: size,
        contentType,
        archivedAt: now,
        updatedAt: now,
        createdAt: prev.createdAt || now,
      }
      this.images.delete(String(id))
      this.images.set(String(id), next)
      await this.persist()
      await this.prune()
      return { ...next, filePath: this.resolveExistingPath(next) }
    })()

    this.inflight.set(key, run)
    try {
      return await run
    } catch (error) {
      this.logger.warn(`[artifacts] archive image ${id} failed: ${error.message}`)
      return null
    } finally {
      this.inflight.delete(key)
    }
  }

  /**
   * Pull completed outputs off a live engine before Core stops or replaces it.
   * Best-effort with a bounded time budget: cache failures never block switching.
   */
  async harvest(client, { budgetMs = 25000, maxVideos = 32, maxImages = 32 } = {}) {
    if (!client?.baseUrl) return { videos: 0, images: 0 }
    if (this.harvestPromise) return this.harvestPromise
    const run = (async () => {
      const started = Date.now()
      let savedVideos = 0
      let savedImages = 0
      const listRes = await this.fetchImpl(`${client.baseUrl}/v1/videos?limit=100`, {
        method: 'GET',
        headers: this.authHeaders(client),
        signal: AbortSignal.timeout(8000),
      })
      if (listRes.ok) {
        const payload = await listRes.json().catch(() => null)
        const list = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload) ? payload : [])
        const completed = list
          .filter((j) => j && j.id && j.status === 'completed')
          .sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0))
        for (const job of completed.slice(0, maxVideos)) {
          if (Date.now() - started > budgetMs) break
          const already = this.getVideo(job.id)
          this.noteVideoJob(job)
          if (!already?.filePath) {
            const saved = await this.archiveVideo(job.id, client, job)
            if (saved?.filePath) savedVideos += 1
          }
        }
      }
      const candidates = [...this.images.values()]
        .filter((item) => isFreshEnough(Date.parse(item.createdAt || ''), Date.now(), this.maxAgeMs))
        .filter((item) => !this.resolveExistingPath(item))
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      for (const item of candidates.slice(0, maxImages)) {
        if (Date.now() - started > budgetMs) break
        const saved = await this.archiveImage(item.id, client)
        if (saved?.filePath) savedImages += 1
      }
      await this.persist()
      if (savedVideos || savedImages) {
        this.logger.info(`[artifacts] harvested ${savedVideos} video(s) and ${savedImages} image(s) before engine switch/stop`)
      }
      return { videos: savedVideos, images: savedImages }
    })().catch((error) => {
      this.logger.warn(`[artifacts] harvest skipped due to error: ${error.message}`)
      return { videos: 0, images: 0 }
    })

    this.harvestPromise = run
    try {
      return await run
    } finally {
      this.harvestPromise = null
    }
  }

  /** Enforce TTL and total byte caps on cached files without deleting metadata. */
  async prune() {
    const now = Date.now()
    const fileEntries = []
    const referencedNames = new Set()
    for (const map of [this.videos, this.images]) {
      for (const entry of map.values()) {
        if (!entry.fileName) continue
        const full = this.filePathFor(entry.fileName)
        if (!existsSync(full)) {
          entry.fileName = null
          entry.bytes = 0
          continue
        }
        referencedNames.add(entry.fileName)
        fileEntries.push(entry)
      }
    }

    const toDelete = new Set()
    let totalBytes = 0
    const kept = []
    for (const entry of fileEntries) {
      const size = Number(entry.bytes || (existsSync(this.filePathFor(entry.fileName)) ? statSync(this.filePathFor(entry.fileName)).size : 0))
      const ageBase = Date.parse(entry.archivedAt || entry.updatedAt || '') || now
      if (now - ageBase > this.maxAgeMs) {
        toDelete.add(entry.fileName)
        entry.fileName = null
        entry.bytes = 0
      } else {
        entry.bytes = size
        totalBytes += size
        kept.push(entry)
      }
    }
    kept.sort((a, b) => String(a.archivedAt || '').localeCompare(String(b.archivedAt || '')))
    for (const entry of kept) {
      if (totalBytes <= this.maxBytes) break
      toDelete.add(entry.fileName)
      totalBytes -= Number(entry.bytes || 0)
      entry.fileName = null
      entry.bytes = 0
    }
    for (const name of toDelete) {
      await rm(this.filePathFor(name), { force: true }).catch(() => undefined)
    }
    await this.persist().catch(() => undefined)
  }
}
