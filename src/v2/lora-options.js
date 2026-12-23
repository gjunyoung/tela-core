import { formatLoraSpec } from './loras.js'

const GENERATION_PATH = /^\/v1\/(?:images\/(?:generations|edits)|videos(?:\/[^/]+\/remix)?)$/

export function isGenerationRequest(method, pathname) {
  return method === 'POST' && GENERATION_PATH.test(pathname)
}

function loraOptions(loras) {
  return ['lora=none', ...loras.map((entry) => `lora=${formatLoraSpec(entry)}`)]
}

function injectJson(body, options) {
  let parsed
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    return body
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return body
  if (parsed.options === undefined) {
    parsed.options = [...options]
  } else if (Array.isArray(parsed.options)) {
    parsed.options = [...parsed.options, ...options]
  } else {
    return body
  }
  return Buffer.from(JSON.stringify(parsed))
}

function multipartBoundary(contentType) {
  const match = /(?:^|;)\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)
  const boundary = match ? (match[1] ?? match[2]).trim() : ''
  return boundary || null
}

function injectMultipart(body, boundary, options) {
  const closing = Buffer.from(`--${boundary}--`)
  const index = body.lastIndexOf(closing)
  if (index < 0) return body
  const fields = options.map((option) => Buffer.from(
    `--${boundary}\r\n`
    + 'Content-Disposition: form-data; name="options"\r\n'
    + `\r\n${option}\r\n`,
  ))
  return Buffer.concat([body.subarray(0, index), ...fields, body.subarray(index)])
}

export function applyCurrentLoras({
  method,
  pathname,
  contentType,
  body,
  loras = [],
}) {
  if (!Buffer.isBuffer(body) || body.length === 0) return body
  if (!isGenerationRequest(method, pathname)) return body
  const options = loraOptions(loras)
  const rawType = String(contentType || '')
  const type = rawType.toLowerCase()
  if (type.startsWith('application/json')) return injectJson(body, options)
  if (type.startsWith('multipart/form-data')) {
    const boundary = multipartBoundary(rawType)
    return boundary ? injectMultipart(body, boundary, options) : body
  }
  return body
}
