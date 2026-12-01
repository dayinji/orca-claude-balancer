# Claude Balancer for Orca

![Claude Balancer](assets/cover.png)

**English** · [中文](#中文)

If you sign in to Claude with several accounts or teams in [Orca](https://github.com/stablyai/orca), Claude Balancer keeps their quota evenly used. It shows every account's 5-hour and 7-day usage, makes the freest account the default for new sessions, leaves an account before it runs out, and can move a stuck terminal session to another account in one step.

![Every account's quota at a glance](assets/screenshot-1.png)

## What it does

- **Quota panel and status bar.** One card per account, with a ring for the share of the week left and coloured 5h / 7d bars: green under 50% used, amber 50–80%, red above 80%. The status bar shows the current default; hover it for every account.
- **Picks the freest account.** Score = share of the 7-day quota left ÷ hours until it resets, so quota that is about to reset gets used first.
- **Switches by three plain rules** (all adjustable in Settings):
  - **Candidate limit** (default 5h 80%, 7d 95%): accounts at or above it are never picked as the new default.
  - **Leave threshold** (default 5h 95%, 7d 100%): when the current default reaches it, or the account is locked, the plugin switches at once, whatever the score gap. From 10 points below the 5h threshold it checks the current account every minute.
  - **Switch gap** (default 30%): otherwise it switches only when another account scores at least that much higher. Going over the candidate limit alone never moves the current account.
- **Auto-switch master toggle.** One switch at the top of the panel (also in Settings and the command palette) turns all automatic switching off. The plugin then only suggests, and **Set as default** is one click away.
- **Switch & resume** (command palette, `⌘⌥K`): for a Claude **terminal** session in the focused workspace, it picks the freest account, resumes the same session in a new terminal on that account and types “continue”. It never answers a Claude dialog for you.
- **Notifications** when it switches, and when a waiting Claude session's account is out of 5-hour quota.
- English and Chinese UI, following Orca's language; light and dark themes.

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
| Run its own code (trusted worker) | To run `orca account list` / `orca account select` (the plugin API has no account methods), to read each account's Claude sign-in from the macOS keychain with `security`, and to call Anthropic's usage endpoint (`api.anthropic.com/api/oauth/usage`). |
| Notifications | To tell you when it switched, or suggests switching. |
| Workspaces, agents and terminals | For **Switch & resume**: to find the Claude terminal session in the focused workspace, stop it, resume it on another account and type “continue”. |
| Storage and settings | Its last usage snapshot, the panel language, and your settings. |

Sign-in tokens are used only in memory, only to call Anthropic's usage endpoint. They are never logged, stored or shown.

## First steps

1. Open the **Claude Quota** panel in the right sidebar (gauge icon). If something is missing (no managed accounts, only one account, an expired sign-in), the panel says what to do next.
2. Check the cards. The status bar now shows the current default account.
3. Leave **Auto-switch** on to let the plugin manage the default, or turn it off to get suggestions only.

## Settings

In Orca → Settings → Plugins → Claude Balancer:

| Setting | Default |
| --- | --- |
| Auto-switch (master toggle) | on |
| Leave at once when the current account runs out | on |
| Switch when another account is clearly better | on |
| Leave threshold, 5h % / 7d % | 95 / 100 |
| Candidate limit, 5h % / 7d % | 80 / 95 |
| Switch gap % | 30 |
| Refresh interval, minutes | 10 |
| Notify when a waiting Claude session is out of quota | on |

A leave threshold set below the candidate limit counts as the candidate limit, so an account you just left is not picked straight back.

## Limits

- **Chat sessions** cannot be resumed by the plugin: Orca's plugin API lists only terminal agents. You don't need to, though: after a switch, idle Chats use the new default on their next message, and Chats with Orca's “auto-continue after the usage limit” continue there.
- **Switch & resume** works on terminal sessions in the focused workspace. If Claude is still working and shows no usage-limit message, it does nothing, so it never interrupts work.
- A switch changes the default for **new** sessions and idle Chats. A running terminal session keeps its account until it is resumed.
- The plugin API does not say which account a running session uses, so the limit reminder looks at the current default account plus the terminal's own usage-limit text.
- Anthropic's usage endpoint rate-limits bursts (HTTP 429). The plugin retries, backs off, and keeps the last good numbers for up to an hour, marked “old data”.

## Privacy

Everything runs on your Mac. The plugin talks only to the `orca` command line on your machine, the macOS keychain (read only) and `api.anthropic.com` (each account's own usage). It sends nothing anywhere else and collects no telemetry. Logs (`orca plugin logs`) contain account names and percentages only.

## Uninstall

Orca → Settings → Plugins → Claude Balancer → Uninstall, or `orca plugin uninstall <plugin key>` (`orca plugin list` shows the key). Your Orca accounts and their default are left as they are.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). License: [MIT](LICENSE).

---

## 中文

如果你在 [Orca](https://github.com/stablyai/orca) 里登录了多个 Claude 账号 / team，Claude Balancer 让它们的额度用得均匀。它会显示每个账号的 5 小时和 7 天用量，把最空闲的账号设为新会话的默认账号，在账号用完之前切走，还能把卡住的终端会话一步换到别的账号接着聊。

![深色主题与自动切换开关](assets/screenshot-3.png)

### 功能

- **额度面板和状态栏**：每个账号一张卡片。环形仪表表示本周还剩多少，5h / 7d 用量条按颜色区分：绿 <50%、黄 50–80%、红 >80%。状态栏显示当前默认账号，悬停可看所有账号。
- **自动选最空闲的账号**：评分 = 7 天额度剩余 ÷ 距重置的小时数，快重置的额度先用掉。
- **三条换号规则**（都能在设置里改）：
  - **候选上限**（默认 5h 80%、7d 95%）：达到上限的账号不会被选成新默认。
  - **切走阈值**（默认 5h 95%、7d 100%）：当前账号到阈值或被锁定时立即切走，不看切换门槛；离 5h 阈值还差 10 个百分点起，每分钟检查一次当前账号。
  - **切换门槛**（默认 30%）：其余时候，别的账号评分高出这么多才换。当前账号只是超过候选上限，不会因此被切走。
- **自动切换总开关**：面板右上角（以及设置和命令面板）一键关闭所有自动切换。关掉后插件只给建议，「设为默认」一点就行。
- **换号续聊**（命令面板，`⌘⌥K`）：针对当前工作区里的 Claude **终端**会话，选出最空闲的账号，在新终端里用这个账号续上同一个会话，并输入「继续」。插件不会替你回答 Claude 的任何对话框。
- 自动切换时会通知你；Claude 会话停下等你、而账号 5 小时额度已满时也会提醒。
- 界面有中文和英文，跟随 Orca 的语言；支持浅色和深色主题。

### 要求

- **macOS**：插件从 macOS 钥匙串读取 Claude Code 存的登录信息。
- **Orca 里有托管的 Claude 账号**，最好两个以上。每个 team / 账号运行一次 `orca account add --agent claude`，或在 Orca 状态栏的 Claude 账号切换器里添加。

### 安装

在 Orca 的社区插件页安装，或运行 `orca plugin install dayinji/orca-claude-balancer`。

Orca 会请你批准权限，各项权限的用途如下：

- **运行自己的代码**：用来执行 `orca account list/select`（插件 API 没有账号相关的方法）；用 `security` 从 macOS 钥匙串读取各账号的 Claude 登录信息；调用 Anthropic 的用量接口。
- **通知**：告诉你切换了，或建议你切换。
- **工作区、Agent、终端**：给「换号续聊」用，用来找到并停下原来的终端会话，换个账号续上，然后输入「继续」。
- **存储和设置**：保存上次的用量数据、面板语言和你的设置。

登录 token 只在内存里使用，只用来调用 Anthropic 的用量接口，不写日志、不存储、不显示。

### 上手

1. 在右侧栏打开「Claude 额度」面板（仪表图标）。如果缺什么（没有托管账号、只有一个账号、登录过期），面板会告诉你下一步怎么做。
2. 看一下各账号卡片；状态栏现在会显示当前默认账号。
3. 想让插件帮你管默认账号，就保持「自动切换」开着；只想看建议就关掉。

### 设置

在 设置 → 插件 → Claude Balancer 里，具体项见上方英文表格。切走阈值如果设得比候选上限低，按候选上限算，避免刚切走的账号又被切回来。

### 限制

- **Chat 会话**插件续不了（插件 API 只能看到终端里的 Agent）。不过也不需要：切换后，空闲的 Chat 在下一条消息时就会改用新的默认账号；开着「额度重置后自动继续」的 Chat 会在新账号上自动继续。
- 「换号续聊」只处理当前工作区里的终端会话；Claude 还在工作、又没出现额度上限提示时，它不会动，免得打断工作。
- 切换只改变**之后新开**的会话和空闲 Chat 用的账号；正在跑的终端会话在续聊之前仍用原账号。
- Anthropic 用量接口短时间请求太多会返回 429。插件会重试、拉长间隔，并在一小时内沿用上次的数据（标「旧数据」）。

### 隐私

所有操作都在你的 Mac 上完成。插件只和本机的 `orca` 命令行、macOS 钥匙串（只读）以及 `api.anthropic.com`（查询各账号自己的用量）通信，不向其他地方发送任何数据，也不收集遥测。日志里只有账号名和百分比。

### 卸载

设置 → 插件 → Claude Balancer → 卸载，或运行 `orca plugin uninstall <插件 key>`（`orca plugin list` 可以查到 key）。你在 Orca 里的账号和当前默认账号都会保持原样。
