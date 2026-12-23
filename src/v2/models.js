import { CoreError } from '../errors.js'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

export class ModelRegistry {
  constructor({ engine }) {
    if (!engine || typeof engine.models !== 'function') {
      throw new Error('ModelRegistry requires an engine with models()')
    }
    this.engine = engine
    this.models = []
    this.byId = new Map()
    this.loadedAt = null
    this.payload = null
  }

  async refresh() {
    const payload = await this.engine.models()
    const rows = payload && Array.isArray(payload.data) ? payload.data : null
    if (!rows) {
      throw new CoreError('invalid_tela_models', 'Tela /v1/models did not return an object list', { status: 502 })
    }
    const models = []
    const byId = new Map()
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : ''
      if (!id || byId.has(id)) continue
      const copy = clone(row)
      models.push(copy)
      byId.set(id, copy)
    }
    this.models = models
    this.byId = byId
    this.payload = clone(payload)
    this.loadedAt = new Date().toISOString()
    return this.list()
  }

  async ensureLoaded() {
    if (!this.loadedAt) await this.refresh()
  }

  async list({ refresh = false } = {}) {
    if (refresh || !this.loadedAt) await this.refresh()
    return this.models.map(clone)
  }

  async get(id) {
    await this.ensureLoaded()
    const model = this.byId.get(id)
    if (!model) {
      throw new CoreError('model_not_found', `Tela model not found: ${id}`, { status: 404, details: { model: id } })
    }
    return clone(model)
  }

  invalidate() {
    this.loadedAt = null
  }
}
