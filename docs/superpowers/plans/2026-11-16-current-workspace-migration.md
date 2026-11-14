# Current Workspace Migration Plan

> **For agentic workers:** Read this plan and `AGENTS.md` before changing the migrated workspace. Preserve the existing Git index and working tree; do not reset, clean, stage, or commit files as part of migration.

**Goal:** Move the current AutoTest project to a new Windows computer without a remote Git repository, preserving the current local Git history and all source changes so Codex can continue development.

**Architecture:** Copy the project folder directly through an encrypted external drive or trusted local network. Keep the `.git` directory so the existing commit, branches, staged index, unstaged edits, and untracked source files arrive together. Reinstall generated dependencies on the destination and configure secrets there.

**Tech Stack:** Windows, Git, PowerShell/Robocopy, Node.js 22 via nvm-windows, npm, Playwright, Codex desktop.

**Spec:** Current workspace state on 2026-11-16; no remote Git repository is configured.

## Global Constraints

- Keep `key.json` and `.env` out of the transfer copy; enter model credentials again on the destination.
- Preserve the `.git` directory and copy dotfiles, including `AGENTS.md`, `.nvmrc`, and `.env.example`.
- Do not use `git clone`, `git pull`, `git reset`, `git clean`, or `robocopy /MIR` for this migration.
- `node_modules`, build output, test results, Playwright transform cache, and `.codegraph` can be regenerated.
- `.autotest` contains local run state; the standard source transfer excludes it. Copy it separately only after reviewing local settings and artifacts for secrets.
- Keep the copied repository local. No remote is required to open it or continue coding in Codex.

---

### Task 1: Remove the temporary capability-routing worktree

**Files:**
- Preserve: `.superpowers/sdd/2026-11-14-capability-based-model-routing/`
- Remove after preservation: the separate `capability-model-routing` Git worktree and its local branch.

- [x] Copy the 28 unique task briefs, reports, review diffs, baselines, and progress records into the main workspace under `.superpowers/sdd/2026-11-14-capability-based-model-routing/`.
- [x] Remove the secondary worktree and its branch after verifying the destination records exist. The routing implementation is already present in the main workspace; do not copy the older source snapshot over it.
- The obsolete `web/src/pages/Cases.tsx`, `web/src/pages/Groups.tsx`, and `web/src/styles.css` snapshots were not transferred; the main workspace has their newer replacements.

### Task 2: Copy the project to removable media

**Files:**
- Copy: the complete project folder, including `.git` and source/config/docs files.
- Exclude: `node_modules`, `.autotest`, `.codegraph`, `dist`, `test-results`, `playwright-transform-cache`, `playwright-report`, `coverage`, `key.json`, and `.env`.

- [ ] Connect an encrypted external drive or choose a trusted local network destination.
- [ ] In PowerShell on the old computer, run:

```powershell
$source = 'C:\Users\Administrator\Desktop\code\autoTest'
$destinationRoot = Read-Host 'Enter the external-drive or trusted-network destination path'
$destination = Join-Path $destinationRoot 'autoTest'
$excludeDirs = @('node_modules', '.autotest', '.codegraph', 'dist', 'test-results', 'playwright-transform-cache', 'playwright-report', 'coverage')
$excludeFiles = @('key.json', '.env')
robocopy $source $destination /E /COPY:DAT /DCOPY:DAT /R:2 /W:1 /XJ /XD $excludeDirs /XF $excludeFiles
if ($LASTEXITCODE -ge 8) { throw "Robocopy failed with exit code $LASTEXITCODE" }
```

- [ ] Confirm the copy completed without Robocopy errors. `/E` copies hidden `.git` contents; this command does not mirror or delete destination files.
- [ ] Keep the original computer's project folder unchanged until the destination copy has passed verification.

### Task 3: Prepare the new computer

**Files:**
- Open: the copied `autoTest` folder as a local folder in Codex.

- [ ] Install Git, nvm-windows, Node.js 22, and Codex desktop; sign in to the same Codex account.
- [ ] In the copied project folder, run:

```powershell
nvm install 22
nvm use 22
node --version
npm ci
npx playwright install chromium
```

- [ ] Configure the model API key on the new computer through the project's local settings or another approved local secret store. Do not add it to Git.
- [ ] If prior run history is needed, transfer `.autotest` separately only after checking that its local settings do not contain credentials.
- [ ] If CodeGraph is desired on the new path, initialize its index there rather than copying the old path-bound `.codegraph` data.

### Task 4: Verify and resume

**Files:**
- Read: `AGENTS.md`, `README.md`, `docs/verification.md`, and the applicable `docs/superpowers` plan/spec.

- [ ] Run `git status --short --branch` and confirm the local branch and staged/unstaged/untracked project files are present. `git remote -v` should remain empty.
- [ ] Run `npm run typecheck`, `npm run test:unit`, `npm run test:integration`, `npm run build`, and `npm run test:e2e`.
- [ ] Open the project folder in Codex and start a local task with this handoff: “This is the migrated AutoTest workspace. Read `AGENTS.md`, `README.md`, `docs/verification.md`, and the relevant project plan first. Inspect `git status` and continue from the existing working tree. Preserve staged, unstaged, and untracked changes; do not reset, clean, stage, commit, or configure a remote unless I ask.”

## Handoff Notes

- The current repository has no configured remote. The local `.git` directory is the source of its history and current index state.
- The main workspace is the authoritative source. The removed capability-routing worktree was based on the same commit and contained an older copy of project files; its distinct implementation records are preserved separately.
- The local Codex conversation is not part of the project folder. Use the handoff prompt above and the preserved project plans/reports to resume work in a new local Codex task.
