import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { TelaClient } from '../src/tela-client.js'

test('TelaClient.streamVideoEvents parses chunked Tela SSE snapshots', async (t) => {
  let authorization = ''
  let requestedPath = ''
  const server = http.createServer((req, res) => {
    authorization = req.headers.authorization || ''
    requestedPath = req.url || ''
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('event: progress\ndata: {"status":"in_progress","pro')
    setTimeout(() => {
      res.write('gress":40,"preview_available":true}\n\n')
      res.write('event: completed\ndata: {"status":"completed","progress":100}\n\n')
      res.end()
    }, 5)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections?.()
  }))
  const { port } = server.address()
  const client = new TelaClient({ baseUrl: `http://127.0.0.1:${port}`, apiKey: 'secret' })
  const events = []
  for await (const event of client.streamVideoEvents('vid_test_1')) {
    events.push(event)
  }
  assert.equal(requestedPath, '/v1/videos/vid_test_1/events')
  assert.equal(authorization, 'Bearer secret')
  assert.deepEqual(events, [
    { event: 'progress', data: { status: 'in_progress', progress: 40, preview_available: true } },
    { event: 'completed', data: { status: 'completed', progress: 100 } },
  ])
})
