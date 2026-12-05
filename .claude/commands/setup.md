---
description: Set up Session Canvas on this machine — checks what is installed, asks for your config, writes .env, adds the wall hooks and starts the app
---

Set up Session Canvas for the person you are talking to, on their machine, from this repo. README.md describes the app and every setting; read it first. Go step by step, say in one line what each step is for, and ask only what you cannot find out yourself. When there is a sensible default, propose it and let them confirm.

## 1. Check what is installed

Check, and report as a short list:

- The system: macOS (`uname`) or Windows (`$env:OS` in PowerShell, or `uname` showing MINGW/MSYS in Git Bash). On Windows, follow the Windows notes in README.md: "Show in herdr" cannot bring the terminal to the front, and the commands below have Windows equivalents (`where` for `which`, `%APPDATA%` for `~/.config`). On any other system, say that nothing has been tried there and ask whether to go on.
- Node 22 or newer (`node --version`). Older: stop and ask them to install Node 22 first.
- herdr (`which herdr`) and that it is running: its socket is at `~/.config/herdr/herdr.sock` (on Windows a named pipe for `%APPDATA%\herdr\herdr.sock`) unless they set `HERDR_SOCKET`. Missing: point them to https://github.com/herdrdev/herdr and wait.
- Claude Code (`which claude`).

## 2. Ask for their settings

Find what you can, then ask the rest, a few questions at a time:

- **Claude config folder.** Default `~/.claude`. If `CLAUDE_CONFIG_DIR` is set in their environment, or more than one folder like `~/.claude*` holds a `sessions` folder, ask which one their everyday sessions use. Sessions the canvas starts must use the same folder, so `CLAUDE_CMD` is `claude` for `~/.claude` and `CLAUDE_CONFIG_DIR=<folder> claude` for any other.
- **Default repo.** The repo new ticket sessions start in, unless a project sets its own folder. Ask which repo they work in most, and check that the folder exists and is a git repo.
- **Terminal app.** The app herdr runs in, used by "Show in herdr". Check `/Applications` for Ghostty, iTerm and Terminal and offer the ones you find. On Windows, skip this and leave `TERMINAL_APP` empty.
- **Optional settings.** List them with their defaults from `.env.example` and ask whether to change any: cruise sessions at a time, minutes between usage checks, model and effort for scoping, extra environment for ticket sessions (`SESSION_ENV`, for example a setting their own push or review hooks read), and skills for the scoping session (`SCOPING_SKILL` to guide the conversation, `TICKET_SKILL` to write each ticket). Most people keep the defaults and leave the rest empty.

## 3. Write .env and connect their ticket sources

Ask where their tickets live: Linear, GitHub issues, GitLab issues, or a mix. Projects from Linear appear by themselves; GitHub and GitLab projects are added per repository on the canvas with "Add project". Do only the parts below that they use.

Never ask them to paste a key or token into this conversation: it would end up in the transcript.

### Linear

1. If `.env` already exists, show which settings it has (never print `LINEAR_API_KEY`) and ask whether to update it or leave it.
2. Write `.env` from `.env.example` with their answers, leaving `LINEAR_API_KEY=` empty.
3. Ask them to create a personal API key in Linear (Settings › Security & access › Personal API keys), paste it after `LINEAR_API_KEY=` in `.env` themselves, and tell you when it is done.
4. Check the key without printing it. Read only that line; never source `.env` in the shell, because values with spaces such as `CLAUDE_CMD` would run as commands:
   `curl -s https://api.linear.app/graphql -H "Authorization: $(grep '^LINEAR_API_KEY=' .env | cut -d= -f2-)" -H 'Content-Type: application/json' -d '{"query":"{ viewer { displayName email } }"}'`
   Tell them which Linear name the key belongs to. The canvas uses that name to decide which tickets are theirs, so it must be their own key, not a shared one.

### GitHub

The canvas reads GitHub issues with the gh CLI, as the account gh is signed in to. Check `gh auth status`; if it is not signed in, ask them to run `gh auth login` themselves. For GitHub Enterprise, set `GITHUB_HOST` in `.env` so `owner/repo` resolves to their server.

### GitLab

1. Ask them to create a personal access token with the `read_api` scope (GitLab › Preferences › Access tokens), paste it after `GITLAB_TOKEN=` in `.env` themselves, and tell you when it is done. Public projects work without one.
2. For a self-hosted GitLab, set `GITLAB_HOST` to its host name, for example `gitlab.example.com`.
3. Check the token without printing it: `curl -s https://<host>/api/v4/user -H "PRIVATE-TOKEN: $(grep '^GITLAB_TOKEN=' .env | cut -d= -f2-)"` and tell them which username it belongs to. The canvas compares that name with issue assignees.

## 4. Share the wall with their sessions

The wall reaches sessions through two hooks in `<config folder>/settings.json`, both running `<node> <this repo>/bin/wall.mjs hook` with a timeout of 5 (README.md shows the exact JSON).

- Use absolute paths: `which node` for node (hooks may not find node when it comes from nvm), and the absolute path of this repo. On Windows, write both with forward slashes (`C:/Users/...`), because hooks run in Git Bash.
- Read their settings.json first. Add the two hooks next to any hooks already there, and change nothing else. If the hooks are already there, leave them.
- Show them the change and ask before writing. Save a copy as `settings.json.bak-before-session-canvas` first.

## 5. Let new sessions start without the trust dialog

The canvas starts ticket sessions in herdr worktrees under `~/.herdr/worktrees`. If Claude has not been told to trust that folder, each new session stops at the trust dialog. Ask them to run `claude` once in `~/.herdr/worktrees` (create the folder if it does not exist), accept the dialog and quit. Folders inside it then start trusted.

## 6. Install and start

1. `npm install`
2. Start `npm run dev` in the background and wait for both lines: `session-canvas server on http://127.0.0.1:4310` and Vite's `http://127.0.0.1:4300/`. On an error, read it, fix what is in your reach, and otherwise explain it plainly.
3. Open http://127.0.0.1:4300 (`open http://127.0.0.1:4300`; on Windows `start http://127.0.0.1:4300`).
4. If they use Linear, check `curl -s http://127.0.0.1:4310/api/board` lists their Linear projects. The canvas shows only started or planned projects they lead or are a member of; if none appear, say that this is the likely reason.
5. If they use GitHub or GitLab, tell them to click "Add project" on the canvas and name the repository (and a label, if one repository holds several projects).

## 7. Finish

Summarise in a few lines: what was set, where (`.env`, the settings file and its backup), how to start the canvas again (`npm run dev` in this folder), and what cruise needs that you did not set up: the Claude in Chrome extension for the verifier.
