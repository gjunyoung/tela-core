#!/usr/bin/env node
// Minimal Tela serve stand-in for exercising Tela Core's managed engine
// lifecycle (spawn, API key, health wait, /free, shutdown). It deliberately
// does not load models or allocate GPU resources.
import http from 'node:http'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

const args = process.argv.slice(2)
function argValue(name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

const listen = argValue('--listen') || '127.0.0.1:8765'
const separator = listen.lastIndexOf(':')
const host = listen.slice(0, separator) || '127.0.0.1'
const port = Number(listen.slice(separator + 1))
const apiKey = process.env.TELA_API_KEY || ''

function authorized(req) {
  if (!apiKey) return true
  return req.headers.authorization === `Bearer ${apiKey}`
}

async function discard(req) {
  for await (const _chunk of req) {
    // discard
  }
}

async function readRawBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

const captureFile = process.env.FAKE_TELA_CAPTURE_FILE || ''
async function capture(req) {
  const body = await readRawBody(req)
  if (captureFile) {
    const { appendFileSync } = await import('node:fs')
    appendFileSync(captureFile, JSON.stringify({
      pid: process.pid,
      method: req.method,
      path: (req.url || '').split('?')[0],
      contentType: String(req.headers['content-type'] || ''),
      bodyBase64: body.toString('base64'),
    }) + '\n')
  }
  return body
}

const server = http.createServer((req, res) => {
  void handle(req, res).catch((error) => {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'fake_internal_error', message: error.message } }))
  })
})

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      status: 'ok',
      ready: true,
      version: '0.5.26',
      abi_version: 5,
      gpu: 'fake-managed-engine',
    }))
    return
  }
  if (url.pathname.startsWith('/v1/') || url.pathname === '/free') {
    if (!authorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' })
      res.end(JSON.stringify({ error: { code: 'invalid_api_key', message: 'Invalid API key' } }))
      return
    }
  }
  if (req.method === 'POST' && url.pathname === '/free') {
    await discard(req)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }
  if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
    await capture(req)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG_1X1.toString('base64') }] }))
    return
  }
  if (req.method === 'POST' && url.pathname === '/v1/videos') {
    await capture(req)
    res.writeHead(202, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ id: 'vid_fake', object: 'video', status: 'queued' }))
    return
  }
  if (
    req.method === 'POST' &&
    /^\/v1\/videos\/[^/]+\/remix$/.test(url.pathname)
  ) {
    await capture(req)
    res.writeHead(202, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      id: 'vid_fake_remix',
      object: 'video',
      status: 'queued',
      remixed_from_video_id: 'vid_fake',
    }))
    return
  }
  if (req.method === 'GET' && url.pathname === '/v1/videos') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'vid_fake', status: 'in_progress' }] }))
    return
  }
  if (req.method === 'GET' && /^\/v1\/videos\/[^/]+$/.test(url.pathname)) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ id: url.pathname.split('/')[3], object: 'video', status: 'in_progress' }))
    return
  }
  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: { code: 'not_found', message: `No fake Tela route ${req.method} ${url.pathname}` } }))
}

server.on('error', (error) => {
  console.error(`fake tela engine failed: ${error.message}`)
  process.exit(1)
})

server.listen(port, host, () => {
  console.log(`fake tela engine listening on ${host}:${port}`)
})

function shutdown() {
  server.close(() => process.exit(0))
  const timer = setTimeout(() => process.exit(0), 500)
  timer.unref?.()
}

process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
process.once('SIGBREAK', shutdown)
