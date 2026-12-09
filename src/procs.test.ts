// sessionHomes over made-up config dirs in a temporary folder (never a real Orca profile).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { assert, test } from 'orca/testing'
import { sessionHomes } from './procs'

const SID = '9c1f2e4a-0000-4000-8000-000000000001'
const OTHER = '9c1f2e4a-0000-4000-8000-000000000002'

/** A config dir whose `sessions/` lists `files` (name -> contents). */
async function home(root: string, name: string, files: Record<string, string>): Promise<string> {
  const dir = `${root}/${name}`
  await mkdir(`${dir}/sessions`, { recursive: true })
  for (const [file, text] of Object.entries(files)) await writeFile(`${dir}/sessions/${file}`, text)
  return dir
}

const listing = (pid: number, sessionId: string) => JSON.stringify({ pid, sessionId, cwd: 'C:\\work', kind: 'interactive' })

test('a session is found under the account whose sessions folder lists it with a live pid', async () => {
  const root = await mkdtemp(`${tmpdir()}/claude-balancer-sessions-`)
  try {
    const live = new Set([101, 202, 303])
    const alive = (pid: number) => live.has(pid)
    const a = await home(root, 'a', { '101.json': listing(101, SID), '101.abc.key': '{"peerToken":"fake"}' })
    const b = await home(root, 'b', { '202.json': listing(202, OTHER) })
    const dead = await home(root, 'dead', { '909.json': listing(909, SID) })
    const broken = await home(root, 'broken', { '303.json': '{not json', 'notes.json': listing(303, SID) })
    const missing = `${root}/never-signed-in`
    assert.deepEqual(await sessionHomes(SID, [a, b, dead, broken, missing], alive), [a])
    assert.deepEqual(await sessionHomes(OTHER, [a, b], alive), [b])
    assert.deepEqual(await sessionHomes('no-such-session', [a, b], alive), [], 'no matching file')
    assert.deepEqual(await sessionHomes(SID, [dead], alive), [], 'a left-over file whose pid no longer runs')
    // Two live processes of one session on two accounts (Orca started it again elsewhere while
    // the old one still ran): both are reported, and the caller then trusts neither.
    const c = await home(root, 'c', { '303.json': listing(303, SID) })
    assert.deepEqual(await sessionHomes(SID, [a, c], alive), [a, c])
    // The real pid check: this test's own process runs, an absurd pid does not.
    const self = await home(root, 'self', { [`${process.pid}.json`]: listing(process.pid, SID), '2147483646.json': listing(2147483646, OTHER) })
    assert.deepEqual(await sessionHomes(SID, [self]), [self])
    assert.deepEqual(await sessionHomes(OTHER, [self]), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
