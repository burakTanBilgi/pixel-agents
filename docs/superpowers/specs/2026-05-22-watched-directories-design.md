# Watched Directories — Design

**Date:** 2026-05-22
**Status:** Approved design — ready for implementation planning
**Builds on:** the Severance feature (`feat/severance`) — reuses `adoptExistingFolderSessions`, `getSeveranceDir`, `readSeveranceIndex`.

## Overview

The Pixel Agents office only shows Claude conversations for the **current VS Code
workspace folder**. The "Watch All Sessions" toggle additionally surfaces
recently-active sessions from _every_ `~/.claude/projects/` directory, but it is
all-or-nothing and active-only. A user with conversations in **other
repositories** has no way to bring just those repos into the office.

**Watched Directories** adds a user-curated list of extra directories. Every
conversation in each watched directory appears in the office as an "employee" —
exactly the treatment the current workspace folder already gets. The feature
deliberately mirrors the existing "Asset Directories" feature (`config.json`
list + Settings-modal Add/Remove + folder picker).

## Goals

- A curated, user-controlled list of additional directories to watch.
- Each watched directory shows **all** its conversations as employees
  (consistent with how the current folder behaves).
- Add and remove take effect **live** — no panel reload.
- Watched-directory conversations are fully first-class: selectable, fireable,
  graveyard-eligible (Severance).
- The list persists in `~/.pixel-agents/config.json`.

## Non-goals

- Cross-window live config sync. A change applies on the window that made it;
  other windows pick it up on their next reload. This matches the existing
  Asset Directories feature, which also does not watch `config.json`.
- Replacing or changing "Watch All Sessions" — it stays as-is, orthogonal.
- Per-directory scope options — the user chose "all conversations" uniformly,
  so there is no per-directory active-only toggle.

## User-facing behavior

1. The Settings modal gains a **"Watched Directories"** section: an
   "Add Watched Directory" action (opens a folder picker) and a list of the
   watched directories, each with an `×` remove button.
2. Adding a directory → every conversation in it immediately appears as an
   office employee (no reload).
3. Removing a directory → its employees immediately disappear from the office.
4. Watched-directory employees can be fired and rehired like any other; fired
   ones go to the severance graveyard.
5. The watched list survives reloads and is shared across VS Code windows
   (read from `~/.pixel-agents/config.json` on boot).

## Architecture

The feature mirrors the existing **Asset Directories** implementation almost
exactly. New backend logic is minimal; one genuinely new helper is required.

### Component 1 — Config (`src/configPersistence.ts`)

`PixelAgentsConfig` gains `watchedDirectories: string[]` (absolute repo-root
paths). `DEFAULT_CONFIG` includes `watchedDirectories: []`. `readConfig()`
validates it — filtering to string entries, defaulting to `[]` on a missing or
malformed field — exactly as it already does for `externalAssetDirectories`.

### Component 2 — Message protocol

- webview → extension: `addWatchedDirectory`; `removeWatchedDirectory { path }`.
- extension → webview: `watchedDirectoriesUpdated { dirs: string[] }`; plus a
  `watchedDirectories: string[]` field added to the existing `settingsLoaded`
  message.

### Component 3 — Settings UI

`webview-ui/src/components/SettingsModal.tsx` gains a "Watched Directories"
section mirroring the Asset Directories section: an "Add Watched Directory"
menu item posting `addWatchedDirectory`, and a list of the directories, each
row showing the dir's basename with an `×` `Button` posting
`removeWatchedDirectory { path }`.

`webview-ui/src/hooks/useExtensionMessages.ts` holds `watchedDirectories` state,
set from the `settingsLoaded` message and the `watchedDirectoriesUpdated`
message, and returns it. `webview-ui/src/App.tsx` passes it to `SettingsModal`.

### Component 4 — Boot registration

In `PixelAgentsViewProvider.ts`'s `webviewReady` handler, after the primary
workspace folder (and any multi-root folders) are registered, loop over
`readConfig().watchedDirectories`. For each `dir`:

- `const pd = getProjectDirPath(dir)` — converts the repo path to its
  `~/.claude/projects/<hash>` directory.
- Skip if `pd` equals the primary `projectDir` or a multi-root folder's project
  dir (already scanned) — avoids double registration.
- `ensureProjectScan(pd, ...)` then `adoptExistingFolderSessions(pd, firedSessionIds, ...)`.

This is the exact treatment the current workspace folder receives, so every
conversation in every watched directory becomes an employee. `firedSessionIds`
is the same set already computed for the primary folder.

### Component 5 — Add handler

`addWatchedDirectory`: `vscode.window.showOpenDialog` (folders only) → if a
directory is chosen and not already in `config.watchedDirectories`, append and
`writeConfig` → `getProjectDirPath(dir)` → `ensureProjectScan` +
`adoptExistingFolderSessions` for it → post `watchedDirectoriesUpdated`. The
conversations appear immediately. A cancelled picker or a duplicate is a no-op
for scanning (the duplicate still re-posts the unchanged list).

### Component 6 — Remove handler

`removeWatchedDirectory { path }`:

1. `writeConfig` with `path` filtered out of `watchedDirectories`.
2. Compute `removedPd = getProjectDirPath(path)`.
3. **Guarded eviction.** Build a set of project dirs that must be _kept_: every
   current workspace folder's project dir, plus every still-watched directory's
   project dir. Evict each agent whose `projectDir === removedPd` **only if**
   `removedPd` is not in the keep-set. Eviction follows the proven
   `setWatchAllSessions`-off recipe per agent: record in `dismissedJsonlFiles`,
   delete from `knownJsonlFiles`, `removeAgent(...)`, post `agentClosed`.
4. `untrackProjectDir(removedPd, knownJsonlFiles)` (Component 7) — but only if
   `removedPd` is not in the keep-set.
5. Post `watchedDirectoriesUpdated`.

The guard ensures removing a watched directory that happens to coincide with
the live workspace folder (or another still-watched directory) never evicts
those still-legitimate agents or stops scanning a still-needed directory.

### Component 7 — New `fileWatcher.ts` export: `untrackProjectDir`

`trackedProjectDirs` in `fileWatcher.ts` is currently **add-only** —
`ensureProjectScan` only ever adds to it. Removing a watched directory must
also stop the shared scan timer from scanning it.

New exported function `untrackProjectDir(projectDir: string, knownJsonlFiles: Set<string>): void`:

- Removes `projectDir` from the module-level `trackedProjectDirs` set.
- Removes every `seededMtimes` entry and every `knownJsonlFiles` entry whose
  path is inside `projectDir`.
- Idempotent — a no-op if `projectDir` was not tracked.

### Component 8 — Firing / graveyard

No new code. Watched-directory conversations are ordinary `isExternal` agents,
already selectable and fireable. The Severance graveyard already renders all
fired entries regardless of which directory they came from.

## Data flow

```
Add:    SettingsModal "Add Watched Directory" → addWatchedDirectory
        → showOpenDialog → writeConfig
        → ensureProjectScan + adoptExistingFolderSessions
        → agentCreated (per conversation) + watchedDirectoriesUpdated

Remove: SettingsModal × → removeWatchedDirectory { path }
        → writeConfig → guarded agent eviction (agentClosed per agent)
        → untrackProjectDir → watchedDirectoriesUpdated

Boot:   webviewReady → readConfig → for each watchedDirectory not already
        tracked: ensureProjectScan + adoptExistingFolderSessions
```

## Error handling

- **Folder picker cancelled** → no-op.
- **Duplicate add** → not appended, no re-scan; the unchanged list is still
  posted back so the UI stays consistent.
- **Watched dir with no `~/.claude/projects/<hash>` history** →
  `adoptExistingFolderSessions` already returns gracefully when the directory
  does not exist.
- **Removing a dir whose project dir is shared** with the live workspace or
  another still-watched directory → the keep-set guard preserves those agents
  and keeps the directory tracked.
- **A watched-dir path that no longer exists on disk** → `getProjectDirPath`
  still derives a path; scanning/adoption no-op on a missing directory.
- **Corrupt or missing `config.json`** → `readConfig` already returns defaults.

## Testing

- **Vitest** — extend `configPersistence` coverage (new test file;
  `configPersistence.ts` is `vscode`-free): `readConfig`/`writeConfig`
  round-trip `watchedDirectories`; non-string entries are filtered; a missing
  field defaults to `[]`; unknown keys are dropped.
- **`untrackProjectDir`** — `fileWatcher.ts` has no unit-test harness; covered
  by integration / manual testing.
- **Manual / integration** — add a directory and confirm its conversations
  appear; remove it and confirm they disappear; confirm removing a watched
  directory that overlaps the live workspace does NOT evict the workspace's own
  agents; confirm the list persists across a panel reload; confirm a
  watched-directory employee can be fired and lands in the graveyard.

## Risks

- `getProjectDirPath`'s path→hash is a plain character substitution
  (`[^a-zA-Z0-9-]` → `-`) with a case-insensitive fuzzy fallback. A directory
  whose Claude project folder was created under an unusual name could miss; the
  fuzzy fallback covers the common cases.
- Many watched repositories, each with many conversations, produce many
  characters. Mitigated: the list is user-curated, and any employee can be
  fired (Severance).
