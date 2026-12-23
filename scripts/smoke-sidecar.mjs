#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const exe = path.join(root, 'dist', 'tela-core.exe')
if (!existsSync(exe)) {
  console.error(`sidecar not found: ${exe}\nRun: npm run build:sidecar`)
  process.exit(1)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

async function main() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tela-core-sidecar-'))
  const port = await freePort()
  const configPath = path.join(directory, 'config.json')
  await writeFile(configPath, JSON.stringify({
    schemaVersion: 2,
    server: { host: '127.0.0.1', port, token: 'core-token' },
    tela: {
      mode: 'external',
      baseUrl: 'http://127.0.0.1:65534',
      apiKey: 'unused',
    },
    core: { dataDir: directory },
  }), 'utf8')

  const child = spawn(exe, ['serve', '--config', configPath], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  let exited = false
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code) => {
      exited = true
      resolve(code)
    })
  })
  try {
    const baseUrl = `http://127.0.0.1:${port}`
    let ready = false
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      if (exited) throw new Error(`sidecar exited before becoming ready\n${output}`)
      try {
        const response = await fetch(`${baseUrl}/v1/core/status`, {
          headers: { Authorization: 'Bearer core-token' },
        })
        if (response.ok) {
          ready = true
          break
        }
      } catch {
        // not listening yet
      }
      await sleep(50)
    }
    if (!ready) throw new Error(`sidecar did not become ready\n${output}`)
    const shutdown = await fetch(`${baseUrl}/v1/core/shutdown`, {
      method: 'POST',
      headers: { Authorization: 'Bearer core-token' },
    })
    if (shutdown.status !== 202) {
      throw new Error(`shutdown returned HTTP ${shutdown.status}\n${output}`)
    }
    const code = await Promise.race([
      exitPromise,
      sleep(15000).then(() => { throw new Error(`sidecar did not exit\n${output}`) }),
    ])
    if (code !== 0) throw new Error(`sidecar exited with code ${code}\n${output}`)
    console.log(`sidecar smoke ok: served on ${baseUrl} and exited 0`)
  } finally {
    if (!exited) child.kill()
    await rm(directory, { recursive: true, force: true })
  }
}

await main()
