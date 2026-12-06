# Working in this repo

This repo is changed from more than one computer, often by an AI agent on each. Follow this routine so the copies never drift apart.

1. **Pull before you change anything.** Run `git fetch origin` and `git status -sb`. If you are behind, run `git pull --ff-only`. If you have uncommitted changes, `git stash -u`, pull, then `git stash pop`. Never start work on an out-of-date copy.
2. **Make the change.**
3. **Commit it** once it works: one commit per change, with a message that says what changed and why.
4. **Pull again, then push.** Run `git pull --rebase` so your commit lands on top of anything pushed in the meantime, check that it still builds (`npx tsc --noEmit -p .`), then `git push`.
5. **Leave nothing behind.** At the end of a session, nothing should be uncommitted or unpushed. If something must stay that way, tell the user why.

When you work on a branch, for example in a cloud session that opens a pull request: branch from a freshly pulled `main`, and delete the branch once its pull request is merged.

Never `source .env` in a shell: some values contain spaces (`CLAUDE_CMD`, `START_PROMPT`) and would run as commands.
