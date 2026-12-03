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
| `src/worker.ts` | The worker: timer and fast polling, failover and auto-select, status bar, Switch & resume, notifications |
| `src/backend.ts` | Everything outside the plugin API: the `orca account` CLI, the macOS keychain, Anthropic's usage endpoint. Tokens never leave this file |
| `src/renew.ts` | Keeping idle sign-ins renewed by running Claude Code (`claude -p /usage`, then one minimal model call). Sees expiry times only, never a token |
| `src/renew-watch.ts` | When to notify that an account's sign-in is not getting renewed, and the stored history of renewals. Pure rules |
| `src/scoring.ts` | Pure rules: candidate limit, leave threshold, switch gap, score, wording |
| `src/view.ts` | The panel's markup and styles as pure functions of the worker's snapshot (first-run guides and the welcome card included) |
| `src/panel.ts` | The HTML panel: draws `view.ts`, wires buttons to worker requests |
| `src/i18n.ts` | `tr(english, chinese)`; the panel passes Orca's locale to the worker |
| `src/protocol.ts` | The panel ↔ worker contract |
| `scripts/render-samples.ts` | Renders the panel with neutral sample data for the store screenshots and the welcome card images |
| `scripts/render-first-run.ts` | Builds `design/first-run.html`: every first-run state, welcome card included |
| `assets/` | Icon, cover and screenshots; `assets/src/` holds their HTML sources |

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

Tests use a fake backend (`globalThis.__claudeBalancerBackend`), so they never touch real accounts. Most cases pin the Chinese UI with `setLang('zh')`; `view.test.ts` also covers English.

## Store images

```sh
npx esbuild scripts/render-samples.ts --bundle --platform=node --format=esm --outfile=scripts/.render.tmp.mjs
node scripts/.render.tmp.mjs && rm scripts/.render.tmp.mjs
# then capture assets/src/*.html with headless Chrome, e.g.
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
  --window-size=1600,1000 --screenshot=assets/cover.png "file://$PWD/assets/src/cover.html"
```

Sample pages are captured at `--force-device-scale-factor=2` (`sample-wide-en` at 1240 wide, the narrow ones at 380), then framed by `shot1.html`–`shot3.html` at 1600×1000. Use sample data only: no real account names, emails or ids in any image.
