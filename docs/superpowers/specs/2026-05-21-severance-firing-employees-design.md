# Severance — Conversation Lifecycle ("Firing & Rehiring")

**Date:** 2026-05-21
**Status:** Approved design — ready for implementation planning

## Overview

Pixel Agents currently shows a character only for Claude sessions launched via
"+ Agent" or adopted from a VS Code terminal in the current window. Conversations
that already exist in the workspace's `~/.claude/projects/<hash>/` folder are
**seeded as hidden** at startup and never appear.

This feature makes every conversation in the folder a visible "employee" and adds
a lifecycle for removing them, themed as **firing**:

- Every JSONL conversation in the workspace folder shows as a character.
- You can **fire** an employee. Firing compacts their conversation to a small
  summary stub and moves it into a severance store; the full history is destroyed
  immediately.
- Fired employees linger in a **graveyard** strip in the office for **7 days**.
- Within 7 days you can **rehire** them — they return in compacted (summary-only)
  form.
- After 7 days the stub is **permanently deleted**. Irreversible.

## Goals

- Surface all conversations in the current workspace folder as office characters.
- Provide a themed, reversible-for-7-days deletion mechanic ("firing").
- Never lose conversation data through a bug: firing is transactional.
- Keep the office uncluttered — fired employees move out of the desk area.

## Non-goals / Out of scope

- Resuming an idle past conversation by clicking its character (`claude --resume`).
  Separate future enhancement.
- Showing **all** idle global conversations when "Watch All Sessions" is on. Global
  office display keeps its existing active-session filter (size + recency); only
  the graveyard mirrors the broader scope (see Component 5).
- Undoing a fire other than via the 7-day rehire window.
- Editing/curating graveyard layout.

## User-facing behavior

1. Open the Pixel Agents panel on a workspace folder → a character appears for
   every conversation in that folder's `~/.claude/projects/<hash>/` directory,
   in addition to any live "+ Agent" / terminal-adopted agents.
2. Select a character → a themed **Fire** button appears in the activity overlay.
3. Click Fire → a pixel-styled confirm modal ("Fire <name>? 7-day severance,
   then permanent."). Confirm → the character despawns (matrix effect) and
   reappears as a faded ghost in the graveyard strip.
4. The graveyard strip runs along the bottom edge of the canvas, labelled
   `SEVERANCE`, showing each fired employee as a grayed ghost with a `Nd left`
   countdown. The strip is hidden entirely when nothing is fired.
5. Click a graveyard ghost within 7 days → the employee returns to a desk
   (matrix spawn), now backed by the compacted stub.
6. When a ghost's countdown reaches 0, it is purged: the stub file is deleted
   permanently and the ghost disappears.

## Architecture

Seven components. New backend modules are kept free of `vscode` imports so they
are unit-testable via the existing Vitest config (the same approach as
`src/timerManager.ts`).

### Component 1 — Show all folder conversations as employees

`src/fileWatcher.ts`. Today `ensureProjectScan` seeds every existing `.jsonl` in
the project dir into `knownJsonlFiles` + `seededMtimes` (hidden).

Change: add an exported `adoptExistingFolderSessions(projectDir, ...deps)` pass
that, for each `.jsonl` in the project dir:

- Skips files already tracked by a live agent (`agent.jsonlFile` match).
- Skips files whose session id is in the severance index (currently fired).
- Otherwise adopts the file as an idle external agent via the existing
  `adoptExternalSession` machinery (`isExternal: true`).
- Leaves adopted files in `knownJsonlFiles` so other scanners do not double-adopt.

This pass runs once on webview-ready, **after** `restoreAgents()`, and dedups
against restored agents by `jsonlFile`. Scope: the current workspace folder.
Global folders keep their existing "Watch All Sessions" active-filter behavior.

### Component 2 — Severance store & `severanceManager.ts`

New `vscode`-free module `src/severanceManager.ts`, backed by
`~/.pixel-agents/severance/`:

- `stubs/<session-id>.jsonl` — compacted stub files.
- `index.json` — `SeveranceEntry[]` (see Data model). Atomic `tmp` + rename
  writes, same pattern as `layoutPersistence.ts` / `configPersistence.ts`.

Functions:

- `readSeveranceIndex(): SeveranceEntry[]`
- `writeSeveranceIndex(entries): void`
- `fireSession(args): SeveranceEntry | null` — see Component 3.
- `rehireSession(sessionId): { restoredPath, projectDir } | null` — see Component 6.
- `purgeExpired(now): SeveranceEntry[]` — see Component 7.
- `watchSeveranceIndex(callback)` — `fs.watch` + polling for cross-window sync,
  with a `markOwnWrite` guard to ignore self-writes.

### Component 3 — Firing (transactional)

`PixelAgentsViewProvider.ts` handles the `fireSession { id }` message:

1. Resolve the agent by `id` → `jsonlFile`, `projectDir`, `sessionId`, name,
   `palette`, `hueShift`.
2. Call `severanceManager.fireSession(...)`, which:
   a. Reads the full JSONL.
   b. Runs `compactTranscript()` (Component 4) → candidate stub lines.
   c. **Validity check**: stub is non-empty, every line parses as JSON, and it
      contains the first user prompt record.
   d. On pass: write the stub to `stubs/<session-id>.jsonl`, **then** delete the
      original JSONL from `~/.claude/projects/`, **then** append the index entry.
      Return the entry.
   e. On fail (or any I/O error before deletion): leave the original untouched,
      return `null`.
3. If an entry is returned: remove the agent, post `agentClosed` + `severanceUpdated`.
4. If `null`: post `fireFailed { id, reason }`; the employee stays at their desk.

Because the original is deleted **only after** a valid stub exists, a buggy
compactor can block a firing but can never destroy data.

The Fire button lives in `ToolOverlay` (webview). The confirm modal reuses the
`InfoModal` pixel-styled component.

### Component 4 — `compactTranscript`

New `vscode`-free module `src/transcriptCompactor.ts`:

`compactTranscript(rawLines: string[]): string[] | null`

Algorithm:

1. Parse each line as JSON; collect records, ignoring unparseable lines.
2. Find the **first `user` record carrying a text prompt** → `firstUser`
   (real record, kept verbatim — keeps its `uuid`, `sessionId`, `cwd`,
   `gitBranch`, `version`, `timestamp`, `parentUuid: null`).
3. Find the **last `assistant` record with text content** → `lastAssistant`
   (real record).
4. Build a one-line work summary from intervening `tool_use` records: files
   read/edited/written and the tool-call count.
5. Output two records:
   - `firstUser`, unchanged.
   - `lastAssistant`, with `parentUuid` re-chained to `firstUser.uuid` and the
     work summary appended to its text content as a `📋 [Compacted] …` line.
6. If there is no `firstUser`, or no `lastAssistant`, return `null`.

Keeping two **real** Claude records (minimal tampering) maximises the chance the
stub is accepted by `claude --resume`. See Risks for the honest limits.

### Component 5 — Graveyard rendering

Webview. The graveyard is a **screen-space** strip along the bottom edge of the
canvas, rendered as a final overlay pass in `renderer.ts`. Screen-space (not
office tiles) so it survives layout edits and the dynamic/editable grid.

- `OfficeState` gains a `severanceEntries: SeveranceEntry[]` field, set from
  `severanceLoaded` / `severanceUpdated` messages.
- Each entry renders as a small desaturated/translucent character sprite (using
  the entry's stored `palette` + `hueShift`) plus a `Nd left` countdown.
- The strip shows a `SEVERANCE` label; it is hidden entirely when empty.
- `OfficeCanvas.tsx` hit-tests the strip region; clicking a ghost calls
  `onRehire(sessionId)` → posts `rehireSession`.
- Layout/size/colour constants go in `webview-ui/src/constants.ts`.

**Graveyard scope** mirrors the office session scope: current workspace folder
normally; all `~/.claude/projects/` folders when "Watch All Sessions" is on.

### Component 6 — Rehiring

Webview posts `rehireSession { sessionId }`. The extension:

1. Calls `severanceManager.rehireSession(sessionId)`, which moves
   `stubs/<session-id>.jsonl` back to
   `~/.claude/projects/<projectHash>/<sessionId>.jsonl` (recreating the project
   dir if missing) and removes the index entry.
2. Immediately adopts the restored file via `adoptExternalSession` so the
   character appears without waiting for the next scan (matrix spawn effect).
3. Posts `severanceUpdated`.

If the stub is already gone (purged by another window) `rehireSession` returns
`null`; the extension posts a refreshed `severanceUpdated` and notifies the user.

### Component 7 — The 7-day reaper

`severanceManager.purgeExpired(now)` deletes the stub file and index entry of
every entry whose `firedAt` is older than `SEVERANCE_RETENTION_MS`. It runs:

- Once on extension activation.
- On a `setInterval(SEVERANCE_PURGE_INTERVAL_MS)` timer.

After a purge that removed anything, the extension posts `severanceUpdated`.
Purge is idempotent, so it is multi-window safe (a missing entry is skipped).

## Data model

New `SeveranceEntry` interface (`src/types.ts`, mirrored in webview types):

```ts
interface SeveranceEntry {
  sessionId: string;     // Claude session id == JSONL basename
  projectHash: string;   // ~/.claude/projects/<hash> directory name
  projectDir: string;    // absolute path to that directory
  folderName: string;    // human-readable workspace folder name
  displayName: string;   // character name (from first user prompt, truncated)
  palette: number;       // 0-5, for ghost sprite
  hueShift: number;      // degrees, for ghost sprite
  firedAt: number;       // ms epoch
}
```

## Message protocol additions

- Extension → webview:
  - `severanceLoaded { entries: SeveranceEntry[] }` — on webview-ready.
  - `severanceUpdated { entries: SeveranceEntry[] }` — after fire / rehire / purge.
  - `fireFailed { id: number, reason: string }` — compaction/validity failure.
- Webview → extension:
  - `fireSession { id: number }`
  - `rehireSession { sessionId: string }`

## Data flow

```
Fire:   webview Fire btn → confirm modal → fireSession{id}
        → severanceManager.fireSession → compactTranscript → validity check
        → write stub, delete original, index entry
        → agentClosed + severanceUpdated  (or fireFailed)

Rehire: webview ghost click → rehireSession{sessionId}
        → severanceManager.rehireSession → move stub back to ~/.claude/projects
        → adoptExternalSession → agentCreated + severanceUpdated

Purge:  activation / interval → purgeExpired(now)
        → delete expired stub files + index entries → severanceUpdated
```

## Error handling

- **Fire** — compaction returns `null`, or any I/O error before the original is
  deleted: original untouched, `fireFailed` posted, employee stays.
- **Rehire** — stub missing (already purged elsewhere): return `null`, post a
  refreshed `severanceUpdated`, notify the user. Target project dir missing:
  recreate it.
- **Purge** — best-effort per entry; log and continue on per-file errors.
- **Index corruption** — unparseable `index.json` is renamed to
  `index.json.corrupt-<timestamp>` and a fresh empty index is started.
- **Concurrency / multi-window** — `index.json` is watched; every mutating
  operation re-reads the index immediately before writing; last-write-wins.

## Constants

`src/constants.ts`:

- `SEVERANCE_DIR_NAME = 'severance'`
- `SEVERANCE_INDEX_FILENAME = 'index.json'`
- `SEVERANCE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000`
- `SEVERANCE_PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000`

`webview-ui/src/constants.ts`: graveyard band height, ghost sprite size and
spacing, strip background/border/label colours, label text.

## Testing

Vitest unit tests — add `src/severanceManager.ts` and `src/transcriptCompactor.ts`
to `server/tsconfig.test.json`'s `include` (as `src/timerManager.ts` already is):

- **`transcriptCompactor`**: a representative transcript compacts to first-user +
  last-assistant with `parentUuid` re-chained and all output lines valid JSON;
  degenerate inputs (no user record, no assistant record, empty, unparseable
  lines) return `null`.
- **`severanceManager`**: `fireSession` compacts + writes stub + deletes original
  + indexes; `fireSession` aborts and keeps the original when compaction returns
  `null`; `rehireSession` restores the file and removes the index entry;
  `rehireSession` returns `null` for a missing stub; `purgeExpired` removes only
  entries past retention; corrupt `index.json` is quarantined and recovered.

Manual / e2e: graveyard strip rendering, Fire button + confirm modal,
click-to-rehire, the despawn/spawn matrix animations.

## Risks

- **Stub resumability (highest risk).** A compacted stub is a hand-assembled
  JSONL. The validity check is *structural* (parses, has the first prompt) — it
  does not guarantee `claude --resume` reconstructs context perfectly. The
  mitigation is to keep two **real** Claude records with minimal tampering
  (Component 4). The accepted product behaviour is "summary-only memory": even
  if a resume is imperfect, the stub always preserves a human-readable summary.
- **Office crowding** under "Watch All Sessions" — mitigated by keeping the
  existing global active-filter for the office display (Non-goals).
- **Irreversible deletion** is intentional. The 7-day window is the only undo.
