<img src="assets/icon.png" alt="task-progress logo" width="96">

# task-progress

**See how far Claude Code is with a larger task, right in the terminal line it draws while it works.**

<img src="assets/terminal-progress.png" alt="Claude Code in the terminal: a half-full bar, 3/5, 50%, Run the tests, 1s" width="674">

The percentage is optional. By default the line looks like this:

```
✻ ▕█████░░░░░▏ 3/5 · Running tests · 1m 12s (4m 20s · 3k tokens)
```

Claude Code normally shows a random word there, such as `Cogitating…`. With this mod you see a progress bar, which step Claude is on, what the step is and how long that step has been running. The time in brackets is still the time of the whole turn.

The bar counts **steps, not time**. A long step can keep it in one place for minutes, so the line always names the step and its time keeps running. It is full, and the optional percentage reaches 100%, only when Claude has finished its answer too. (The squares and dots stand for single steps, so they fill up as soon as the last step is done.)

When Claude reports no steps, as in a short task, an empty bar with one cell running through it takes their place: `▕░░░█░░░░░░▏ · Cogitating…`. This one measures nothing, so it has no number; it only shows that Claude is working. With *spinning dots* only the dots turn, with *no bar* nothing is added. When a larger task starts that way, the real bar replaces it as soon as Claude sends its steps. You can turn it off in `/progress`.

## When the work ends

The bar stays in the chat, so you can see whether the task was finished:

| What happened | What you see |
|---|---|
| Everything is done | `✻ ▕██████████▏ 3/3 · Baked for 3m` |
| Claude stopped before the end, for example to ask you something | `✻ ▕█████░░░░░▏ paused at 2/3: Running tests · Baked for 3m` |
| You interrupted it | `∷ task-progress: ▕█████░░░░░▏ paused at 2/3: Running tests` |

## Settings

Type `/progress`. A pane opens with a live preview, also while Claude is working. Nothing changes until you choose **Apply to this chat** or **Apply to all chats**. The pane stays open after that; close it with Esc, × or **Quit (ESC)**, which drop what you have not applied. A chat with settings of its own keeps them when you apply others to all chats from elsewhere.

| Setting | Choices |
|---|---|
| **Bar** | see below |
| **Counter** | current step/all steps, percent of steps, both, off |
| **Without steps** | the moving bar, or nothing |
| **Steps in history** | show or hide the `▸ 2/3 Running tests` lines in the chat |
| **After the task** | keep the bar, only when not finished, nothing |
| **Update check** | every 12 hours, only by hand |

| Bar | Looks like |
|---|---|
| blocks (default) | `▕█████░░░░░▏ 3/5` |
| thin line | `━━━━━───── 3/5` |
| one square per step | `■ ■ ◧ □ □ 3/5` |
| one dot per step | `●●◐○○ 3/5` |
| plain characters | `[#####-----] 3/5` |
| pacman | `▕     ᗧ····▏ 3/5`, opening and closing its mouth |
| spinning dots | `⢎⡱ 3/5`, turning while Claude works |
| no bar | `3/5` |

Only pacman and the spinning dots move by themselves; the others change with the steps.

With more than 10 steps, the squares and dots are drawn as blocks.

Settings applied to one chat stay with it when you resume it with `claude -r`.

The update check reads the version number from this repository on GitHub, sends no data about you and never installs anything by itself. After a failed check it tries again in an hour. Turn it off in `/progress`; it also stays off when `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set. **Check for updates** in the pane does it at once and shows the installed version, the one on GitHub and when it was last checked.

In the Claude desktop app the bar looks like this:

<img src="assets/desktop-progress.png" alt="The working line in the Claude desktop app with the bar, the step and its time" width="520">

and the same settings are drawn as menus:

<img src="assets/desktop-settings.png" alt="The /progress pane in the Claude desktop app: a preview of the bar and menus for its look" width="480">

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install task-progress --marketplace tomikcz987/claude-task-progress
```

From a shell:

```
claude plugin install task-progress --marketplace tomikcz987/claude-task-progress
```

Start a new session after installing.

⭐ **Do you like it?** Give the repository a star on GitHub. It helps other Claude Code users find the mod.

## How it works

The mod gives Claude a small tool, `update_steps`, and asks it to use the tool for tasks with three or more steps. Claude sends the list of steps and which one it is working on; the mod draws the rest. A short note in the system prompt reminds Claude of the tool. The same note goes, unseen, with your first prompt, because a resumed chat (`claude -r`) keeps its old system prompt. Subagents don't get the tool. The tool changes nothing but the display, so it never asks for permission. You don't need to edit `CLAUDE.md`.

## Limitations

- **Made for the terminal.** The bar also shows in the Claude desktop app (Code tab, tried on Linux), but that app has a task list of its own. There is no bar in VS Code, the mobile app or on the web.
- Tested on Linux in Konsole (KDE) with a dark theme. If something looks wrong in your terminal, please [open an issue](https://github.com/tomikcz987/claude-task-progress/issues); the *plain characters* bar should work with any font.
- The display is as accurate as Claude's reports. Claude may skip the list for a task, or report several steps at once.
- It costs some tokens: the tool's instructions in every chat, and each report, because Claude sends the whole list every time.
- After you reopen a chat, the bars of tasks that ended earlier are gone from their closing lines.

## License

MIT
