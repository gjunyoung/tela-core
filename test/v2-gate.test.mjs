import test from 'node:test'
import assert from 'node:assert/strict'
import { RequestGate } from '../src/v2/gate.js'

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('v2 request gate lets requests run concurrently but blocks them for an exclusive task', async () => {
  const gate = new RequestGate()
  await gate.enterRequest()
  await gate.enterRequest()
  let exclusiveEntered = false
  const exclusive = gate.enterExclusive().then(() => { exclusiveEntered = true })
  await tick()
  assert.equal(exclusiveEntered, false)
  gate.leaveRequest()
  await tick()
  assert.equal(exclusiveEntered, false)
  gate.leaveRequest()
  await exclusive
  assert.equal(exclusiveEntered, true)

  let requestEntered = false
  const request = gate.enterRequest().then(() => { requestEntered = true })
  await tick()
  assert.equal(requestEntered, false, 'new requests must wait behind an exclusivity owner')
  gate.leaveExclusive()
  await request
  assert.equal(requestEntered, true)
  gate.leaveRequest()
})

test('v2 request gate does not let new requests jump a waiting exclusive task', async () => {
  const gate = new RequestGate()
  await gate.enterRequest()
  let exclusiveEntered = false
  const exclusive = gate.enterExclusive().then(() => { exclusiveEntered = true })
  await tick()
  let queuedRequestEntered = false
  const queuedRequest = gate.enterRequest().then(() => { queuedRequestEntered = true })
  await tick()
  gate.leaveRequest()
  await exclusive
  assert.equal(exclusiveEntered, true)
  assert.equal(queuedRequestEntered, false)
  gate.leaveExclusive()
  await queuedRequest
  assert.equal(queuedRequestEntered, true)
  gate.leaveRequest()
})
