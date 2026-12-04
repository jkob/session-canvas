# Session Canvas

A canvas over the Claude Code sessions running in herdr. Project areas come from Linear projects, each ticket shows the status of its session, and clicking a ticket opens the conversation in a sidebar where you can write to it.

It runs on your own machine and controls your own sessions: it types into them, answers their prompts and starts new ones. The server has no login and listens on 127.0.0.1 only, so don't expose it on a network. To share it, everyone runs their own copy.

## What you need

- macOS. "Show in herdr" uses `open -a`; nothing else has been tried on another system.
- Node 22 or newer (the server uses the built-in `node:sqlite`).
- [herdr](https://github.com/herdrdev/herdr), running. The canvas talks to its socket at `~/.config/herdr/herdr.sock`.
- Claude Code.
- A personal Linear API key: Linear › Settings › Security & access › Personal API keys.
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
- `TERMINAL_APP`, the app herdr runs in (Ghostty, iTerm, Terminal).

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

## What it does

- **Canvas.** One area per started or planned Linear project you lead or are a member of. Tickets are coloured by their session's status: red is waiting for you, green is working.
- **Sidebar.** The session's conversation and an input. When a session asks a question or wants permission, its choices show as buttons.
- **The wall.** Decisions (with a why), reminders and open questions per project, shown left of the project. Sessions get them through the hooks above and can post with `bin/wall.mjs ask|propose`. Their suggestions need your confirmation before they are shared.
- **Project boss.** One Claude session per project, started in the repo root. It is the project's knowledge base and where you discuss direction; it does not implement tickets.
- **Scope this project.** On a project without tickets, starts the boss as a scoping session (`SCOPE_MODEL`, `SCOPE_EFFORT`). It reads the spec in Linear and the code, asks you how to build it, posts the answers to the wall and shows a draft plan as dashed cards. Nothing is created in Linear until you approve the plan.
- **Cruise.** Per project or milestone: starts unblocked tickets assigned to you or nobody, up to `CRUISE_MAX_SESSIONS` at a time, until each has a pull request ready to merge and verified. A separate verifier session tests each ticket in Chrome, one at a time. Cruise never merges.
- **Usage meters.** How much of each Claude limit is used and the time until it resets, read every `USAGE_EVERY_MINUTES` by opening a short-lived session and running `/usage`.

## How it works

- Session list and status come from herdr's socket API (`agent.list`), polled every second.
- A pane is matched to its transcript through the Claude process ID: `<CLAUDE_CONFIG_DIR>/sessions/<pid>.json` gives the session ID.
- A session belongs to a ticket when its git branch or folder name contains the ticket identifier (for example `abc-123`).
- A pending question or permission prompt is not in the transcript until it is answered, so its choices are read from the terminal screen.
- Input goes through herdr (`agent.prompt`, `agent.send_keys`). Starting a ticket creates a herdr worktree on the ticket's Linear branch name and runs `CLAUDE_CMD` there.
- Layout, the wall, plans and cruise state are stored in `data/canvas.db`. Linear issues and blocked-by relations are re-fetched every two minutes.
- `data/` and `.env` are not committed.
