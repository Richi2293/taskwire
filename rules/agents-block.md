## Project tasks (taskwire)

This project's tasks are managed with the `taskwire` CLI. Before reading or writing tasks, run `taskwire rules` and follow it: those rules apply only to task management (tasks, comments, checklists, statuses), not to the code.

- If `taskwire` is not installed, ask the user before installing it with `npm install --global @richi2293/taskwire` (Node >= 24.7).
- Before starting a piece of work, look for a related task with `taskwire tasks --search <words>`.
- When you work on a task, move it to in progress as your first step, before any design, plan or code.
- Never put secrets, tokens or personal data in tasks or comments.
- Never run `taskwire account add`: only the user registers spoolwire servers.
