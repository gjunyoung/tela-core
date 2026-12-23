import { TelaError } from './errors.js'

const DEFAULT_HEALTH_TIMEOUT_MS = 2500
const DEFAULT_MODELS_TIMEOUT_MS = 15000
const DEFAULT_IMAGE_TIMEOUT_MS = 600000
const DEFAULT_VIDEO_POLL_TIMEOUT_MS = 15000

export function isTelaHealth(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && typeof value.ready === 'boolean'
    && typeof value.version === 'string'
    && typeof value.abi_version === 'number')
}

function extractUpstreamError(payload, status) {
  const raw = payload && payload.error
  if (raw && typeof raw === 'object') {
    const code = typeof raw.code === 'string' && raw.code ? raw.code : `tela_http_${status}`
    const message = typeof raw.message === 'string' && raw.message
      ? raw.message
      : (typeof raw.code === 'string' && raw.code ? raw.code : `Tela HTTP ${status}`)
    return {
      code,
      message,
      upstream: {
        status,
        type: typeof raw.type === 'string' ? raw.type : undefined,
        code: typeof raw.code === 'string' ? raw.code : undefined,
      },
    }
  }
  if (typeof raw === 'string' && raw) {
    return { code: `tela_http_${status}`, message: raw, upstream: { status } }
  }
  if (payload && typeof payload.message === 'string' && payload.message) {
    return { code: `tela_http_${status}`, message: payload.message, upstream: { status } }
  }
  return { code: `tela_http_${status}`, message: `Tela HTTP ${status}`, upstream: { status } }
}

function parseSseEvent(block) {
  let event = 'message'
  const data = []
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }
  if (!data.length) return null
  const raw = data.join('\n')
  try {
    return { event, data: JSON.parse(raw) }
  } catch {
    return { event, data: raw }
  }
}

export class TelaClient {
  constructor({
    baseUrl,
    apiKey = '',
    fetchImpl = globalThis.fetch,
    imageTimeoutMs = DEFAULT_IMAGE_TIMEOUT_MS,
  } = {}) {
    if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
      throw new TelaError('tela_unavailable', 'Tela base URL is not configured')
    }
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '')
    this.apiKey = String(apiKey || '')
    this.fetchImpl = fetchImpl
    this.imageTimeoutMs = imageTimeoutMs
  }

  _url(pathname) {
    return `${this.baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`
  }

  _headers(initial = {}) {
    const headers = { ...initial }
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`
    return headers
  }

  async _request(pathname, init, {
    timeoutMs = this.imageTimeoutMs,
    fallbackCode = 'tela_error',
  } = {}) {
    let response
    try {
      response = await this.fetchImpl(this._url(pathname), {
        ...init,
        headers: this._headers(init && init.headers),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      const timedOut = error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      throw new TelaError(
        timedOut ? 'tela_timeout' : 'tela_unavailable',
        timedOut
          ? `Tela request timed out after ${timeoutMs} ms`
          : `Tela engine is unreachable at ${this.baseUrl}`,
        { cause: error },
      )
    }
    const text = await response.text()
    let payload = null
    if (text) {
      try {
        payload = JSON.parse(text)
      } catch {
        if (response.ok) {
          throw new TelaError('tela_invalid_response', 'Tela returned a non-JSON response', {
            status: response.status,
          })
        }
      }
    }
    if (!response.ok) {
      const extracted = extractUpstreamError(payload, response.status)
      throw new TelaError(extracted.code || fallbackCode, extracted.message, {
        status: response.status,
        upstream: extracted.upstream,
      })
    }
    return payload
  }

  async health({ timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS } = {}) {
    return this._request('/health', {}, { timeoutMs, fallbackCode: 'tela_health_failed' })
  }

  async models({ timeoutMs = DEFAULT_MODELS_TIMEOUT_MS } = {}) {
    return this._request('/v1/models', {}, { timeoutMs, fallbackCode: 'tela_models_failed' })
  }

  async free({ timeoutMs = 30000 } = {}) {
    return this._request('/free', { method: 'POST', body: '' }, {
      timeoutMs,
      fallbackCode: 'tela_free_failed',
    })
  }

  async generateImage(payload, { timeoutMs = this.imageTimeoutMs } = {}) {
    return this._request('/v1/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    }, { timeoutMs, fallbackCode: 'tela_image_failed' })
  }

  async editImage(formData, { timeoutMs = this.imageTimeoutMs } = {}) {
    return this._request('/v1/images/edits', {
      method: 'POST',
      body: formData,
    }, { timeoutMs, fallbackCode: 'tela_image_edit_failed' })
  }

  async createVideo(formData, { timeoutMs = this.imageTimeoutMs } = {}) {
    return this._request('/v1/videos', {
      method: 'POST',
      body: formData,
    }, { timeoutMs, fallbackCode: 'tela_video_submit_failed' })
  }

  async getVideo(id, { timeoutMs = DEFAULT_VIDEO_POLL_TIMEOUT_MS } = {}) {
    return this._request(`/v1/videos/${encodeURIComponent(id)}`, {}, {
      timeoutMs,
      fallbackCode: 'tela_video_status_failed',
    })
  }

  async getVideoPreview(id, { timeoutMs = DEFAULT_VIDEO_POLL_TIMEOUT_MS } = {}) {
    return this.fetchBinary(`/v1/videos/${encodeURIComponent(id)}/preview`, { timeoutMs })
  }

  async *streamVideoEvents(id, { signal } = {}) {
    let response
    try {
      response = await this.fetchImpl(this._url(`/v1/videos/${encodeURIComponent(id)}/events`), {
        headers: this._headers({ Accept: 'text/event-stream' }),
        ...(signal ? { signal } : {}),
      })
    } catch (error) {
      const aborted = error && (error.name === 'AbortError' || error.name === 'TimeoutError')
      throw new TelaError(
        aborted ? 'tela_timeout' : 'tela_unavailable',
        aborted ? 'Tela video event stream was aborted' : 'Tela video event stream is unreachable',
        { cause: error },
      )
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let payload = null
      if (text) {
        try { payload = JSON.parse(text) } catch { /* ignore malformed error body */ }
      }
      const extracted = extractUpstreamError(payload, response.status)
      throw new TelaError(extracted.code || 'tela_video_events_failed', extracted.message, {
        status: response.status,
        upstream: extracted.upstream,
      })
    }
    if (!response.body) {
      throw new TelaError('tela_invalid_response', 'Tela returned an empty video event stream')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true }).replace(/\r/g, '')
        let boundary
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const event = parseSseEvent(block)
          if (event) yield event
        }
      }
    } finally {
      try { await reader.cancel() } catch { /* stream is already closed */ }
    }
  }

  async deleteVideo(id, { timeoutMs = DEFAULT_VIDEO_POLL_TIMEOUT_MS } = {}) {
    return this._request(`/v1/videos/${encodeURIComponent(id)}`, { method: 'DELETE' }, {
      timeoutMs,
      fallbackCode: 'tela_video_delete_failed',
    })
  }

  async fetchBinary(urlOrPath, { timeoutMs = this.imageTimeoutMs } = {}) {
    const url = new URL(urlOrPath, `${this.baseUrl}/`)
    let response
    try {
      response = await this.fetchImpl(url, {
        headers: this._headers(),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new TelaError('tela_unavailable', 'Could not download a Tela result artifact', { cause: error })
    }
    if (!response.ok) {
      throw new TelaError(`tela_http_${response.status}`, `Tela artifact download failed with HTTP ${response.status}`, {
        status: response.status,
        upstream: { status: response.status },
      })
    }
    return Buffer.from(await response.arrayBuffer())
  }

  async decodeImageResult(payload, { timeoutMs = this.imageTimeoutMs } = {}) {
    const items = payload && Array.isArray(payload.data) ? payload.data : []
    const buffers = []
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      if (typeof item.b64_json === 'string' && item.b64_json) {
        buffers.push(Buffer.from(item.b64_json, 'base64'))
        continue
      }
      if (typeof item.url === 'string' && item.url) {
        const dataUrl = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(item.url)
        if (dataUrl) {
          buffers.push(Buffer.from(dataUrl[1], 'base64'))
          continue
        }
        buffers.push(await this.fetchBinary(item.url, { timeoutMs }))
      }
    }
    if (!buffers.length) {
      throw new TelaError('tela_invalid_response', 'Tela returned no image data')
    }
    return buffers
  }
}
