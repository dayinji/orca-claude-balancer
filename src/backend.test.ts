import { assert, test } from 'orca/testing'
import { retryAfterMs, USAGE_USER_AGENT } from './backend'

const now = Date.parse('2026-12-02T00:00:00Z')

test('reads Retry-After as seconds', () => {
  assert.equal(retryAfterMs('2226', now), 2226_000)
})

test('reads Retry-After as an HTTP date', () => {
  assert.equal(retryAfterMs('Wed, 02 Dec 2026 00:30:00 GMT', now), 30 * 60_000)
})

test('falls back to ten minutes when the header is missing, unreadable or in the past', () => {
  assert.equal(retryAfterMs(null, now), 10 * 60_000)
  assert.equal(retryAfterMs('soon', now), 10 * 60_000)
  assert.equal(retryAfterMs('0', now), 10 * 60_000)
  assert.equal(retryAfterMs('Tue, 01 Dec 2026 00:00:00 GMT', now), 10 * 60_000)
})

test('never waits longer than a day', () => {
  assert.equal(retryAfterMs(String(7 * 24 * 3600), now), 24 * 60 * 60_000)
})

test('asks as Claude Code does', () => {
  assert.match(USAGE_USER_AGENT, /^claude-code\//)
})
