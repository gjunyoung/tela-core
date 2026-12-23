#!/usr/bin/env node
// Stand-in for official Tela CLI-only commands used by Core v2 task tests.
const [command, ...args] = process.argv.slice(2)
const allowed = new Set(['render', 'refmod', 'pull', 'quantize', 'doctor'])

function valueFor(name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

if (!allowed.has(command)) {
  process.stderr.write(`fake tela cli: unsupported command ${command}\n`)
  process.exit(2)
}

const sleepMs = Math.max(0, Number(valueFor('--sleep-ms')) || 0)
const fail = args.includes('--fail')

setTimeout(() => {
  if (fail) {
    process.stderr.write(`fake tela cli: ${command} failed\n`)
    process.exit(3)
  }
  if (command === 'doctor') {
    process.stdout.write(`${JSON.stringify({ status: 'ok', version: '0.5.26', gpu: 'fake' })}\n`)
  } else {
    process.stdout.write(`fake tela ${command} ok ${args.join(' ')}\n`)
  }
  process.exit(0)
}, sleepMs)
