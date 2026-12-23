import test from 'node:test'
import assert from 'node:assert/strict'
import { applyCurrentLoras, isGenerationRequest } from '../src/v2/lora-options.js'

const loras = [
  { file: 'C:\\models\\loras\\style.safetensors' },
  { file: 'C:\\models\\loras\\detail.safetensors', strength: '0.7', mode: 'branch' },
]

test('generation detection covers image and video POST routes only', () => {
  assert.equal(isGenerationRequest('POST', '/v1/images/generations'), true)
  assert.equal(isGenerationRequest('POST', '/v1/images/edits'), true)
  assert.equal(isGenerationRequest('POST', '/v1/videos'), true)
  assert.equal(isGenerationRequest('POST', '/v1/videos/vid_1/remix'), true)
  assert.equal(isGenerationRequest('GET', '/v1/videos'), false)
  assert.equal(isGenerationRequest('POST', '/v1/videos/vid_1'), false)
  assert.equal(isGenerationRequest('POST', '/v1/models'), false)
})

test('JSON generation requests append the current LoRA stack', () => {
  const body = Buffer.from(JSON.stringify({
    prompt: 'test',
    options: ['steps=8'],
  }))
  const applied = applyCurrentLoras({
    method: 'POST',
    pathname: '/v1/images/generations',
    contentType: 'application/json; charset=utf-8',
    body,
    loras,
  })
  const parsed = JSON.parse(applied.toString('utf8'))
  assert.deepEqual(parsed.options, [
    'steps=8',
    'lora=none',
    'lora=C:\\models\\loras\\style.safetensors',
    'lora=C:\\models\\loras\\detail.safetensors:0.7:branch',
  ])
})

test('JSON requests without options receive the current stack', () => {
  const applied = applyCurrentLoras({
    method: 'POST',
    pathname: '/v1/videos',
    contentType: 'application/json',
    body: Buffer.from('{"prompt":"test"}'),
    loras: [],
  })
  assert.deepEqual(JSON.parse(applied.toString('utf8')).options, ['lora=none'])
})

test('multipart generation requests receive options form fields', () => {
  const boundary = 'test-boundary'
  const body = Buffer.from(
    `--${boundary}\r\n`
    + 'Content-Disposition: form-data; name="prompt"\r\n\r\n'
    + 'test\r\n'
    + `--${boundary}--\r\n`,
  )
  const applied = applyCurrentLoras({
    method: 'POST',
    pathname: '/v1/images/edits',
    contentType: `multipart/form-data; boundary=${boundary}`,
    body,
    loras: [{ file: 'C:\\models\\loras\\style.safetensors' }],
  })
  const text = applied.toString('latin1')
  assert.match(text, /name="options"\r\n\r\nlora=none\r\n/)
  assert.match(text, /name="options"\r\n\r\nlora=C:\\models\\loras\\style\.safetensors\r\n/)
  assert.ok(text.endsWith(`--${boundary}--\r\n`))
})

test('multipart boundaries keep their original case', () => {
  const boundary = '----WebKitFormBoundaryAbCdEf'
  const body = Buffer.from(
    `--${boundary}\r\n`
    + 'Content-Disposition: form-data; name="prompt"\r\n\r\n'
    + 'test\r\n'
    + `--${boundary}--\r\n`,
  )
  const applied = applyCurrentLoras({
    method: 'POST',
    pathname: '/v1/videos',
    contentType: `multipart/form-data; boundary=${boundary}`,
    body,
    loras: [{ file: 'C:\\models\\loras\\style.safetensors' }],
  })
  const text = applied.toString('latin1')
  assert.match(text, /name="options"\r\n\r\nlora=none\r\n/)
  assert.ok(text.endsWith(`--${boundary}--\r\n`))
})

test('non-generation endpoints are left unchanged', () => {
  const body = Buffer.from('{"prompt":"test"}')
  const applied = applyCurrentLoras({
    method: 'POST',
    pathname: '/v1/models',
    contentType: 'application/json',
    body,
    loras,
  })
  assert.equal(applied, body)
})
