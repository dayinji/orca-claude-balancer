English | [简体中文](README.zh-CN.md)

# Claude Balancer for Orca

![Claude Balancer](assets/cover.png)

If you sign in to Claude with several accounts or teams in [Orca](https://github.com/stablyai/orca), Claude Balancer keeps their quota evenly used. It shows every account's 5-hour and 7-day usage, makes the freest account the default for new sessions, and leaves an account before it runs out.

![Every account's quota at a glance](assets/screenshot-1.png)

## What it does

- **Quota panel and status bar.** One card per account, with a ring for the share of the week left and coloured 5h / 7d bars: green under 50% used, amber 50–80%, red above 80%. The status bar shows the current default; hover it for every account.
- **Picks the freest account.** Score = share of the 7-day quota left ÷ hours until it resets, so quota that is about to reset gets used first.
- **Knows about Fable.** Plans differ: some have their own Fable weekly quota, some have none. With **Sessions use Fable** on (the default, on the settings page), every card has a Fable line under 7d, and:
  - *While some account can run Fable on its plan quota:* only such accounts are picked; an account whose plan has no Fable is marked *Cannot use Fable*; the Fable quota uses the 7d candidate limit and leave threshold; the score takes the smaller of the 7d rate and the same rate for Fable.
  - *Once no account can (every plan's Fable is used up):* switching goes by 5h/7d alone, exactly as with Sessions use Fable off, so other sessions keep balancing. The panel and status bar say so and when Fable comes back first. When an account's Fable resets, the next refresh brings the Fable rules back.
  - Usage credits (real money) never make an account a Fable candidate: the plugin does not switch to an account to pay for Fable. If the default account has them on, though, Fable sessions there are charged by Anthropic on its own; the panel warns about it, and the card shows what has been spent this month.
- **Switches by three plain rules** (all adjustable in Settings):
  - **Candidate limit** (default 5h 80%, 7d 95%): accounts at or above it are never picked as the new default.
  - **Leave threshold** (default 5h 95%, 7d 100%): when the current default reaches it, or the account is locked, the plugin switches at once, whatever the score gap. With Fable, also when its Fable quota reaches the 7d threshold or its plan has no Fable, as long as another account can run Fable. From 10 points below the 5h threshold (5 below the Fable one) it checks the current account every minute.
  - **Switch gap** (default 30%): otherwise it switches only when another account scores at least that much higher. Going over the candidate limit alone never moves the current account.
- **Auto-switch master toggle.** One switch at the top of the panel (also in Settings and the command palette) turns all automatic switching off. The plugin then only suggests, and **Set as default** is one click away.
- **Notifications** when it switches, and when a waiting Claude session's account is out of 5-hour quota (with how to carry on with another account).
- **Seven panel styles** and a **language switch** (Auto, English, 简体中文); light and dark themes.
- **Refreshes when you open the panel** (if the data is over a minute old), and on a timer you choose: off, 1, 5, 10 or 30 minutes.

![Narrow sidebar and the three rules](assets/screenshot-2.png)

## Requirements

- **macOS.** The plugin reads each account's Claude sign-in from the macOS keychain, where Claude Code stores it.
- **Orca with managed Claude accounts**, preferably two or more. Add one per team or account with `orca account add --agent claude`, or from the Claude account switcher in Orca's status bar.

## Install

- From Orca's **community plugin page**, or
- `orca plugin install dayinji/orca-claude-balancer`

Orca then asks you to approve what the plugin may do. Here is why it needs each part:

| Access | Why |
| --- | --- |
| Run its own code (trusted worker) | To run `orca account list` / `orca account select` (the plugin API has no account methods), to read each account's Claude sign-in from the macOS keychain with `security`, to call Anthropic's usage endpoint (`api.anthropic.com/api/oauth/usage`), and to run your own `claude` once for an idle account whose sign-in needs renewing (see Limits). |
| Notifications | To tell you when it switched, or suggests switching. |
| Agent status and terminal output (read only) | For the out-of-quota notification: to hear when a Claude session stops for you, and to see whether its terminal shows a usage-limit message. The plugin never types into a terminal and never starts or stops a session. |
| Storage and settings | Its last usage snapshot, the panel language, the “Sessions use Fable” choice, and your settings. |

Sign-in tokens are used only in memory, only to call Anthropic's usage endpoint. They are never logged, stored or shown.

## First steps

1. Open the **Claude Quota** panel in the right sidebar (gauge icon). If something is missing (no managed accounts, only one account, an expired sign-in), the panel says what to do next.
2. The first time, a **welcome card** sits at the top: what the plugin does, where the panel and settings are, and a clear note that **auto-switch is on and will change your default Claude account**, with its toggle right on the card (the same setting as the toggle in the header). Until you press **Got it**, the plugin never changes your default account on its own; after that, auto-switch works if it is on. The card does not come back after a restart or an update; **Settings → Show the welcome again** brings it back.
3. Check the cards. The status bar now shows the current default account.

<img src="assets/styles/welcome-en.png" width="300" alt="The welcome card above the quota panel: three sentences on what the plugin does, an amber row saying auto-switch is on with its toggle, and a Got it button">

People updating from 1.1 or older do not see the card: their auto-switch keeps working as before.

## Styles

Pick a look from the gear in the panel header → **Settings → Appearance**. Every style shows the same data and every control (auto-switch, refresh, set as default, how switching works), works in narrow and wide sidebars, and follows Orca's light and dark themes. **Classic** is the default.

| Classic | The Party (RPG) | 8-Bit | Cockpit (sci-fi) | Grand Prix (racing) | Quiet | Mono Line |
| --- | --- | --- | --- | --- | --- | --- |
| <img src="assets/styles/classic.png" width="150" alt="Classic"> | <img src="assets/styles/party.png" width="150" alt="The Party (RPG)"> | <img src="assets/styles/bit.png" width="150" alt="8-Bit"> | <img src="assets/styles/cockpit.png" width="150" alt="Cockpit (sci-fi)"> | <img src="assets/styles/race.png" width="150" alt="Grand Prix (racing)"> | <img src="assets/styles/quiet.png" width="150" alt="Quiet"> | <img src="assets/styles/mono.png" width="150" alt="Mono Line"> |

## Settings

The gear in the panel header opens a settings page with four sections. They are the same settings as Orca → Settings → Plugins → Claude Balancer, kept in sync both ways.

<img src="assets/styles/settings-en.png" width="300" alt="The settings page: Appearance tiles, Language, Refresh and Switching">

- **Appearance:** the panel style (default Classic).
- **Show the welcome again** (a link at the bottom) brings back the first-open card.
- **Language:** Auto (follows Orca), English or 简体中文, for the panel, the status bar and notifications. Command palette titles are fixed in the plugin manifest, so they stay bilingual.
- **Refresh:** off (manual only), 1, 5, 10 (default) or 30 minutes. Very short intervals can hit Anthropic's rate limit; near the leave threshold the current account is still checked every minute, whatever this is set to. Opening the panel also refreshes when the data is more than a minute old.
- **Switching:**

| Setting | Default |
| --- | --- |
| Auto-switch (master toggle) | on |
| Leave at once when the current account runs out | on |
| Switch when another account is clearly better | on |
| Leave threshold, 5h % / 7d % | 95 / 100 |
| Candidate limit, 5h % / 7d % | 80 / 95 |
| Switch gap % | 30 |
| Notify when a waiting Claude session is out of quota (Orca Settings only) | on |
| Sessions use Fable (this settings page only) | on |

The plugin cannot see which model a session runs (Orca's plugin API does not say, and each Chat or agent picks its own), so **Sessions use Fable** is yours to set. It is kept in the plugin's own storage rather than in Orca's settings.

A leave threshold set below the candidate limit counts as the candidate limit, so an account you just left is not picked straight back.

## Limits

- A switch changes the default for **new** sessions and idle Chats: an idle Chat uses the new default on its next message, and Chats with Orca's “auto-continue after the usage limit” continue there. The plugin does not move a running session itself.
- A running terminal session keeps its account until Claude is restarted in that terminal.
- The plugin API does not say which account a running session uses, so the limit reminder looks at the current default account plus the terminal's own usage-limit text.
- An account nobody uses stops answering after about 8 hours, until Claude Code renews its sign-in. The plugin has Claude Code do that: for an idle account whose token has lapsed or is about to (Claude Code renews only within five minutes of the expiry) it runs the newest `claude` it finds with `-p /usage` (no model call, no quota), in an empty temporary directory, without your hooks, plugins, MCP servers or a transcript. Only if that does not renew the token it makes one minimal call to the cheapest model (about 1,000 input tokens), at most once per account every 7 hours. The plugin itself never reads or sends a refresh token. Accounts with a running session are left to renew themselves.
- If a Claude Code update stops taking one of the options the plugin passes (`--safe-mode`, `--strict-mcp-config`, `--no-session-persistence`, `--tools ""`, `--no-chrome`), the plugin leaves that option out and tries again, down to `claude -p /usage --output-format json`, and logs what it dropped. Without those options the run can load your hooks, plugins and MCP servers and can leave a transcript; it still runs in the empty temporary directory, never in a project.
- If an account's quota stays unreadable for 30 minutes because its sign-in is not getting renewed, you get one notification naming the accounts and the reason (again after 6 hours if it lasts). The last 100 renewal outcomes are kept under `renewals` in the plugin's `storage.json` (in Orca's `plugins-data/dayinji.claude-balancer/` folder): time, account, result, method, reason; never a token.
- Anthropic's usage endpoint rate-limits bursts (HTTP 429). The plugin retries, backs off, and keeps the last good numbers for up to an hour, marked “old data”.

## Privacy

Everything runs on your Mac. The plugin talks only to the `orca` command line on your machine, the macOS keychain (read only), your own `claude` (to renew an idle sign-in) and `api.anthropic.com` (each account's own usage). It sends nothing anywhere else and collects no telemetry. Logs (`orca plugin logs`) contain account names, percentages and, for renewals, the path and version of the `claude` used; never a token.

## Uninstall

Orca → Settings → Plugins → Claude Balancer → Uninstall, or `orca plugin uninstall <plugin key>` (`orca plugin list` shows the key). Your Orca accounts and their default are left as they are.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). License: [MIT](LICENSE).
