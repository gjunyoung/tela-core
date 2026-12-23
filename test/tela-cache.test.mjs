import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { defaultTelaCacheDir, telaCacheEnv } from '../src/v2/tela-cache.js'

test('Tela cache defaults beside the Tela install and honors an explicit directory', () => {
  const installedExe = path.resolve('D:\\Tela\\bin\\tela.exe')
  const installedCache = path.join(path.dirname(path.dirname(installedExe)), 'cache')
  assert.equal(defaultTelaCacheDir(installedExe), installedCache)
  assert.equal(
    defaultTelaCacheDir(path.resolve('D:\\Tela\\tela.exe')),
    path.join(path.dirname(path.resolve('D:\\Tela\\tela.exe')), 'cache'),
  )
  assert.deepEqual(telaCacheEnv({ exe: installedExe }), {
    TELA_CACHE: installedCache,
    TELA_SPILL_DIR: path.join(installedCache, 'spill'),
  })

  const explicit = path.resolve('D:\\Other Drive\\tela-cache')
  assert.deepEqual(telaCacheEnv({ exe: installedExe, cacheDir: explicit }), {
    TELA_CACHE: explicit,
    TELA_SPILL_DIR: path.join(explicit, 'spill'),
  })
  assert.deepEqual(telaCacheEnv({}), {})
})
