import test from 'node:test'
import assert from 'node:assert/strict'
import { ModelRegistry } from '../src/v2/models.js'

test('v2 model registry discovers and caches the official /v1/models list', async () => {
  let calls = 0
  const engine = {
    async models() {
      calls += 1
      return {
        object: 'list',
        data: [
          {
            id: 'minimax-h3-ref2va.safetensors',
            object: 'model',
            capabilities: ['t2v', 'i2v', 'ref2v'],
            upscaler: false,
          },
          {
            id: 'relayvsr.safetensors',
            object: 'model',
            capabilities: ['upscale'],
            upscaler: true,
          },
        ],
      }
    },
  }
  const registry = new ModelRegistry({ engine })
  const first = await registry.list()
  assert.equal(calls, 1)
  assert.equal(first.length, 2)
  assert.equal(first[0].id, 'minimax-h3-ref2va.safetensors')
  const second = await registry.list()
  assert.equal(calls, 1, 'the list is cached after discovery')
  assert.deepEqual(second, first)
  assert.equal((await registry.get('relayvsr.safetensors')).upscaler, true)
  await registry.list({ refresh: true })
  assert.equal(calls, 2)
  await assert.rejects(
    () => registry.get('missing.safetensors'),
    (error) => error.code === 'model_not_found' && error.status === 404,
  )
})

test('v2 model registry rejects invalid Tela model listings', async () => {
  const registry = new ModelRegistry({
    engine: {
      async models() {
        return { data: 'not-an-array' }
      },
    },
  })
  await assert.rejects(
    () => registry.list(),
    (error) => error.code === 'invalid_tela_models' && error.status === 502,
  )
})
