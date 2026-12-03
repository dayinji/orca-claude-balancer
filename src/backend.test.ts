import { assert, test } from 'orca/testing'
import { credits, modelQuotas, readUsage, retryAfterMs, USAGE_USER_AGENT } from './backend'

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

/** The usage endpoint's answer, trimmed to the fields the plugin reads (shape as of 2026-12-03). */
function answer(extra: Record<string, unknown> = {}) {
  return {
    five_hour: { utilization: 97.0, resets_at: '2026-12-03T12:30:00.230766+00:00', locked_reason: null },
    seven_day: { utilization: 46.0, resets_at: '2026-12-03T13:00:00.230790+00:00', locked_reason: null },
    extra_usage: {
      is_enabled: true,
      monthly_limit: 20000,
      used_credits: 12050.0,
      currency: 'USD',
      decimal_places: 2,
      disabled_reason: null,
      user_disabled: false,
      spend_limit_reached: false,
      credits_can_pay: 'unknown'
    },
    limits: [
      { kind: 'session', group: 'session', percent: 97, resets_at: '2026-12-03T12:30:00+00:00', scope: null },
      { kind: 'weekly_all', group: 'weekly', percent: 46, resets_at: '2026-12-03T13:00:00+00:00', scope: null },
      {
        kind: 'weekly_scoped',
        group: 'weekly',
        percent: 37,
        percent_precise: 36.9,
        resets_at: '2026-12-03T13:00:00.230982+00:00',
        scope: { model: { id: null, display_name: 'Fable' }, surface: null },
        is_active: false
      }
    ],
    weekly_scoped_shares: [{ limit_index: 2, used_percent_of_weekly: 19, allowance_percent_of_weekly: 50 }],
    ...extra
  }
}

test('reads the Fable weekly quota and usage credits', () => {
  const usage = readUsage(answer())
  assert.equal(usage.fiveHour, 97)
  assert.equal(usage.sevenDay, 46)
  assert.deepEqual(usage.modelQuotas, [{ model: 'Fable', used: 37, resetsAt: Date.parse('2026-12-03T13:00:00.230982Z') }])
  assert.deepEqual(usage.credits, { enabled: true, usable: true, used: 120.5, limit: 200, currency: 'USD' })
})

test('a plan without a model-scoped limit has none; no limits list at all is unknown', () => {
  const body = answer()
  body.limits = body.limits.filter((l) => l.kind !== 'weekly_scoped')
  assert.deepEqual(modelQuotas(body), [])
  assert.equal(modelQuotas({ ...answer(), limits: undefined }), undefined)
  assert.equal('modelQuotas' in readUsage({ ...answer(), limits: undefined }), false)
  // The model is named by display name, whatever the version suffix.
  const renamed: any = answer()
  renamed.limits[2] = { ...renamed.limits[2], scope: { model: { id: 'claude-fable-5-2', display_name: 'Fable 5.2' }, surface: null } }
  assert.equal(modelQuotas(renamed)?.[0].model, 'Fable 5.2')
})

test('usage credits that are off, at their limit or unable to pay cannot pay', () => {
  const off = { is_enabled: false, monthly_limit: null, used_credits: null, currency: null, decimal_places: null, credits_can_pay: 'no', user_disabled: false }
  assert.deepEqual(credits({ extra_usage: off }), { enabled: false, usable: false, used: null, limit: null, currency: null })
  const base = answer().extra_usage
  assert.equal(credits({ extra_usage: { ...base, spend_limit_reached: true } })?.usable, false)
  assert.equal(credits({ extra_usage: { ...base, used_credits: 20000 } })?.usable, false)
  assert.equal(credits({ extra_usage: { ...base, credits_can_pay: 'no' } })?.usable, false)
  assert.equal(credits({ extra_usage: { ...base, user_disabled: true } })?.usable, false)
  // Without extra_usage, `spend` says the same thing.
  const spend = { enabled: true, used: { amount_minor: 3520, currency: 'USD', exponent: 2 }, limit: { amount_minor: 20000, currency: 'USD', exponent: 2 }, disabled_reason: null }
  assert.deepEqual(credits({ spend }), { enabled: true, usable: true, used: 35.2, limit: 200, currency: 'USD' })
  assert.equal(credits({}), undefined)
})
