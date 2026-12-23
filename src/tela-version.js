import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { CoreError } from './errors.js'

// The Core targets the latest Tela release line. Bump this together with
// engine-plan/API compatibility work when a new Tela version changes behavior.
export const MINIMUM_TELA_VERSION = '0.5.26'

const execFileAsync = promisify(execFile)

export async function probeTelaVersion(exe, { timeoutMs = 5000 } = {}) {
  const { stdout, stderr } = await execFileAsync(exe, ['--version'], {
    timeout: timeoutMs,
    windowsHide: true,
  })
  return `${stdout || ''}${stderr ? `\n${stderr}` : ''}`.trim()
}

export function parseTelaVersion(value) {
  let text = value
  if (value && typeof value === 'object' && typeof value.version === 'string') text = value.version
  if (typeof text !== 'string') return null
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    normalized: `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`,
  }
}

export function compareTelaVersions(a, b) {
  const left = typeof a === 'string' ? parseTelaVersion(a) : a
  const right = typeof b === 'string' ? parseTelaVersion(b) : b
  if (!left || !right) return null
  for (const part of ['major', 'minor', 'patch']) {
    if (left[part] !== right[part]) return left[part] < right[part] ? -1 : 1
  }
  return 0
}

export function isTelaVersionSupported(value) {
  const comparison = compareTelaVersions(value, MINIMUM_TELA_VERSION)
  return comparison !== null && comparison >= 0
}

export function assertTelaVersionSupported(value) {
  const parsed = parseTelaVersion(value)
  if (parsed && isTelaVersionSupported(parsed)) return parsed
  const observed = parsed ? parsed.normalized : (typeof value === 'string' ? value : 'unknown')
  throw new CoreError(
    'tela_version_unsupported',
    `Tela ${observed} is not supported; Tela ${MINIMUM_TELA_VERSION} or newer is required`,
    {
      status: 503,
      details: { observed, required: MINIMUM_TELA_VERSION },
    },
  )
}
