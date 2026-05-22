# Watched Directories Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user curate a list of extra directories so every Claude conversation in each appears in the office as an employee, mirroring how the current workspace folder behaves.

**Architecture:** A `watchedDirectories: string[]` list in `~/.pixel-agents/config.json` (mirrors `externalAssetDirectories`). On boot and on live add, each watched directory is registered with `ensureProjectScan` + `adoptExistingFolderSessions` — the exact treatment the current folder gets. On remove, its agents are evicted (guarded against the live workspace) and the directory is un-tracked via a new `untrackProjectDir` helper.

**Tech Stack:** TypeScript (extension: Node + VS Code API; webview: React), Vitest (backend tests).

**Spec:** `docs/superpowers/specs/2026-05-22-watched-directories-design.md`

**Pre-commit note:** The repo's husky pre-commit hook requires `gitleaks` (already installed). Do NOT use `--no-verify`.

---

## File Structure

**New files:**

- `server/__tests__/configPersistence.test.ts` — Vitest tests for the config round-trip.

**Modified files:**

- `src/configPersistence.ts` — add `watchedDirectories` to the config shape.
- `server/tsconfig.test.json` — include `configPersistence.ts` in the test build.
- `src/fileWatcher.ts` — add the exported `untrackProjectDir` helper.
- `src/PixelAgentsViewProvider.ts` — `settingsLoaded` field, boot registration loop, `addWatchedDirectory` + `removeWatchedDirectory` handlers.
- `webview-ui/src/hooks/useExtensionMessages.ts` — `watchedDirectories` state + message handling.
- `webview-ui/src/components/SettingsModal.tsx` — the "Watched Directories" UI section.
- `webview-ui/src/App.tsx` — pass `watchedDirectories` to `SettingsModal`.

---

## Task 1: Add `watchedDirectories` to the config (TDD)

**Files:**

- Modify: `src/configPersistence.ts`
- Create: `server/__tests__/configPersistence.test.ts`
- Modify: `server/tsconfig.test.json`

- [ ] **Step 1: Add the module to the test tsconfig**

In `server/tsconfig.test.json`, append `"../src/configPersistence.ts"` to the `include` array (it currently ends with `"../src/severanceManager.ts"`):

```json
  "include": ["__tests__/**/*.ts", "src/**/*.ts", "../src/types.ts", "../src/timerManager.ts", "../src/transcriptCompactor.ts", "../src/severanceManager.ts", "../src/configPersistence.ts"]
```

- [ ] **Step 2: Write the failing test**

Create `server/__tests__/configPersistence.test.ts`:

```ts
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readConfig, writeConfig } from '../../src/configPersistence.js';

// configPersistence resolves its file via os.homedir(), which honours $HOME on
// POSIX — so each test points $HOME at a throwaway temp dir.
describe('configPersistence — watchedDirectories', () => {
  let tmpHome: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-cfg-'));
    originalHome = process.env.HOME;
    process.env.HOME = tmpHome;
  });

  afterEach(() => {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('defaults watchedDirectories to [] when no config file exists', () => {
    expect(readConfig().watchedDirectories).toEqual([]);
  });

  it('round-trips watchedDirectories through write then read', () => {
    writeConfig({ externalAssetDirectories: [], watchedDirectories: ['/a/b', '/c/d'] });
    expect(readConfig().watchedDirectories).toEqual(['/a/b', '/c/d']);
  });

  it('filters non-string entries out of watchedDirectories', () => {
    const cfgPath = path.join(tmpHome, '.pixel-agents', 'config.json');
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify({ watchedDirectories: ['/ok', 42, null, '/fine'] }));
    expect(readConfig().watchedDirectories).toEqual(['/ok', '/fine']);
  });

  it('preserves externalAssetDirectories alongside watchedDirectories', () => {
    writeConfig({ externalAssetDirectories: ['/assets'], watchedDirectories: ['/w'] });
    const cfg = readConfig();
    expect(cfg.externalAssetDirectories).toEqual(['/assets']);
    expect(cfg.watchedDirectories).toEqual(['/w']);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm run test:server -- configPersistence`
Expected: FAIL — `watchedDirectories` does not exist on the config type / is `undefined`.

- [ ] **Step 4: Implement — add `watchedDirectories` to the config**

In `src/configPersistence.ts`, make three edits.

Change the `PixelAgentsConfig` interface:

```ts
interface PixelAgentsConfig {
  externalAssetDirectories: string[];
  watchedDirectories: string[];
}
```

Change `DEFAULT_CONFIG`:

```ts
const DEFAULT_CONFIG: PixelAgentsConfig = {
  externalAssetDirectories: [],
  watchedDirectories: [],
};
```

Change the `return` object inside `readConfig()` so it also validates `watchedDirectories`:

```ts
return {
  externalAssetDirectories: Array.isArray(parsed.externalAssetDirectories)
    ? parsed.externalAssetDirectories.filter((d): d is string => typeof d === 'string')
    : [],
  watchedDirectories: Array.isArray(parsed.watchedDirectories)
    ? parsed.watchedDirectories.filter((d): d is string => typeof d === 'string')
    : [],
};
```

`writeConfig` needs no change — it serializes the whole object.

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm run test:server -- configPersistence`
Expected: PASS — all 4 tests green.

- [ ] **Step 6: Verify type-check passes**

Run: `npm run check-types`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/configPersistence.ts server/__tests__/configPersistence.test.ts server/tsconfig.test.json
git commit -m "feat: add watchedDirectories to user config"
```

---

## Task 2: Add `untrackProjectDir` to `fileWatcher.ts`

**Files:**

- Modify: `src/fileWatcher.ts`

This is NOT TDD — `fileWatcher.ts` has no unit-test harness; verification is type-check + lint. The new function is exported, so an unused export does not trip `noUnusedLocals` (it is called by Task 5).

- [ ] **Step 1: Add the function**

Append this exported function to the end of `src/fileWatcher.ts`:

```ts
/**
 * Stop scanning a project directory: remove it from the tracked set and drop
 * its seeded-mtime and known-file entries so a later re-add starts clean.
 * Idempotent — a no-op if the directory was not tracked.
 */
export function untrackProjectDir(projectDir: string, knownJsonlFiles: Set<string>): void {
  trackedProjectDirs.delete(projectDir);
  const prefix = projectDir.endsWith(path.sep) ? projectDir : projectDir + path.sep;
  for (const file of [...seededMtimes.keys()]) {
    if (file.startsWith(prefix)) seededMtimes.delete(file);
  }
  for (const file of [...knownJsonlFiles]) {
    if (file.startsWith(prefix)) knownJsonlFiles.delete(file);
  }
}
```

NOTE: `trackedProjectDirs` (module-private `Set<string>`), `seededMtimes` (module-level `Map`), and `path` are all already declared/imported in `fileWatcher.ts` — reuse them, add no imports.

- [ ] **Step 2: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/fileWatcher.ts
git commit -m "feat: add untrackProjectDir to stop scanning a directory"
```

---

## Task 3: Provider — settings field + boot registration

**Files:**

- Modify: `src/PixelAgentsViewProvider.ts`

Integration task, NOT TDD — verify with type-check + lint.

- [ ] **Step 1: Add `watchedDirectories` to the `settingsLoaded` message**

In `src/PixelAgentsViewProvider.ts`, find the `settingsLoaded` `postMessage` call in the `webviewReady` handler. It currently ends with `externalAssetDirectories: config.externalAssetDirectories,`. Add a line after it:

```ts
          watchedDirectories: config.watchedDirectories,
```

(`config` is the local `const config = readConfig();` already present just above that `postMessage`.)

- [ ] **Step 2: Add the boot registration loop**

In the `webviewReady` handler, find the primary folder's `adoptExistingFolderSessions(projectDir, firedSessionIds, ...)` call. Immediately AFTER that call (and before the `if (!this.externalScanTimer)` block), insert:

```ts
// Register user-chosen watched directories — each shows all of its
// conversations as employees, exactly like the current folder.
const watchedAlreadyScanned = new Set<string>([projectDir]);
for (const folder of vscode.workspace.workspaceFolders ?? []) {
  const fpd = getProjectDirPath(folder.uri.fsPath);
  if (fpd) watchedAlreadyScanned.add(fpd);
}
for (const watchedDir of config.watchedDirectories) {
  const watchedPd = getProjectDirPath(watchedDir);
  if (!watchedPd || watchedAlreadyScanned.has(watchedPd)) continue;
  watchedAlreadyScanned.add(watchedPd);
  ensureProjectScan(
    watchedPd,
    this.knownJsonlFiles,
    this.projectScanTimer,
    this.activeAgentId,
    this.nextAgentId,
    this.agents,
    this.fileWatchers,
    this.pollingTimers,
    this.waitingTimers,
    this.permissionTimers,
    this.webview,
    this.persistAgents,
    undefined,
    this.hooksEnabled,
  );
  adoptExistingFolderSessions(
    watchedPd,
    firedSessionIds,
    this.knownJsonlFiles,
    this.nextAgentId,
    this.agents,
    this.fileWatchers,
    this.pollingTimers,
    this.waitingTimers,
    this.permissionTimers,
    this.webview,
    this.persistAgents,
  );
}
```

IMPORTANT — verify before relying on this:

- `config` (a `readConfig()` result) and `firedSessionIds` (a `Set<string>`) must both be in scope at the insertion point. `config` is declared for `settingsLoaded`; `firedSessionIds` is declared just before the primary `adoptExistingFolderSessions`. Confirm by reading the handler. If `config` is declared AFTER this insertion point, call `readConfig()` again here instead.
- `getProjectDirPath`, `ensureProjectScan`, `adoptExistingFolderSessions` are already imported (used elsewhere in this file). Confirm the `ensureProjectScan` and `adoptExistingFolderSessions` argument lists above match their actual signatures by comparing to the existing calls in the same handler — copy the exact argument lists from those existing calls if they differ.

- [ ] **Step 3: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/PixelAgentsViewProvider.ts
git commit -m "feat: register watched directories on panel boot"
```

---

## Task 4: Provider — `addWatchedDirectory` handler

**Files:**

- Modify: `src/PixelAgentsViewProvider.ts`

- [ ] **Step 1: Add the `addWatchedDirectory` branch**

Add a new `else if` branch to the `onDidReceiveMessage` if/else-if chain — place it right after the existing `addExternalAssetDirectory` branch:

```ts
      } else if (message.type === 'addWatchedDirectory') {
        const uris = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          openLabel: 'Select Directory to Watch',
        });
        if (uris && uris.length > 0) {
          const newPath = uris[0].fsPath;
          const cfg = readConfig();
          if (!cfg.watchedDirectories.includes(newPath)) {
            cfg.watchedDirectories.push(newPath);
            writeConfig(cfg);
            const watchedPd = getProjectDirPath(newPath);
            const firedSessionIds = new Set(
              readSeveranceIndex(getSeveranceDir()).map((e) => e.sessionId),
            );
            ensureProjectScan(
              watchedPd,
              this.knownJsonlFiles,
              this.projectScanTimer,
              this.activeAgentId,
              this.nextAgentId,
              this.agents,
              this.fileWatchers,
              this.pollingTimers,
              this.waitingTimers,
              this.permissionTimers,
              this.webview,
              this.persistAgents,
              undefined,
              this.hooksEnabled,
            );
            adoptExistingFolderSessions(
              watchedPd,
              firedSessionIds,
              this.knownJsonlFiles,
              this.nextAgentId,
              this.agents,
              this.fileWatchers,
              this.pollingTimers,
              this.waitingTimers,
              this.permissionTimers,
              this.webview,
              this.persistAgents,
            );
          }
          this.webview?.postMessage({
            type: 'watchedDirectoriesUpdated',
            dirs: cfg.watchedDirectories,
          });
        }
      }
```

NOTE: `readConfig`, `writeConfig`, `getProjectDirPath`, `ensureProjectScan`, `adoptExistingFolderSessions`, `readSeveranceIndex`, `getSeveranceDir` are all already imported in this file. The handler is already `async`.

- [ ] **Step 2: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/PixelAgentsViewProvider.ts
git commit -m "feat: handle addWatchedDirectory in the provider"
```

---

## Task 5: Provider — `removeWatchedDirectory` handler

**Files:**

- Modify: `src/PixelAgentsViewProvider.ts`

- [ ] **Step 1: Import `untrackProjectDir`**

Add `untrackProjectDir` to the existing `import { ... } from './fileWatcher.js';` block. Run `npm run lint` afterward and reorder imports if `simple-import-sort` requires.

- [ ] **Step 2: Add the `removeWatchedDirectory` branch**

Add a new `else if` branch right after the `addWatchedDirectory` branch from Task 4:

```ts
      } else if (message.type === 'removeWatchedDirectory') {
        const removedPath = message.path as string;
        const cfg = readConfig();
        cfg.watchedDirectories = cfg.watchedDirectories.filter((d) => d !== removedPath);
        writeConfig(cfg);
        const removedPd = getProjectDirPath(removedPath);
        // Keep-set: project dirs still needed (workspace folders + remaining
        // watched dirs). Never evict agents / un-track a dir still in the set.
        const keep = new Set<string>();
        for (const folder of vscode.workspace.workspaceFolders ?? []) {
          const d = getProjectDirPath(folder.uri.fsPath);
          if (d) keep.add(d);
        }
        for (const d of cfg.watchedDirectories) {
          const d2 = getProjectDirPath(d);
          if (d2) keep.add(d2);
        }
        if (!keep.has(removedPd)) {
          const toRemove: number[] = [];
          for (const [id, agent] of this.agents) {
            if (agent.projectDir === removedPd) toRemove.push(id);
          }
          for (const id of toRemove) {
            const agent = this.agents.get(id);
            if (agent) {
              dismissedJsonlFiles.set(agent.jsonlFile, Date.now());
              this.knownJsonlFiles.delete(agent.jsonlFile);
            }
            removeAgent(
              id,
              this.agents,
              this.fileWatchers,
              this.pollingTimers,
              this.waitingTimers,
              this.permissionTimers,
              this.jsonlPollTimers,
              this.persistAgents,
            );
            this.webview?.postMessage({ type: 'agentClosed', id });
          }
          untrackProjectDir(removedPd, this.knownJsonlFiles);
        }
        this.webview?.postMessage({
          type: 'watchedDirectoriesUpdated',
          dirs: cfg.watchedDirectories,
        });
      }
```

NOTE: `dismissedJsonlFiles` and `removeAgent` are already imported (used by the `setWatchAllSessions` handler — confirm). Confirm the `removeAgent` 8-argument list above matches an existing `removeAgent(...)` call in this file; if it differs, use the actual signature.

- [ ] **Step 3: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/PixelAgentsViewProvider.ts
git commit -m "feat: handle removeWatchedDirectory in the provider"
```

---

## Task 6: Webview — `watchedDirectories` state & message handling

**Files:**

- Modify: `webview-ui/src/hooks/useExtensionMessages.ts`

Mirrors the existing `externalAssetDirectories` handling exactly.

- [ ] **Step 1: Add state**

Add a `useState` next to the existing `externalAssetDirectories` state:

```ts
const [watchedDirectories, setWatchedDirectories] = useState<string[]>([]);
```

- [ ] **Step 2: Add the field to `ExtensionMessageState`**

In the `ExtensionMessageState` interface, add (next to `externalAssetDirectories: string[];`):

```ts
  watchedDirectories: string[];
```

- [ ] **Step 3: Handle `settingsLoaded.watchedDirectories`**

In the `settingsLoaded` branch of the message handler, find `if (Array.isArray(msg.externalAssetDirectories)) { ... }` and add directly after it:

```ts
if (Array.isArray(msg.watchedDirectories)) {
  setWatchedDirectories(msg.watchedDirectories as string[]);
}
```

- [ ] **Step 4: Handle the `watchedDirectoriesUpdated` message**

Find the `} else if (msg.type === 'externalAssetDirectoriesUpdated') { ... }` branch and add a new branch directly after it:

```ts
        } else if (msg.type === 'watchedDirectoriesUpdated') {
          if (Array.isArray(msg.dirs)) {
            setWatchedDirectories(msg.dirs as string[]);
          }
```

- [ ] **Step 5: Return the new field**

Add `watchedDirectories` to the object returned at the end of the hook (next to `externalAssetDirectories,`):

```ts
    watchedDirectories,
```

- [ ] **Step 6: Verify the webview builds**

Run: `cd webview-ui && npx tsc -b && cd ..`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add webview-ui/src/hooks/useExtensionMessages.ts
git commit -m "feat: handle watchedDirectories messages in the webview"
```

---

## Task 7: Webview — Settings UI section + App wiring

**Files:**

- Modify: `webview-ui/src/components/SettingsModal.tsx`
- Modify: `webview-ui/src/App.tsx`

- [ ] **Step 1: Add the prop to `SettingsModal`**

In `webview-ui/src/components/SettingsModal.tsx`, add to the `SettingsModalProps` interface (next to `externalAssetDirectories: string[];`):

```ts
  watchedDirectories: string[];
```

Add `watchedDirectories` to the destructured props of the component (next to `externalAssetDirectories`).

- [ ] **Step 2: Add the "Watched Directories" UI section**

In the JSX, find the existing Asset Directories section — the `MenuItem` with text "Add Asset Directory" followed by the `{externalAssetDirectories.map((dir) => ( ... ))}` block. Immediately AFTER that whole block, add the parallel section:

```tsx
<MenuItem
  onClick={() => {
    vscode.postMessage({ type: 'addWatchedDirectory' });
    onClose();
  }}
>
  Add Watched Directory
</MenuItem>;
{
  watchedDirectories.map((dir) => (
    <div key={dir} className="flex items-center justify-between py-4 px-10 gap-8">
      <span
        className="text-xs text-text-muted overflow-hidden text-ellipsis whitespace-nowrap"
        title={dir}
      >
        {dir.split(/[/\\]/).pop() ?? dir}
      </span>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => vscode.postMessage({ type: 'removeWatchedDirectory', path: dir })}
        className="shrink-0"
      >
        x
      </Button>
    </div>
  ));
}
```

NOTE: `MenuItem`, `Button`, `vscode`, and `onClose` are all already in scope in `SettingsModal.tsx` (used by the Asset Directories section). Reuse them.

- [ ] **Step 3: Pass `watchedDirectories` from `App.tsx`**

In `webview-ui/src/App.tsx`: add `watchedDirectories` to the destructuring of `useExtensionMessages(...)` (next to `externalAssetDirectories`), and add `watchedDirectories={watchedDirectories}` to the `<SettingsModal ... />` element's props (next to `externalAssetDirectories={externalAssetDirectories}`).

- [ ] **Step 4: Verify the full build passes**

Run: `npm run build`
Expected: PASS — type-check, lint, esbuild, and Vite build all succeed.

- [ ] **Step 5: Commit**

```bash
git add webview-ui/src/components/SettingsModal.tsx webview-ui/src/App.tsx
git commit -m "feat: add Watched Directories section to the Settings modal"
```

---

## Task 8: Full verification and end-to-end manual test

**Files:** none (verification only)

- [ ] **Step 1: Run the full test suite**

Run: `npm test`
Expected: PASS — all webview and server tests green, including the new `configPersistence` suite (4 tests).

- [ ] **Step 2: Run the full build**

Run: `npm run build`
Expected: PASS.

- [ ] **Step 3: Manual end-to-end test in the Extension Development Host**

Press F5. In the Extension Development Host, open the Pixel Agents panel, then:

1. Open Settings → click **Add Watched Directory** → pick another repo folder that has Claude conversations in `~/.claude/projects/`. Confirm characters appear for that repo's conversations.
2. Confirm `~/.pixel-agents/config.json` now lists the directory under `watchedDirectories`.
3. Open Settings → click the `x` next to the watched directory. Confirm those characters disappear and the current folder's own characters remain.
4. Reload the panel (`Ctrl+R`) — re-add a directory, reload, and confirm the watched directory persists and its characters reappear.
5. Fire a watched-directory employee and confirm it lands in the graveyard strip.

- [ ] **Step 4: Finish**

If all checks pass, the feature is complete. Use `superpowers:finishing-a-development-branch` to integrate the work.

---

## Self-Review Notes

- **Spec coverage:** Component 1 (config) → Task 1. Component 2 (protocol) → Tasks 3, 4, 5, 6. Component 3 (Settings UI) → Tasks 6, 7. Component 4 (boot registration) → Task 3. Component 5 (add handler) → Task 4. Component 6 (remove handler) → Task 5. Component 7 (`untrackProjectDir`) → Task 2. Component 8 (firing/graveyard) → no code, inherited from Severance.
- **Type consistency:** message types (`addWatchedDirectory`, `removeWatchedDirectory`, `watchedDirectoriesUpdated`, `settingsLoaded.watchedDirectories`) and the `watchedDirectories: string[]` shape are used identically across the provider, the hook, the Settings modal, and `App.tsx`. `untrackProjectDir(projectDir, knownJsonlFiles)` is defined in Task 2 and called with the same signature in Task 5.
- **Commit-green:** each task builds independently — `untrackProjectDir` (Task 2) is exported so it does not trip `noUnusedLocals` before Task 5 calls it; `watchedDirectories` is returned from the hook (Task 6) before `App.tsx` consumes it (Task 7).
