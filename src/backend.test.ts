import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { assert, test } from 'orca/testing'
import { credits, modelQuotas, readUsage, realBackend, resetRateLimits, retryAfterMs, setNetworkRetry, signInExpiry, useCredentialSource, USAGE_USER_AGENT } from './backend'
import { setLang } from './i18n'
import { orcaCliFallback } from './platform'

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

/** A config dir in a temporary folder with a made-up `.credentials.json` (never a real one). */
async function fakeHome(credentials: unknown, sub = ''): Promise<string> {
  const home = await mkdtemp(`${tmpdir()}/claude-balancer-test-`)
  if (sub) await mkdir(`${home}/${sub}`, { recursive: true })
  await writeFile(`${home}/${sub ? `${sub}/` : ''}.credentials.json`, JSON.stringify(credentials))
  return home
}

test('on Windows the sign-in is read from .credentials.json, and only its token is sent, to the usage endpoint', async () => {
  setLang('en')
  useCredentialSource('file')
  resetRateLimits()
  const expiresAt = Date.now() + 5 * 3600_000
  const home = await fakeHome({ claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt, scopes: [] } })
  const older = await fakeHome({ claudeAiOauth: { accessToken: 'fake-older', expiresAt } }, '.claude')
  const empty = await mkdtemp(`${tmpdir()}/claude-balancer-test-`)
  const realFetch = globalThis.fetch
  const asked: { url: string; auth: string | null }[] = []
  globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
    asked.push({ url: String(url), auth: init.headers.Authorization ?? null })
    return new Response(JSON.stringify(answer()), { status: 200 })
  }) as unknown as typeof fetch
  try {
    assert.deepEqual(await signInExpiry(home), { expiresAt, signInExpiresAt: null })
    const usage = await realBackend.usage({ id: 'a', team: 'Team a', home, organizationUuid: null })
    assert.equal(usage.fiveHour, 97)
    assert.equal(usage.error, undefined)
    assert.deepEqual(asked, [{ url: 'https://api.anthropic.com/api/oauth/usage', auth: 'Bearer fake-access' }])
    assert.ok(!JSON.stringify(usage).includes('fake-'))
    // A config dir whose sign-in sits in its .claude folder, as Claude Code also looks.
    assert.equal((await realBackend.usage({ id: 'b', team: 'Team b', home: older, organizationUuid: null })).fiveHour, 97)
    assert.equal(asked[1].auth, 'Bearer fake-older')
    const none = await realBackend.usage({ id: 'c', team: 'Team c', home: empty, organizationUuid: null })
    assert.equal(none.errorKind, 'auth')
    assert.match(none.error ?? '', /no sign-in found in \.credentials\.json/)
    assert.equal(asked.length, 2, 'nothing is asked without a sign-in')
  } finally {
    globalThis.fetch = realFetch
    useCredentialSource(process.platform === 'darwin' ? 'keychain' : 'file')
    setLang('zh')
    for (const dir of [home, older, empty]) await rm(dir, { recursive: true, force: true })
  }
})

test("without ORCA_CLI_COMMAND, Orca's command line is found next to Orca.exe on Windows", () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }
  assert.equal(orcaCliFallback(env, 'win32', 'D:\\Apps\\orca\\Orca.exe'), 'D:\\Apps\\orca\\resources\\bin\\orca.exe')
  assert.equal(orcaCliFallback(env, 'win32', 'C:\\node\\node.exe'), 'C:\\Users\\u\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe')
  assert.equal(orcaCliFallback({}, 'win32', 'C:\\node\\node.exe'), null, 'no LOCALAPPDATA: no fallback, never \\Programs\\orca at the drive root')
  assert.equal(orcaCliFallback({}, 'win32', 'D:\\Apps\\orca\\Orca.exe'), 'D:\\Apps\\orca\\resources\\bin\\orca.exe')
  assert.equal(orcaCliFallback(env, 'darwin', '/Applications/Orca.app/Contents/MacOS/Orca'), '/Applications/Orca.app/Contents/Resources/bin/orca')
})

/** A usage read on a fake sign-in (file, as on Windows) with `fetch` replaced; the network retry's
 *  wait shortened. */
async function readWith(fake: () => Promise<Response>) {
  setLang('en')
  useCredentialSource('file')
  resetRateLimits()
  setNetworkRetry(1)
  const home = await fakeHome({ claudeAiOauth: { accessToken: 'fake-access', expiresAt: Date.now() + 5 * 3600_000, scopes: [] } })
  const realFetch = globalThis.fetch
  let asked = 0
  globalThis.fetch = (async () => {
    asked++
    return fake()
  }) as unknown as typeof fetch
  try {
    const usage = await realBackend.usage({ id: 'a', team: 'Team a', home, organizationUuid: null })
    return { usage, asked }
  } finally {
    globalThis.fetch = realFetch
    setNetworkRetry(3000)
    useCredentialSource(process.platform === 'darwin' ? 'keychain' : 'file')
    setLang('zh')
    await rm(home, { recursive: true, force: true })
  }
}

const refused = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 160.79.104.10:443'), { code: 'ECONNREFUSED' }) })
const notFound = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.anthropic.com'), { code: 'ENOTFOUND' }) })
const timedOut = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')

test('no network (refused, no DNS, timed out): asked twice, then the account reads as a network error; nothing is thrown', async () => {
  for (const error of [refused, notFound, timedOut]) {
    const { usage, asked } = await readWith(async () => {
      throw error()
    })
    assert.equal(asked, 2)
    assert.equal(usage.errorKind, 'network')
    assert.equal(usage.error, 'network request failed')
    assert.equal(usage.fiveHour, null)
  }
  // The second try gets through.
  let tries = 0
  const { usage } = await readWith(async () => {
    if (tries++ === 0) throw refused()
    return new Response(JSON.stringify(answer()), { status: 200 })
  })
  assert.equal(usage.fiveHour, 97)
})

test('an answer cut off while it arrives is a network error; one that is not JSON is unreadable; neither throws', async () => {
  const cut = await readWith(async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"five_hour":'))
        controller.error(timedOut())
      }
    })
    return new Response(body, { status: 200 })
  })
  assert.equal(cut.usage.errorKind, 'network')
  assert.equal(cut.asked, 1)
  const html = await readWith(async () => new Response('<html>bad gateway</html>', { status: 200 }))
  assert.equal(html.usage.errorKind, 'http')
  assert.equal(html.usage.error, 'usage endpoint returned an unreadable answer')
  const down = await readWith(async () => new Response('upstream connect error', { status: 503 }))
  assert.equal(down.usage.errorKind, 'http')
  assert.equal(down.usage.error, 'usage endpoint returned 503')
})
