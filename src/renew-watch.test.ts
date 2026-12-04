import { assert, test } from 'orca/testing'
import type { RenewRecord } from './renew'
import { lastFailure, lastProblem, newUnrenewedWatch, storedRenewals, watchUnrenewed, withRenewal } from './renew-watch'

const t0 = Date.parse('2026-12-02T00:00:00Z')
const min = 60_000
const hour = 60 * min
const all = ['a', 'b', 'c']
const read = (state: Record<string, boolean>) => Object.entries(state).map(([id, unrenewed]) => ({ id, unrenewed }))

test('says nothing until an account has gone unrenewed for thirty minutes', () => {
  const w = newUnrenewedWatch()
  assert.deepEqual(watchUnrenewed(w, read({ a: true, b: false }), all, t0), [])
  assert.deepEqual(watchUnrenewed(w, read({ a: true, b: false }), all, t0 + 29 * min), [])
  assert.deepEqual(watchUnrenewed(w, read({ a: true, b: false }), all, t0 + 30 * min), ['a'])
})

test('names every overdue account in one notification, then keeps quiet for six hours', () => {
  const w = newUnrenewedWatch()
  watchUnrenewed(w, read({ a: true, b: true, c: false }), all, t0)
  assert.deepEqual(watchUnrenewed(w, read({ a: true, b: true, c: false }), all, t0 + 31 * min), ['a', 'b'])
  assert.deepEqual(watchUnrenewed(w, read({ a: true, b: true, c: false }), all, t0 + 3 * hour), [])
  assert.deepEqual(watchUnrenewed(w, read({ a: true, b: true, c: false }), all, t0 + 31 * min + 6 * hour), ['a', 'b'])
})

test('an account that joins later is announced once it is overdue itself, with the others', () => {
  const w = newUnrenewedWatch()
  watchUnrenewed(w, read({ a: true, c: false }), all, t0)
  assert.deepEqual(watchUnrenewed(w, read({ a: true, c: false }), all, t0 + 30 * min), ['a'])
  assert.deepEqual(watchUnrenewed(w, read({ a: true, c: true }), all, t0 + 40 * min), [])
  assert.deepEqual(watchUnrenewed(w, read({ a: true, c: true }), all, t0 + 70 * min), ['a', 'c'])
})

test('recovery resets: the next failure waits thirty minutes and is announced again', () => {
  const w = newUnrenewedWatch()
  watchUnrenewed(w, read({ a: true }), all, t0)
  assert.deepEqual(watchUnrenewed(w, read({ a: true }), all, t0 + 30 * min), ['a'])
  assert.deepEqual(watchUnrenewed(w, read({ a: false }), all, t0 + 40 * min), [])
  assert.deepEqual(watchUnrenewed(w, read({ a: true }), all, t0 + 50 * min), [])
  assert.deepEqual(watchUnrenewed(w, read({ a: true }), all, t0 + 80 * min), ['a'])
})

test('an account not read this time keeps its state; a removed account is forgotten', () => {
  const w = newUnrenewedWatch()
  watchUnrenewed(w, read({ a: true }), all, t0)
  // A fast poll reads only the current account, b.
  assert.deepEqual(watchUnrenewed(w, read({ b: false }), all, t0 + 30 * min), ['a'])
  const gone = newUnrenewedWatch()
  watchUnrenewed(gone, read({ a: true }), all, t0)
  assert.deepEqual(watchUnrenewed(gone, [], ['b', 'c'], t0 + hour), [])
})

const entry = (i: number, more: Partial<RenewRecord> = {}): RenewRecord => ({ at: t0 + i, team: 'Account A', result: 'ok', ...more })

test('keeps the last hundred renewals', () => {
  let history: RenewRecord[] = []
  for (let i = 0; i < 130; i++) history = withRenewal(history, entry(i))
  assert.equal(history.length, 100)
  assert.equal(history[0].at, t0 + 30)
  assert.equal(history[99].at, t0 + 129)
})

test('reads back only what looks like a history', () => {
  assert.deepEqual(storedRenewals(null), [])
  assert.deepEqual(storedRenewals('x'), [])
  assert.deepEqual(storedRenewals([entry(1), null, { at: 'x' }, entry(2)]), [entry(1), entry(2)])
})

test('finds why the latest renewal of the named accounts failed', () => {
  const history = [
    entry(1, { result: 'failed', reason: 'old reason' }),
    entry(2, { team: 'Account B', result: 'failed', reason: 'other account' }),
    entry(3, { result: 'failed', reason: '/usage: exit 1: API Error: 500' }),
    entry(4, { result: 'not-yet', reason: 'not a failure' })
  ]
  assert.equal(lastFailure(history, ['Account A']), '/usage: exit 1: API Error: 500')
  assert.equal(lastFailure(history, ['Account C']), null)
  assert.ok(lastFailure([entry(1, { result: 'failed', reason: 'x'.repeat(500) })], ['Account A'])!.length <= 180)
})

test('says when the latest problem was the network, not the renewal', () => {
  const history = [
    entry(1, { result: 'failed', reason: '/usage: exit 1: API Error: 500' }),
    entry(2, { result: 'network', reason: 'network not ready: no reply from api.anthropic.com (ENETUNREACH)' })
  ]
  assert.deepEqual(lastProblem(history, ['Account A']), {
    reason: 'network not ready: no reply from api.anthropic.com (ENETUNREACH)',
    network: true
  })
  assert.deepEqual(lastProblem(history.slice(0, 1), ['Account A']), { reason: '/usage: exit 1: API Error: 500', network: false })
  assert.equal(lastProblem(history, ['Account B']), null)
})
