# Session Canvas

A canvas over the Claude Code sessions running in herdr. Project areas come from Linear projects, each ticket shows the status of its session, and clicking a ticket opens the conversation in a sidebar where you can write to it.

It runs on your own machine and controls your own sessions: it types into them, answers their prompts and starts new ones. The server has no login and listens on 127.0.0.1 only, so don't expose it on a network. To share it, everyone runs their own copy.

## What you need

- macOS or Windows (see [Windows](#windows) for the differences).
- Node 22 or newer (the server uses the built-in `node:sqlite`).
- [herdr](https://github.com/herdrdev/herdr), running. The canvas talks to its socket at `~/.config/herdr/herdr.sock` (on Windows, the named pipe for `%APPDATA%\herdr\herdr.sock`).
- Claude Code.
- A personal Linear API key with write access: Linear › Settings › Security & access › Personal API keys. The canvas assigns tickets to you when work starts on them.
- For cruise: the Claude in Chrome extension (the verifier tests features in Chrome).

## Set up

The quickest way: open Claude Code in this folder and run `/setup`. It checks what is installed, asks for your settings, writes `.env`, adds the wall hooks and starts the app. To do it by hand:

```
npm install
cp .env.example .env
npm run dev            # http://127.0.0.1:4300
```

In `.env`, set at least:

- `LINEAR_API_KEY`, your own key. The canvas uses its owner's Linear name to tell which tickets are yours.
- `DEFAULT_REPO`, the repo new sessions start in, unless a project sets its own folder.
- `TERMINAL_APP`, the app herdr runs in (Ghostty, iTerm, Terminal). macOS only; leave it empty on Windows.

If your Claude config folder is not `~/.claude`, set `CLAUDE_CONFIG_DIR` to it and start `CLAUDE_CMD` with the same folder, so the canvas finds the sessions it starts. `.env.example` explains the optional settings, such as `SESSION_ENV` for extra environment in ticket sessions and `SCOPING_SKILL` and `TICKET_SKILL` for the scoping session.

### Share the wall with your sessions

Sessions read the wall through two hooks. Add them to `settings.json` in your Claude config folder (`~/.claude/settings.json` by default), with the path to your copy of this repo:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "node /path/to/session-canvas/bin/wall.mjs hook", "timeout": 5 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node /path/to/session-canvas/bin/wall.mjs hook", "timeout": 5 }] }]
  }
}
```

If you use nvm, hooks may not find `node`; write the full path instead (`which node`). The hook stays silent when the canvas is not running, so sessions work as usual without it.

On Windows, write the path with forward slashes, for example `node C:/Users/you/projects/session-canvas/bin/wall.mjs hook`: Claude Code runs hooks in Git Bash, where backslashes are escape characters.

### Windows

Everything works the same as on macOS, with these differences:

- Install the [Windows build of herdr](https://herdr.dev/tui/docs/windows-beta/) (the herdr TUI, `herdr.exe`; the separate Herdr desktop app and herdr-core `hc` have a different API the canvas does not use) and [Claude Code for Windows](https://docs.claude.com/en/docs/claude-code/setup) (which needs Git for Windows). `node`, `git`, `gh` and `claude` must be on `PATH`.
- herdr listens on a named pipe. The canvas finds it from `HERDR_SOCKET_PATH`, or `%APPDATA%\herdr\herdr.sock` by default. If herdr keeps its config elsewhere, set `HERDR_SOCKET` in `.env` to the socket path (`\\.\pipe\...` names are used as they are).
- herdr panes on Windows run PowerShell or cmd.exe, which cannot run the shell command the canvas types on macOS. Instead the canvas types `node bin/launch.mjs <file>`, which sets the session's environment and starts `CLAUDE_CMD` with the right arguments. `CLAUDE_CMD` and `SESSION_ENV` keep the same `NAME=value command` form as on macOS.
- "Show in herdr" focuses the pane in herdr but cannot bring the terminal window to the front, so `TERMINAL_APP` is ignored.
- The usage check starts a short Claude session in `%USERPROFILE%\.herdr\worktrees`. Claude asks once whether to trust that folder: run `claude` there and choose "Yes, I trust this folder", or the usage meters stay empty.
- Windows has no foreground process group, so when herdr does not report Claude's process ID, a pane is matched to the newest running Claude session started in the same folder.
- `.gitattributes` keeps LF line endings, so the repo checks out the same as on the Mac.

## What it does

- **Canvas.** One area per started or planned Linear project you lead or are a member of. Tickets are coloured by their session's status: red is waiting for you, green is working.
- **Sidebar.** The session's conversation and an input. When a session asks a question or wants permission, its choices show as buttons. Attach files with the paperclip, by pasting a screenshot or by dropping them on the input: they are saved in `data/attachments` for 30 days and their paths are added to the message, so Claude sees images inline. A ticket's test result has its own tab, named after the result, so the conversation keeps the space. A ticket with several open pull requests has a test for each: "Test it now" on a pull request tests that one, in the session's folder when it is on the pull request's branch and otherwise in a folder of its own, on a `canvas-test/…` branch so the pull request's branch stays free for the session. Tests run one at a time, and a failed test of one pull request is sent to the session but not run again on its own. While a test waits or runs, "Stop" ends it without a result, and "Open the test session" shows the session that runs it, where you can read along, ask it something or interrupt it. That session stays open until it has been quiet for three minutes after reporting, or until the same test starts again. A test you stopped is not run again, by cruise either, until you start it. Typing `/` at the start of a message lists the session's slash commands, its skills and Claude Code's own, to pick with the arrow keys and Enter or Tab. The session's model shows below the input: click it, or type `/model ` and pick one, to switch. Claude Code also saves that model as the default for new sessions.
- **The wall.** Decisions (with a why), reminders and open questions per project, shown left of the project at its height, in as many columns as they need. Sessions get them through the hooks above and can post with `bin/wall.mjs ask|propose`. Their suggestions need your confirmation before they are shared. Sessions are told to write an entry like a note to a colleague: what is needed on every task, with the background in a ticket comment or a file. Every live entry reaches every session; nothing on the wall is held back. "Tidy" on the wall asks the project boss to read all of it: it suggests one shorter reminder in place of reminders that overlap or run long, and posts entries that conflict as a question. A suggestion lists the reminders it replaces, with who wrote them, and nothing changes until you confirm it.
- **Shared wall.** Everyone on a Linear project shares one wall through a "Session Canvas wall" document in the project. On every Linear sync, and a few seconds after you change the wall, the canvas merges it with the document: the newer version of each entry wins, and removed entries stay removed. Each entry says who wrote it and when, and sessions are told to bring conflicting entries to you with both sides laid out instead of picking one. Suggestions from sessions stay on your canvas until you confirm them.
- **Project boss.** One Claude session per project, started in the repo root. It is the project's knowledge base and where you discuss direction; it does not implement tickets.
- **Other sessions.** Sessions that belong to no ticket or project are listed under "Other sessions". "+ New session" below the list starts a plain Claude session in a new herdr pane, for work outside any project, such as reviewing someone else's pull request. It starts in `OTHER_SESSION_DIR`, or else in the folder that holds `DEFAULT_REPO`.
- **Scope this project.** On a project without tickets, starts the boss as a scoping session (`SCOPE_MODEL`, `SCOPE_EFFORT`). It reads the spec in Linear and the code, asks you how to build it, posts the answers to the wall and shows a draft plan as dashed cards. Nothing is created in Linear until you approve the plan.
- **Shared projects.** Starting work on a ticket assigns it to you in Linear, after checking that nobody else took it in the meantime; a ticket someone else has asks before taking it over. Starting work also moves the ticket to In Progress. Other people's tickets show their avatar and name and are dimmed, a project with other people's tickets has a switch to show only yours, and a ticket blocked by someone else's names who has the blocker. Pull requests on the project's tickets that wait for your review on GitHub are listed in its header.
- **Cruise.** Per project or milestone: starts unblocked tickets assigned to you or nobody, leaves other people's tickets alone (it neither starts them nor waits for them to move to the next milestone), up to `CRUISE_MAX_SESSIONS` at a time, until each has a pull request ready to merge and verified. A separate verifier session tests each ticket in Chrome, on servers it starts itself from the code under test and stops afterwards (never the project's shared servers, which run another branch), one at a time, and only once CodeRabbit has approved its pull request (in repositories CodeRabbit reviews). Cruise never merges.
- **Pull requests and watches.** Once a ticket's session has opened a pull request, the ticket waits for you with "Start a watch on the pull request", and the pull request in the sidebar has a "Watch" button. A watch is the canvas's own: it reads the pull request from GitHub once a minute, and when a check fails, CodeRabbit asks for changes, someone comments or reviews, the branch conflicts with its base or the session has left a commit unpushed, it types what it found into the ticket's session, followed by the instructions from Settings. Because that message is typed at the session's prompt, the session works with everything it normally may do: it can fix, reply on the pull request, run the review the push gate asks for and push. It is told to ask you, as a question in the session, only when a decision is really yours, and never to merge. The canvas waits until the session has sat at its prompt for 45 seconds, and until a new comment is two minutes old, so it does not cut in on you or on a review that arrives in pieces. When CodeRabbit skipped a commit or has not reviewed it in 30 minutes, the watch asks it once with `@coderabbitai review`. The ticket comes back to you when the pull request is ready to merge, when the session asks you something, when the session went back to the pull request and left the work there (the ticket says what is left), after the watch has sent the session back 8 times, after 8 CodeRabbit rounds, or when an approval followed an `@coderabbitai approve` or `resolve` command. A watch runs until the pull request is merged or closed, the session is closed or you stop it with the same button; stopping and starting it resets the count. A ticket with several pull requests has a "Watch" button on each, and one session can watch them all: it is sent back to one pull request at a time. Claude Code's own `/steward` still works when you type it in the sidebar, and the canvas shows it as a watch that takes the whole session, but `/steward` cannot push past a push gate between your messages, which is why the canvas has its own.
- **Settings.** The gear in the header holds the choices that differ between people and teams, saved in the canvas's database. So far: the model the canvas starts sessions on (Claude Code's default unless you pin one, which keeps a `/model` switch in one session from deciding it for cruise), what a watch tells the session to do, and the review bot a watch also reads (CodeRabbit by default, or none).
- **Usage meters.** How much of each Claude limit is used and the time until it resets, read every `USAGE_EVERY_MINUTES` by opening a short-lived session and running `/usage`.

## How it works

- Session list and status come from herdr's socket API (`agent.list`), polled every second.
- A pane is matched to its transcript through the Claude process ID: `<CLAUDE_CONFIG_DIR>/sessions/<pid>.json` gives the session ID.
- A session belongs to a ticket when its git branch or folder name contains the ticket identifier (for example `abc-123`).
- A pending question or permission prompt is not in the transcript until it is answered, so its choices are read from the terminal screen.
- Input goes through herdr (`agent.prompt`, `agent.send_keys`). Starting a ticket creates a herdr worktree on the ticket's Linear branch name and runs `CLAUDE_CMD` there.
- Layout, the wall, plans and cruise state are stored in `data/canvas.db`. Linear issues and blocked-by relations are re-fetched every two minutes.
- `data/` and `.env` are not committed.
