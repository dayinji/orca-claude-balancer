# Contributing

Claude Balancer is an Orca plugin with no build step: Orca loads the TypeScript in `src/` as written.

## Commit identity

Commits and tags pushed to this repository come from one identity only: `dayinji <8064068+dayinji@users.noreply.github.com>`. A maintainer checkout turns on the hooks that enforce it, once:

```sh
git config --local core.hooksPath .githooks
git config --local user.name dayinji
git config --local user.email 8064068+dayinji@users.noreply.github.com
```

`.githooks/pre-commit` refuses a commit whose author or committer is anyone else, and `.githooks/pre-push` refuses a push carrying such a commit or a tag with such a tagger. The `identity` workflow checks the same on every push to this repository, branches and tags alike. Pull requests from forks are not held to it.

## Layout

| File | What it holds |
| --- | --- |
| `orca-plugin.json` | Manifest: panel, status bar item, commands, settings, capabilities |
| `src/worker.ts` | The worker: timer and fast polling, failover and auto-select, status bar, and notifications only when the person has to act (at most one per used-up account and window). A stop on an error on a near-full account: that account read again first (`freshen`), then looked at again every 90 s, 4 times at most (`nearStop`, `runRoomChecks`; in memory only) |
| `src/backend.ts` | Everything outside the plugin API: the `orca account` CLI, `orca bot list` / `orca bot chats` for a bot chat's title (the API gives a chat none), each account's sign-in (the macOS keychain, or `.credentials.json` on Windows; read only), Anthropic's usage endpoint. Tokens never leave this file |
| `src/renew.ts` | Keeping idle sign-ins renewed by running Claude Code (`claude -p /usage`, then one minimal model call). Sees expiry times only, never a token |
| `src/run.ts` | Running a program (Claude Code, `ps`, `lsof`, `orca`) with a deadline that holds: SIGTERM to its process group at the deadline, SIGKILL 3 s later, and the caller is answered then even if the program never ends (Node's `execFile` timeout waits for it) |
| `src/crash.ts` | Errors nothing caught: inside Orca's plugin host the worker takes over Orca's `uncaughtException` / `unhandledRejection` handlers (which end the worker), logs each error and keeps the last under `lastError`; only 5 uncaught exceptions within 10 minutes end it, after writing `lastCrash`, which the next start logs and the panel shows for a day. What was under way (`steps`). Records hold no token, email address or home folder name |
| `src/renew-watch.ts` | When to notify that an account's sign-in is not getting renewed, and the stored history of renewals. Pure rules |
| `src/scoring.ts` | Pure rules: candidate limit, leave threshold, switch gap, score, wording. Every rule runs among the enabled accounts (`enabledOf`); `rankAccounts` puts the disabled ones last, and `leaveDisabled` says where to go when the default is one |
| `src/disabled.ts` | Accounts the person disabled in the panel: the stored marks, by team (`disabledTeams`: each disabled `organizationUuid` with the Orca account ids seen for it; `disabledAccounts`: those ids, plus accounts without a team, which is all 1.3.31 wrote and still reads; anything unreadable means not known, and then nothing switches), what an account list teaches (`learnMarks`: the team of an id stored alone, a disabled team's new id after signing in again, and an id that moved to another team; no team's mark is dropped there), whether an account is disabled (`isOff`: with a team the team decides, the id only without one), Disable / Enable for a whole team (`toggleMarks`), and why an account cannot be disabled (one team stays enabled). Pure rules. In the worker, `switchDefault` is the one place the default is changed and refuses a disabled account |
| `src/quiet.ts` | When a switch that can wait may run (every Claude session quiet for an hour, the prompt cache's lifetime), and the stored history of switches. Pure rules |
| `src/stuck.ts` | "Continue stuck sessions on the new default" (off by default): which Claude process runs a stopped Chat, what its background shells are (`classifyShell`: a command writing to its output file, a Monitor, a `sleep` wait, or unknown), whether to end it and what to do with them (`stuckVerdict`'s plan: stop Monitors and waits, keep commands, subagents end), and the steps (stop those shells, SIGTERM, or SIGKILL so kept commands live on, wait, “Continue” with what still runs and what to restart, check the restart). The one-per-limit episode (`limitEpisode`) and the notices for when the person has to act. Also whether an account that is not used up reads near full (`nearFull`: 5h at 85% or more, 7d or Fable at 95%; the usage endpoint lags behind the limit, so a stop there may be the limit, and `stuckVerdict` says `near-full` rather than `has-room`), whether a turn that ended on an error ended at the usage limit, for the out-of-quota notice (`limitStop`; Orca's plugin API does not say why a turn failed, so it goes by the numbers and marks a near-full account `near`), whether a waiting session that Orca reports going on still waits (`wentOnVerdict`: its process decides), whether a waiting session whose process is gone gets one “Continue” (`goneVerdict`: Orca still lists it, done, a worker's task still open, the default has room; `resumeSession` sends it), the waiting list as stored (`storedWaiting`), and what a session is called (`sessionName`; a bot chat by its title in `orca bot chats`, `botChatName`). Pure rules; processes and the CLI come in through `StuckIo` |
| `src/decisions.ts` | The decision history: what "Continue stuck sessions" and the out-of-quota notice made of each stopped session (and of one at work on a used-up account), kept under `decisions` in storage, the last 50 with at most 20 ordinary errors, repeats folded. Its wording for the settings page. Pure rules; never a token or a path |
| `src/procs.ts` | The real `StuckIo`: on Windows, which account runs a session from Claude Code's `<config dir>/sessions/<pid>.json` (`sessionHomes`, live pids only, for the out-of-quota notice); `ps`, `lsof` for where background shells write, SIGTERM or SIGKILL after checking the pid is still the same process, SIGTERM to a shell's own process group, `orca agent send`, and the timer for the 30-second check on sessions left for background work |
| `src/update.ts` | New releases for a copy installed from the GitHub link: which copy runs here (`installOf`: the `orca plugin list` entry whose content-hash folder holds this file), when to ask GitHub (at start unless asked within the hour, then every 6 h plus up to 30 min; an hour after no answer or a rate limit), one notification per version, "don't remind me", what an `orca plugin update` answer means (`outcomeOf`: updated, unchanged, approval_required, failed, or ended because Orca stopped this worker), the pending record the new version reads on start (`pendingOnStart`), the panel's update line (`updateView`) and its words. Pure rules; kept under `update` in storage |
| `src/update-io.ts` | The real `UpdateIo`: GitHub's `releases/latest` without a sign-in (ETag, 403/429), `orca plugin list --json` and `orca plugin update <key> --json` (never `--approve`), and the timer |
| `src/vm.ts` | What the panel says, as pure functions of the snapshot: the three lines on top (seven states), the next account, tile order, recent switches, time words |
| `src/view.ts` | The panel's markup and styles: the three lines, one tile per account with its 5h / 7d / Fable bars of what is left, recent switches, first-run guides and the welcome card |
| `src/settings-view.ts` | The settings page (the gear): switch mode, switching toggles, stuck sessions with their recent decisions (folded), thresholds, refresh, language |
| `src/theme.ts` | What both pages share: Orca's theme variables, the plugin's few colour tokens (bar blue, amber, money) in light and dark, icons, small controls, reduced motion |
| `src/panel.ts` | The HTML panel: draws `view.ts` or the settings page, wires buttons to worker requests, animates redraws (the current-default frame, bars, numbers) unless reduced motion is on |
| `src/platform.ts` | What works on which system: reading sign-ins (macOS and Windows) and "Continue stuck sessions" (macOS only) |
| `src/i18n.ts` | `tr(english, chinese)`; the panel passes Orca's locale to the worker |
| `src/protocol.ts` | The panel ↔ worker contract |
| `scripts/render-samples.ts` | Renders the panel and settings page with neutral sample data into `assets/src/` (not committed) for the images |
| `scripts/images.py` | Captures those pages, frames the store images with `scripts/frames/`, builds the README images, compresses them |
| `scripts/render-first-run.ts` | Builds `design/first-run.html`: every first-run state, welcome card included (not committed) |
| `assets/` | Icon, cover and screenshots for the manifest; `assets/readme/` holds the README's panel, welcome and settings images |

## Loop

```sh
orca plugin dev load . --json           # first time: prints approval_required and a fingerprint
orca plugin dev load . --approve <fp> --json
npx -p typescript tsc -p .              # type-check (Orca only strips types)
orca plugin test . --json               # node:test suites in src/*.test.ts
orca plugin check . --json
orca plugin validate . --json
orca plugin logs local.claude-balancer --json
orca plugin dev request . usage.refresh --json       # call a worker handler directly
orca plugin dev request . usage.poll --json          # what the fast-poll timer runs
```

Tests use a fake backend (`globalThis.__claudeBalancerBackend`), fake processes (`globalThis.__claudeBalancerStuckIo`), the system the worker runs on (`globalThis.__claudeBalancerPlatform`; `worker.test.ts` runs as macOS) and a fake GitHub / `orca plugin` CLI (`globalThis.__claudeBalancerUpdateIo`), so they never touch real accounts, sessions, GitHub or installed plugins. To try the stuck-session steps for real, start a test Chat of your own and run `moveSession(realStuckIo, …)` from a small script against that Chat only; never against a session someone else runs. Most cases pin the Chinese UI with `setLang('zh')`; `view.test.ts` also covers English.

## Store images

Everything committed ships: an install copies the whole repository at the version tag, and the plugin directory sends large plugins to manual review. So the rendered pages and design drafts are not committed: `design/` and `assets/src/` are in `.gitignore`. The hand-written frames for the cover and store screenshots are small and live in `scripts/frames/`. To rebuild every image (needs Google Chrome, Python with Pillow, `pngquant` and `oxipng`):

```sh
npx esbuild scripts/render-samples.ts --bundle --platform=node --format=esm --outfile=scripts/.render.tmp.mjs
node scripts/.render.tmp.mjs && rm scripts/.render.tmp.mjs
python3 scripts/images.py
```

Sample pages are captured at 2x (`sample-wide-en` at 980 wide, the sidebar ones at 320, Orca's own light and dark palettes), then framed by `shot1.html`–`shot3.html` and `cover.html` at 1600×1000. Use sample data only: no real account names, emails or ids in any image.

`images.py` compresses every PNG it writes (`pngquant --quality=80-95 --speed 1 --strip`, then `oxipng -o 4 --strip safe`); keep each one well under 1 MB.

## Release

1. Bump `version` in `orca-plugin.json`, commit on a branch, open a pull request, and make sure `orca plugin validate . --json` passes.
2. Merge by fast-forwarding `main` locally and pushing it (not with the GitHub merge button or `gh pr merge`, which would add commits from another identity):
   ```sh
   git checkout main && git merge --ff-only <branch> && git push origin main
   ```
3. Tag the merged commit with an annotated tag and push it, then publish a GitHub Release for the tag:
   ```sh
   git tag -a v1.2.3 -m "Claude Balancer 1.2.3" && git push origin v1.2.3
   ```
   Copies installed from the GitHub link learn of a release from GitHub's `releases/latest`, so publish it as a full release (not a draft or pre-release) with a version tag. They offer Update within about 6 hours, or at their next start.

### Keep it listed in the Orca plugin directory

Every release also moves the plugin's listing forward. Users who installed from the directory only get updates automatically once the version is listed.

1. After the tag is pushed, wait for the directory's indexer to look again (it checks new version tags every 30 minutes), then open <https://orca.dev/plugins/dayinji/orca-claude-balancer> and read its status. The machine-readable status is under `dayinji/orca-claude-balancer` in `status.json` of the community catalog repository (`stablyai/orca-community-plugins`).
2. If the indexer flags something (size, a validation error, a missing licence and so on), fix it and release a patch version.
3. Fix it without asking for more access: no new commands, shortcuts, panels or capabilities and no higher execution level. Then people who already installed it update without approving it again.
4. If it is held for review by an Orca maintainer (for example the `code` category), there is nothing for us to do: note it in the release and wait. Do not open issues or pull requests in Orca's repositories or contact the maintainers about it.

Size review: the directory does not publish its limits. Past listings suggest a plugin goes to review when the repository at the tag is larger than about 4 MiB in total or holds a single file larger than about 2 MiB. Orca's hard limit is 2,000 files and 50 MiB. Keep the repository small: no generated files, design drafts or uncompressed images.
