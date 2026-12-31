English | [简体中文](README.zh-CN.md)

# Claude Balancer for Orca

![Claude Balancer](assets/cover.png)

If you sign in to Claude with several accounts or teams in [Orca](https://github.com/stablyai/orca), Claude Balancer keeps their quota evenly used. It shows every account's 5-hour and 7-day usage, makes the freest account the default for new sessions, and leaves an account before it runs out. An account you disable in the panel is never switched to.

![Every account's quota at a glance](assets/screenshot-1.png)

## What it does

- **Quota panel and status bar.** One tile per account, with three bars for what is left of its 5h, 7d and Fable quota: the longer, the better. A bar turns amber below 15% left. The status bar shows the current default and what it has left; hover it for every account.
- **Picks the freest enabled account.** Score = share of the 7-day quota left ÷ hours until it resets, so quota that is about to reset gets used first. Accounts you [disabled](#disable-an-account) are left out.
- **Disable an account** to keep it out of switching, for example one you keep for a tool outside Orca. See [below](#disable-an-account).
- **Switch modes for Fable, Opus and usage credits.** The plugin cannot see which model a session runs, so on the settings page you pick the order to go through. It uses the first stage that still has an account, falls back one stage at a time, and goes back as soon as an earlier stage has an account again:

  | Mode | Order |
  | --- | --- |
  | **Fable first** (default) | Fable → Opus → $ usage credits |
  | **Stick to Fable** | Fable → $ usage credits → Opus |
  | **Opus first** | Opus → $ usage credits |

  - *Fable stage:* only accounts with Fable left on their own plan (some plans have none), under the candidate limits. The score is the smaller of the 7d rate and the same rate for Fable. The current account is left when its Fable reaches the 7d leave threshold or its plan has no Fable.
  - *Opus stage:* Fable does not count; the 5h/7d candidate limits, score and leave thresholds.
  - *Usage credits stage (real money):* only accounts whose usage credits can pay (on, under the monthly limit, not blocked), the most money left this month first. The current account stays while it can pay; paying accounts are not swapped for one another. The panel says that it is paying, with the account and this month's spend in the money colour.
  - *Going back:* from paying to plan quota at once; from Opus to Fable at once when the current account cannot run Fable, otherwise by the switch gap. When no stage has an account, nothing switches, and the panel says why and which account comes back first.
  - In Fable first's Opus stage, Fable sessions on a default account with usage credits on are charged by Anthropic on its own; the panel warns about it, as the plugin cannot stop it.
  - Updating from 1.3.8: “Sessions use Fable” off becomes Opus first; on (or never set) becomes Fable first.
- **Switches by three plain rules** (all adjustable in Settings):
  - **Candidate limit** (default 5h 80%, 7d 95%): accounts at or above it are never picked as the new default.
  - **Leave threshold** (default 5h 95%, 7d 100%): when the current default reaches it, or the account is locked, the plugin switches at once, whatever the score gap. In the Fable stage, also when its Fable reaches the 7d threshold or its plan has no Fable; in the usage credits stage, when its credits stop paying. From 10 points below the 5h threshold (5 below the Fable one) it checks the current account every minute.
  - **Switch gap** (default 30%): otherwise it switches only when another account scores at least that much higher, and only once every Claude session has been idle for an hour (see [Why it switches as little as possible](#why-it-switches-as-little-as-possible)). Going over the candidate limit alone never moves the current account.
- **Auto-switch master toggle.** One switch at the top of the panel (also in Settings and the command palette) turns all automatic switching off. The plugin then only suggests, and **Set as default** is one click away.
- **Notifications only when you have to do something**, at most one per used-up account and window: every enabled account is used up (or the default now pays with usage credits), a session stopped at the limit that the plugin will not move by itself (Claude in a terminal, any session while Continue stuck sessions is off, or a move that failed), and sign-in or update reminders. Switching, moving a session and waiting for its background work notify nobody; they are in the panel (switch history, **Recent decisions**) and the log. A network or API error gets nothing.
- **Continue stuck sessions on the new default** (off by default): ends the process of a Chat or worker stuck at an old account's limit and sends it “Continue”, so Orca resumes it on the default. See [below](#continue-stuck-sessions-on-the-new-default-off-by-default) for exactly when it acts and what it costs.
- **One look that follows Orca:** its light and dark theme, and a **language switch** (Auto, English, 简体中文).
- **Refreshes when you open the panel** (if the data is over a minute old), and on a timer you choose: off, 1, 5, 10 or 30 minutes.

![Narrow sidebar and the three rules](assets/screenshot-2.png)

## Why it switches as little as possible

After a switch, an open chat may show this:

> Claude can't use thinking from another organization — Claude's earlier thinking was written while you were signed in to another organization, so Claude can't use it now. … Claude's next responses may be slower and use more tokens because it has to reread this session and generate new thinking.

Each Claude team is its own organization. When the default account changes, Orca moves every open chat to the new account on its next message. Claude may only reuse its earlier thinking in the organization that wrote it ([Anthropic's rule](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)), and the prompt cache is kept per organization too, so the chat has to reread the whole session on the new account. That rereading costs quota, which is what the plugin is meant to save. The message comes from Anthropic; no setting turns it off, and the plugin cannot hide it. What the plugin can do is switch less, and at the cheapest moment:

- **Switches that cannot wait still happen at once:** the current account reaches its leave threshold or is locked, it cannot run Fable in the Fable stage, or paying with usage credits can stop because plan quota is back.
- **Switches that can wait, wait for idle chats.** When the current account still has quota and another one only scores better by the switch gap, the plugin switches once every Claude session on this computer has been quiet for an hour. The prompt cache lasts an hour, so after that a chat rereads wherever it goes on, and the switch costs nothing extra. Until then the panel says, for example, “Team Beta fits better: switching once chats are idle”, how long it has waited, and offers **Switch now**; it checks again at each refresh.
- **How it tells chats are quiet.** Orca tells the plugin each time a Claude session works, stops or finishes: Chats, orchestration workers and `claude` run in an Orca terminal. Before switching, the plugin also asks Orca whether any of them is working. And when the default account's 5h or 7d usage went up since the last refresh, something is using it. Right after the plugin starts (Orca restarted, the plugin updated) it cannot know the hour before, so that counts as busy. Claude run outside Orca (another terminal app, an editor) is not seen.
- **Set as default** and **Pick the freest account now** still switch at once.
- **Every switch is kept** so you can see how often it happens: the last 50 (time, from, to, reason, and whether it was `must`, `idle` or `manual`) under `switches` in the plugin's `storage.json`, and a `switch […]` line in `orca plugin logs`.

## Requirements

- **macOS or Windows.** The plugin reads each account's Claude sign-in where Claude Code stores it, read only: on macOS in the keychain, on Windows in `.credentials.json` in the account's config folder (`%APPDATA%\orca\claude-profiles\<id>\home`). On Windows everything works as on macOS except [Continue stuck sessions](#continue-stuck-sessions-on-the-new-default-off-by-default), which is macOS only for now. Linux is not supported yet.
- **Orca with managed Claude accounts**, preferably two or more. Add one per team or account with `orca account add --agent claude`, or from the Claude account switcher in Orca's status bar.

## Install

- From Orca's **community plugin page**, or
- `orca plugin install dayinji/orca-claude-balancer`

Orca then asks you to approve what the plugin may do. Here is why it needs each part:

| Access | Why |
| --- | --- |
| Run its own code (trusted worker) | To run `orca account list` / `orca account select` (the plugin API has no account methods) and `orca bot list` / `orca bot chats` (to name a bot's chat by its title in the log and the history: the plugin API gives a chat no title), to read each account's Claude sign-in (from the macOS keychain with `security`, or on Windows from the account's `.credentials.json`), to call Anthropic's usage endpoint (`api.anthropic.com/api/oauth/usage`), and to run your own `claude` once for an idle account whose sign-in needs renewing (see Limits). For a copy installed from the GitHub link, also to look for new releases and, when you press Update, run `orca plugin update` (see [Updates](#updates)). |
| Notifications | To tell you when you have to act: every enabled account used up, a session it cannot move, a sign-in to renew, a new version. |
| Agent status and terminal output (read only) | For the out-of-quota notification: to hear when a Claude session stops (for you, or on an error such as the usage limit), and to see whether its terminal shows a usage-limit message. On macOS, for a Chat or worker it reads the process list (`ps`) to tell which account the session runs on (on Windows, the `sessionId` in Claude Code's `sessions/*.json` in each account's config folder), only while some account is out of 5-hour quota or at 85% or more of it, and where the session's background shells write their output (`lsof`), to tell a background command from a Monitor. The plugin never types into a terminal and never starts or stops a session. |
| Storage and settings | Its last usage snapshot, the panel language, the switch mode, the latest release it saw, and your settings. |

Sign-in tokens are used only in memory, only to call Anthropic's usage endpoint. They are never logged, stored or shown.

## Updates

Orca updates a plugin by itself only when it was installed from Orca's plugin directory. A copy installed from the GitHub link (`orca plugin install dayinji/orca-claude-balancer`, or the link pasted into Orca) stays at its version until someone runs `orca plugin update`, and Orca's settings have no button for that. So such a copy looks for new releases itself:

- When it starts, and then about every 6 hours, it asks GitHub's public releases API for this repository's latest release (`api.github.com/repos/dayinji/orca-claude-balancer/releases/latest`), without signing in. Drafts and pre-releases do not count. When GitHub does not answer (offline, its rate limit), it tries again later and says nothing.
- For each new version you get one notification, and the top of the panel shows **New version x.y.z · Update**, with the release notes and **Don't remind me about this version**.
- **Update** runs `orca plugin update dayinji.claude-balancer` for you. When the new version asks for no new access, your approval carries over: Orca installs it and restarts the plugin, and the new version tells you it updated. When it asks for more access, nothing is installed: the panel lists what it wants and shows the command that approves it, for you to run if you agree. The plugin never approves anything itself.
- A copy installed from a fixed commit does not move; the panel then says to install it again from the link. A copy from Orca's plugin directory, from a folder, or loaded for development never checks: Orca updates the first, and the others are yours.

Once the plugin is in Orca's plugin directory, install it from there instead: Orca then keeps it up to date by itself (it checks every 6 hours and installs a new community release once it has been out for 12 hours).

## First steps

1. Open the **Claude Quota** panel in the right sidebar (gauge icon). If something is missing (no managed accounts, only one account, an expired sign-in), the panel says what to do next.
2. The first time, a **welcome card** sits at the top: what the plugin does, where the panel and settings are, and a clear note that **auto-switch is on and will change your default Claude account**, with its toggle right on the card (the same setting as the toggle in the header). Until you press **Got it**, the plugin never changes your default account on its own; after that, auto-switch works if it is on. The card does not come back after a restart or an update; **Settings → Show the welcome again** brings it back.
3. Check the tiles. The status bar now shows the current default account and what it has left.

<img src="assets/readme/welcome-en.png" width="300" alt="The welcome card above the quota panel: three sentences on what the plugin does, an amber row saying auto-switch is on with its toggle, and a Got it button">

People updating from 1.1 or older do not see the card: their auto-switch keeps working as before.

## The panel

<img src="assets/readme/panel-en.png" width="720" alt="Three sidebar panels side by side: light, dark, and waiting for idle chats with one tile opened to its resets, usage credits and a Set as default button">

- **On top, three lines:** the switch mode and the stage it switches by (click it for the settings), then what is going on and why. Seven states: normal (the next account, and until when the current one goes on), about to switch, just switched, waiting for idle chats (with **Switch now**), down to Opus, paying with usage credits, and no account to switch to. With an account disabled there are a few more: every enabled account is used up, the default is a disabled account, and no account is enabled.
- **One tile per account**, in a fixed order by name. Each has three bars for what is left of 5h, 7d and Fable, with the number under each and, under that, when it resets. A bar turns amber below 15% left; a used-up window shows in bold when it comes back. A plan without Fable shows a hatched bar and “no Fable”. The current default has a blue frame and “in use”; the next account says “next”; an account with usage credits on shows this month's spend.
- **Click a tile** for its full reset times, usage credits, why it is or is not picked, **Set as default** and **Disable** / **Enable**. A disabled account's tile is greyed, says “disabled” and comes after the enabled ones.
- **At the bottom:** the last three switches (when, from and to, why, and whether it had to, waited for idle chats or was by hand), when the numbers were read, and **How switching works**.
- In a wide sidebar the tiles go four to a row and the switches sit beside the three lines. Colours come from Orca's theme; the bar blue, the amber and the money colour are the plugin's own, in a light and a dark shade. Movement (the frame sliding to the new default, bars and numbers easing to new values, tiles opening) is off when the system asks for reduced motion.

### Disable an account

Open an account's tile and press **Disable** to keep the plugin away from it: an account you keep for a tool outside Orca, say, whose quota Orca should not spend. It takes effect at once, and **Enable** on the same tile undoes it.

- **A disabled account is never switched to.** Not when balancing, not when the default runs out, not in any switch mode (usage credits included), not by **Pick the freest account now**, and no stuck session is moved onto it. **Set as default** cannot be pressed on its tile until you enable it.
- **Everything else stays the same for it.** Its usage is still read and shown, and its sign-in is still renewed, so whatever else uses that sign-in keeps working. No notification says that it is used up or back. You are still told when its sign-in is about to lapse or cannot be renewed, because whatever else uses that sign-in depends on it, and when a session that was already open on it stops at the limit.
- **Disabling the account in use** makes the best enabled account the default at once, by the usual rules. Sessions already running on it are treated as after any other switch (see [Limits](#limits)): an idle Chat moves with its next message; a process that stays open keeps the account until it ends. This happens with auto-switch off too, because you pressed the button. If no enabled account has quota, the default stays where it is and the panel says why. When a refresh finds the default to be a disabled account (you picked it in Orca's own account switcher, or no enabled account had quota when you disabled it), the plugin leaves it only while auto-switch is on, and then tells you where it moved and that you need to enable the account to use it. With auto-switch off it stays on it, sends nothing, and the panel says so: set another account as default to leave it, or turn auto-switch on.
- **When every enabled account is used up,** the plugin does not fall back to a disabled one. The panel and the notification say “every enabled account”, and name the disabled ones, so quota left on a disabled account does not look like a fault.
- **One account stays enabled:** the last enabled account cannot be disabled. If only disabled accounts are left (the enabled one was removed from Orca), nothing switches and the panel says so.
- The choice is kept in the plugin's own storage by team, since the quota belongs to the team. It survives restarts and updates, and signing in again: when you add an account again with `orca account add` and remove its old entry, Orca gives it a new id, and it is still disabled. While both entries are listed, both are disabled, and **Enable** on either one enables the team. If you sign an entry in as a different team, it goes by that team from then on: enabled if that team is, while the team you disabled stays disabled wherever it signs in. An account Orca gives no team for is remembered by its id. A new team starts enabled; while a team is disabled, a newly added account that Orca lists without a team is not switched to for its first 10 minutes, in case its team shows up and is the disabled one. If that list cannot be read, the plugin switches nothing until it can, rather than treat every account as enabled.

## Settings

The gear in the panel header opens a settings page with six sections. Apart from the switch mode and **Stuck sessions**, they are the same settings as Orca → Settings → Plugins → Claude Balancer, kept in sync both ways.

<img src="assets/readme/settings-en.png" width="300" alt="The settings page: switch mode, the auto-switch toggles, stuck sessions, the thresholds, refresh interval and language">

- **Switch mode:** one line per mode with its order (Fable first, Stick to Fable, Opus first; see above). Only on this page.
- **Switching:** the auto-switch master toggle, leaving at once when the current account runs out, and switching when another account is clearly better.
- **Stuck sessions:** **Continue stuck sessions on the new default**, off by default (see [below](#continue-stuck-sessions-on-the-new-default-off-by-default)), and below it the folded **Recent decisions** about stopped sessions (see [Recent decisions](#recent-decisions)). Only on this page.
- **When to switch:** the leave thresholds, candidate limits and switch gap, folded away behind one line.
- **Refresh:** off (manual only), 1, 5, 10 (default) or 30 minutes. Very short intervals can hit Anthropic's rate limit; near the leave threshold the current account is still checked every minute, whatever this is set to. Opening the panel also refreshes when the data is more than a minute old.
- **Language:** Auto (follows Orca), English or 简体中文, for the panel, the status bar and notifications. Command palette titles are fixed in the plugin manifest, so they stay bilingual.
- **Show the welcome again** (a link at the bottom) brings back the first-open card.

All the settings and their defaults:

| Setting | Default |
| --- | --- |
| Auto-switch (master toggle) | on |
| Leave at once when the current account runs out | on |
| Switch when another account is clearly better | on |
| Leave threshold, 5h % / 7d % | 95 / 100 |
| Candidate limit, 5h % / 7d % | 80 / 95 |
| Switch gap % | 30 |
| Notify when a waiting Claude session is out of quota (Orca Settings only) | on |
| Switch mode (this settings page only) | Fable first |
| Continue stuck sessions on the new default (this settings page only) | off |

Versions before 1.3.17 also listed **Panel style** in Orca's settings. The panel has had one look since 1.3.14, so the setting is gone, and a value saved for it is ignored.

The plugin cannot see which model a session runs (Orca's plugin API does not say, and each Chat or agent picks its own), so the **switch mode** is yours to set. It and the stuck-sessions switch are kept in the plugin's own storage rather than in Orca's settings.

A leave threshold set below the candidate limit counts as the candidate limit, so an account you just left is not picked straight back.

## Continue stuck sessions on the new default (off by default)

A Claude Chat or worker that hits its account's usage limit keeps that account for as long as its Claude process runs. Orca starts a Chat again on the current default only once the Chat owes no work. While a worker's task is open, a background command runs, a message is queued, or a question waits, the old process stays. So “Continue” fails at once, even after the plugin has moved the default. Turn this on under **Stuck sessions** on the settings page, and the plugin restarts such a session on the default for you.

macOS only for now: it finds and ends Claude processes with `ps`, `lsof` and POSIX signals. On Windows the switch stays off and cannot be turned on, and the plugin runs no `ps` there. The out-of-quota notification still comes. The plugin finds the account a stopped session runs on in Claude Code's own list of running sessions: `sessions/<pid>.json` in each account's config folder, counted only while that pid runs. If the session is listed under no account, or under two, the default when it stopped decides, as on macOS when no process is found.

It acts on a session only when all of these hold:

- It is an Orca Chat or worker on this Mac. Not a terminal session, not Claude started outside Orca, not a session on an SSH host.
- Its turn ended on an error: Orca reports the turn as failed. Never while the turn runs or asks you something.
- Exactly one Claude process runs the session. Orca's launcher started it, and it is signed in to an Orca account (`CLAUDE_CONFIG_DIR` under Orca's `claude-profiles`).
- That account is out of quota and is not the current default. Out of quota: 5h or 7d at 99% or more, locked, or, for a Fable session, Fable used up.
- The default has room: under its candidate limits and not locked (and with Fable left, for a Fable session).
- What still runs of the ended turn can be told apart. Subagents end with the process: on a used-up account they cannot reach the model anyway. Monitors and plain `sleep` waits are stopped: they only wake the session, and the session is told to start them again if it needs them. Background commands (a build, tests, a crawl) keep running, see below. Only a Bash-tool shell whose output cannot be looked up holds the session, and subagents that might still get somewhere (only the account's Fable quota is used up, or it has usage credits that can pay).

It checks when a session stops, since the default may have moved before. It checks again whenever the default moves, since a session may have stopped before.

The usage numbers lag behind the limit itself. Orca's own record of a stop says whether it was the usage limit, but Orca does not pass that on to plugins: a stop arrives as a failed turn, the same for every error. So the plugin goes by the numbers, and a session can hit its limit while its account still reads 90% or 98% (seen in real use: the same account read 100% only 9 seconds later in one case, about 3 minutes later in another). So when a session stops on an error and its account reads near full (5h at 85% or more, 7d or Fable at 95% or more) but not used up, the plugin reads that account again at once, unless it was read in the last 10 seconds. If it still is not used up, the session is left alone for now and looked at again every 90 seconds, 4 times at most (6 minutes), reading the account again each time. Once the account reads used up, the stop counts as one at the limit and is handled as above; if the session's process is gone by then, it gets one “Continue” on the same terms as a waiting session whose process is gone (see below). After the fourth look, it was not the limit. A session that goes on meanwhile (a turn that runs and ends well, a question for you, a turn someone stopped) is no longer looked at; a turn that ends at once, as a subagent's report does after a stop at the limit, does not count. While a turn of it is at work, nothing is done. These looks are kept in memory only.

A session left for background work is also checked every 30 seconds. When a shell ends under a Chat whose turn is already over, Orca may report nothing, so no stop would bring the session back. Each check asks Orca for the session's status and looks at its processes; once nothing holds it, the session is moved as above. It is checked for as long as it waits: until it is moved, its account has room again, Orca no longer lists it, or 6 hours have passed since it stopped. It never ends a command it cannot tell apart, and it tells you nothing about the wait.

While a session waits, Orca may report it going on: a new turn, a turn that ended without an error, or a question. That alone does not end the wait. When a subagent finishes after the stop, its report starts a turn that Claude ends at once without reaching the model, because the account is used up, and Orca reports that turn as ended well. So the plugin looks at the session's process. If it is still on the used-up account, the session keeps waiting and is checked as before. If it now runs on an account with room (or with usage credits that can pay), or on a sign-in outside Orca, the plugin stops waiting for it. Either way, it keeps a decision. The waiting sessions are kept under `waiting` in the plugin's storage, so a reload or an update of the plugin does not lose them; their 6-hour limit still counts from when they first waited.

A waiting session may also lose its process without anyone touching it. Orca ends the Claude process of an open Chat that owes no work when the default account moves, or after it has been idle for a while; the Chat stays open and starts again on the current default with its next message. A Chat waiting at the limit gets no such message, so the plugin sends it one “Continue”, saying that whatever it ran in the background stopped with the old process. Orca then starts it on the default. But a process also ends when a coordinator stops its worker, or when someone closes, archives or stops a Chat, and such a session must not be woken. So the plugin waits 15 seconds and checks four things before it sends anything:

- No process runs the session again.
- Orca still lists the session (its pane is open), and as done: not at work, not asking you.
- A worker still has its task open. Whether it was a worker is noted when it first waits.
- No turn of it was stopped (cancelled or interrupted) while it waited.

If the default has no room, the session keeps waiting for the default to move. If the plugin cannot tell (Orca could not be asked, or a session kept by 1.3.20 now shows no task), it sends nothing. Each session gets at most one such “Continue”, and every outcome is kept as a decision. Nothing is ended here, so the coordinator gets no “Worker exited” alert from the plugin.

For a session it moves, it first stops its Monitors and waits: SIGTERM to each one's own process group, after checking it is still that shell. Then it checks once more that the pid is still the same Claude process (start time, command line, `CLAUDE_CONFIG_DIR`) and ends it. With no background command to keep, that is SIGTERM, as before. With one, it is SIGKILL: Claude then ends nothing on its way out, and each background command runs in a process group of its own, so it keeps running and keeps writing to its output file, which the new process can read. It waits up to 20 seconds for the process to exit, then sends the Chat “Continue” with `orca agent send`. When something ran in the background, that message lists each command still running (its pid, command and output file, and that nothing will say when it finishes: check with `kill -0` and `tail`) and what was stopped (Monitors, waits, subagents), to start again if needed. It waits up to 90 seconds for Orca to start the session again, signed in to the default. A move that works needs nobody and notifies nobody; one that fails gets a notification saying what to do. Each stopped process gets one try. After a failed try, the plugin leaves that session alone for good. Every try goes into the switch history (`switches` in the plugin's storage, kind `continue`) and the log.

What it costs:

- It relies on how Orca works inside. The plugin API has no way to message a Chat or restart its process, so this uses `ps`, a signal and the `orca` command line instead. An Orca update may break it. When it does not find what it expects, it does nothing.
- Monitors, waits and subagents of the ended turn stop with the move; the session is told which, and starts them again if it needs them. Background commands keep running, but the new process is not told when they finish: the message tells it how to check. It sees subagents only through Orca's status.
- For a worker, Orca at once sends its coordinator a high-priority “Worker exited without reporting” alert. The plugin's “Continue” restarts the worker a few seconds later, but the alert stays.

In tests on Orca 1.4.287, a Chat restarted with its conversation intact about 3 seconds after the signal. So did a worker, which kept its task open. With Claude Code 2.1.335, a background command kept running after its Claude process was killed with SIGKILL, and the resumed session read its output file; the conversation resumed intact.

### Recent decisions

So that a stop can be looked into afterwards (the log keeps only the last 200 lines), the plugin keeps what it decided about each Claude session that stopped on an error. Look under the gear → **Stuck sessions** → **Recent decisions**. The list is folded away and shows the newest first, grouped by day, one line each: the time, the session and what was decided in plain words, with “×3” when the same thing was decided again. Click a line for the rest: why it was looked at, whether it is a worker or a chat, the account its process runs on and the default with what they had left, the model, and the plugin's own note.

What is kept:

- With the switch on, every decision it makes about a Chat or worker: moved, a try that failed (and at which step), or left alone and why. Left alone covers waiting for the default to move, the default having no room either, background work it cannot tell apart, not an Orca account, no process, and the account still having quota. A stop at the limit that the plugin did not take in hand says whether you got a notification, whether it was covered by the one already sent for that limit, or why none was needed. Each says what set it off: the session stopped, the default moved, the 30-second check found its background work over, or Orca reported it going on while it waited. A session that waited but is gone, or has waited 6 hours, is kept as no longer waited for. So is one that carried on, on an account with room, and every waiting session when the switch is turned off. A waiting session whose process is gone is kept with the “Continue” sent to it, or with why none was: Orca no longer lists it, its task ended, it is at work, a process runs it again, a turn of it was stopped, it already had one, or the plugin could not tell. Every time the plugin stops waiting for a session, it keeps one of these, with the reason.
- Whether the out-of-quota notice went out for that stop, or why not: the error was not the usage limit. This is kept with the switch off too, and for Claude in a terminal.
- A stop that was not looked into because no account is used up or near it, so no stop can be the limit. Without it, “nothing happened” and “it happened but was not checked” would look the same.
- A stop while its account read near full but not used up: “Waits: … reads nearly used up and its numbers may lag”. The look that settles it is kept as its own line, read again later: moved, “Continue” sent, notified, or, after the fourth look, not the limit. With the switch off too, for the out-of-quota notice.
- A Chat or worker that Orca still shows as working while the account its process runs on is used up. It may be retrying, or waiting for the reset: Orca reports that as plain working, and the plugin never sees the turn end. It is checked at most every 10 minutes per session, only while an account is used up with no usage credits to go on, and nothing is done to it.

Where and how much: under `decisions` in the plugin's `storage.json` (in Orca's `plugins-data/dayinji.claude-balancer/` folder), the last 50. At most 20 of them are ordinary errors (nothing used up, not the limit, or the session's account still had quota), so a run of those never pushes out a stop at the limit. The same decision about the same session within 30 minutes is one line with a count. Each entry has the time, the session's title (a worker's task, a bot chat's title, the terminal's title, or “Claude session” and its folder when Orca gives it none), whether it is a worker (when Orca says), the Claude session id, the account its process runs on and the default by their names in Orca with 5h and 7d used (and Fable for a Fable session), the model, the result, the reason and the plugin's note. It holds no token and no path: a folder in a note becomes `~`. Sessions Orca lists as another agent (Codex, …) are not kept.

## Limits

- A switch changes the default account. Each Claude process keeps the account it started with; Orca starts most Chat messages on the current default, so a Chat usually moves on its next message. A process that stays open keeps the old account: if a Chat still shows “Claude limit hit” after a switch, click ⇆ **Switch account** in that bar at the bottom of the Chat. An orchestration worker whose task is still open keeps its process, and its account, until the task ends: hand it off to another agent from that bar, or let it continue after the limit resets. The plugin moves such a session itself only with [Continue stuck sessions](#continue-stuck-sessions-on-the-new-default-off-by-default) on.
- A running terminal session keeps its account until Claude is restarted in that terminal.
- The plugin API does not say which account a running session uses, so the limit reminder looks at the default account when the session stopped plus the terminal's own usage-limit text.
- An account nobody uses stops answering after about 8 hours, until Claude Code renews its sign-in. The plugin has Claude Code do that: for an idle account whose token has lapsed or is about to (Claude Code renews only within five minutes of the expiry) it runs the newest `claude` it finds with `-p /usage` (no model call, no quota), in an empty temporary directory, without your hooks, plugins, MCP servers or a transcript. On Windows this normally runs the Claude Code that Orca bundles for its own sessions (the newest `agent-runtimes\claude\<version>\claude.exe` in Orca's data folder, found each time), unless a newer `claude.exe` is in `%USERPROFILE%\.local\bin` or on PATH (an npm `claude.cmd` is not used); `CLAUDE_CLI_COMMAND` picks one. Claude Code then refreshes the account's `.credentials.json` itself, as every Orca session on that account does; the plugin only reads that file. With no `claude.exe` found, the account shows its sign-in as not renewed. Only if that does not renew the token it makes one minimal call to the cheapest model (about 1,000 input tokens), at most once per account every 7 hours. The plugin itself never reads or sends a refresh token. Accounts with a running session are left to renew themselves.
- If a Claude Code update stops taking one of the options the plugin passes (`--safe-mode`, `--strict-mcp-config`, `--no-session-persistence`, `--tools ""`, `--no-chrome`), the plugin leaves that option out and tries again, down to `claude -p /usage --output-format json`, and logs what it dropped. Without those options the run can load your hooks, plugins and MCP servers and can leave a transcript; it still runs in the empty temporary directory, never in a project.
- When a renewal does not take, the plugin first asks Anthropic's API something that needs no sign-in. No reply, or an HTTP 403 without Anthropic's request id, means the network is not up yet (just after a wake, a VPN still reconnecting): the plugin makes no model call, logs `network not ready` and tries `/usage` again in a minute; after ten such tries in a row, every ten minutes.
- If an account's quota stays unreadable for 30 minutes because its sign-in is not getting renewed, you get one notification naming the accounts and the reason (again after 6 hours if it lasts). The last 100 renewal outcomes are kept under `renewals` in the plugin's `storage.json` (in Orca's `plugins-data/dayinji.claude-balancer/` folder): time, account, result, method, reason; never a token.
- Anthropic's usage endpoint rate-limits bursts (HTTP 429). The plugin retries, backs off, and keeps the last good numbers for up to an hour, marked “old”.
- While `api.anthropic.com` does not answer (no network, a VPN reconnecting, a timeout), the plugin keeps running: each account reads as a network error, renewals pause for every account together (`renew: Anthropic's API did not answer a moment ago`) and ask the API before Claude Code is started again, and a usage read waits at most 75 s for a renewal. Every program it runs (Claude Code, `ps`, `lsof`, `orca`) is stopped at its deadline, and killed 3 s later if it does not end. Orca stops a plugin whose event handler takes over 5 minutes, so an event is answered within 10 s and its work goes on (`still at work after 10s … answered Orca` in the log).
- An error nothing caught no longer ends the plugin: it is logged (`unhandled rejection: …` / `uncaught exception: …`, with what it was doing) and the plugin goes on. Only 5 uncaught exceptions within 10 minutes end it; then the error is kept under `lastCrash` in the plugin's `storage.json` first, the next start logs `last abnormal exit: …`, and the panel says “Last abnormal exit” for a day. The record has the time, the error's first line, a short stack (file names and lines) and the step; never a token, keychain content, email address or home folder name.

## Privacy

Everything runs on your computer. The plugin talks only to the `orca` command line on your machine, the macOS keychain or, on Windows, each account's `.credentials.json` (read only), your own `claude` (to renew an idle sign-in), `api.anthropic.com` (each account's own usage) and, for a copy installed from the GitHub link, `api.github.com` (this repository's latest release, without signing in; the request names nothing but the repository). On Windows, while an account is out of 5-hour quota or at 85% or more of it, it reads the `sessionId` of each running session in Claude Code's `sessions/*.json` in each account's config folder, to find which account a stopped session runs on. On macOS, while an account is used up or near it (and always with Continue stuck sessions on), it also reads the process list (`ps`), and the environment of the Claude process of a stopped session or of one still shown as working, to find which account it runs on, and where that process's background shells write (`lsof`). To name a bot's chat in the log and the history, it reads your bots' chat list (`orca bot chats`, at most once a minute, only when such a chat needs a name) and keeps only each chat's title; what was asked and said in it is dropped. It sends nothing anywhere else and collects no telemetry. Logs (`orca plugin logs`) contain account names, percentages and, for renewals, the path and version of the `claude` used; never a token.

## Uninstall

Orca → Settings → Plugins → Claude Balancer → Uninstall, or `orca plugin uninstall <plugin key>` (`orca plugin list` shows the key). Your Orca accounts and their default are left as they are.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). License: [MIT](LICENSE).
