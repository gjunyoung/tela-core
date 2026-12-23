export class CoreError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'CoreError'
    this.code = code
    this.status = options.status || 400
    this.details = options.details
    if (options.cause) this.cause = options.cause
  }
}

export class TelaError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'TelaError'
    this.code = code
    this.status = options.status
    this.upstream = options.upstream || null
    if (options.cause) this.cause = options.cause
  }
}

export function serializeJobError(error) {
  if (error instanceof TelaError) {
    return {
      code: error.code || 'tela_error',
      message: error.message,
      ...(error.upstream ? { upstream: error.upstream } : {}),
    }
  }
  if (error instanceof CoreError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
    }
  }
  return {
    code: 'internal_error',
    message: String((error && error.message) || error || 'Unknown error'),
  }
}
