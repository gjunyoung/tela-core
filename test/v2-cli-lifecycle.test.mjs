import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { saveV2Config, validateV2Config } from '../src/v2/config.js'
import { waitFor } from './helpers.mjs'

const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'v2', 'cli.js')

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

test('v2 CLI serve exits after Core shutdown API', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tela-core-v2-cli-lifecycle-'))
  const configPath = path.join(root, 'config.json')
  const port = await freePort()
  const config = validateV2Config({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port, token: 'core-token' },
    tela: {
      mode: 'external',
      baseUrl: 'http://127.0.0.1:65534',
      apiKey: 'unused',
    },
    core: { dataDir: root },
  })
  await saveV2Config(configPath, config)
  const child = nodeSpawn(process.execPath, [cliPath, 'serve', '--config', configPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await rm(root, { recursive: true, force: true })
  })
  const url = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      const response = await fetch(`${url}/v1/core/status`, {
        headers: { Authorization: 'Bearer core-token' },
      })
      return response.ok
    } catch {
      return false
    }
  }, { timeoutMs: 10000, intervalMs: 50 })

  const shutdown = await fetch(`${url}/v1/core/shutdown`, {
    method: 'POST',
    headers: { Authorization: 'Bearer core-token' },
  })
  assert.equal(shutdown.status, 202)
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, {
    timeoutMs: 10000,
  })
  assert.equal(child.exitCode, 0, `serve output:\n${output}`)
  await assert.rejects(fetch(`${url}/v1/core/status`, {
    headers: { Authorization: 'Bearer core-token' },
  }))
})
