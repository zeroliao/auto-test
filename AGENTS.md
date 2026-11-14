# Project Rules

## Isolated Worktree Delivery

- Before reporting a task complete, inspect the project's Codex sessions and `git worktree list` to identify every active or relevant isolated worktree.
- Compare the task-related changes in each worktree with the intended real project checkout. Do not assume that a shared branch, matching commit, session completion, or an earlier handoff automatically delivered working-tree changes.
- Transfer every task-owned change that is missing from the real checkout. Reconcile files and hunks individually so newer real-checkout work and unrelated user changes are preserved; do not overwrite a newer implementation with an older worktree version.
- Run the relevant tests and checks from the real checkout after transferring changes. Report any worktree changes intentionally left out and why.
- Preserve the real checkout's staged and unstaged state. Do not stage, commit, reset, or restore unrelated changes unless the user explicitly asks.
