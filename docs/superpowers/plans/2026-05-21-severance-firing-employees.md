# Severance (Firing & Rehiring Conversations) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every Claude conversation in the workspace folder a visible office "employee" that can be fired (compacted to a 7-day severance stub), rehired from a graveyard strip, or permanently purged after 7 days.

**Architecture:** Two new `vscode`-free backend modules (`transcriptCompactor.ts`, `severanceManager.ts`) handle compaction and the `~/.pixel-agents/severance/` store. `fileWatcher.ts` gains a pass that adopts existing folder conversations as idle external agents. `PixelAgentsViewProvider.ts` adds `fireSession`/`rehireSession` message handlers, a purge timer, and an index watcher. The webview renders a screen-space graveyard strip and a Fire button.

**Tech Stack:** TypeScript (extension: Node + VS Code API; webview: React + canvas), Vitest (backend tests), esbuild + Vite (build).

**Spec:** `docs/superpowers/specs/2026-05-21-severance-firing-employees-design.md`

**Pre-commit note:** This repo has a husky pre-commit hook that requires `gitleaks`. Install it (`sudo pacman -S gitleaks`) before starting. If unavailable, every `git commit` step must add `--no-verify`.

---

## File Structure

**New files:**

- `src/transcriptCompactor.ts` — pure: `compactTranscript()`, `extractDisplayName()`. No `vscode` import.
- `src/severanceManager.ts` — severance store I/O + fire/rehire/purge. No `vscode` import.
- `server/__tests__/transcriptCompactor.test.ts` — Vitest unit tests.
- `server/__tests__/severanceManager.test.ts` — Vitest unit tests.

**Modified files:**

- `src/constants.ts` — severance dir/file name constants.
- `server/src/constants.ts` — retention/purge timing constants.
- `src/types.ts` — `SeveranceEntry` interface.
- `server/tsconfig.test.json` — include the two new `src/` modules.
- `src/fileWatcher.ts` — export `adoptExternalSession`; add `adoptExistingFolderSessions()`.
- `src/PixelAgentsViewProvider.ts` — severance state, message handlers, purge timer, watcher.
- `webview-ui/src/office/types.ts` — `SeveranceEntry` mirror type.
- `webview-ui/src/constants.ts` — graveyard layout/colour constants.
- `webview-ui/src/hooks/useExtensionMessages.ts` — `severanceLoaded`/`severanceUpdated` handling.
- `webview-ui/src/office/engine/officeState.ts` — `severanceEntries` field.
- `webview-ui/src/office/engine/renderer.ts` — graveyard strip render pass.
- `webview-ui/src/office/components/OfficeCanvas.tsx` — graveyard hit-testing.
- `webview-ui/src/office/components/ToolOverlay.tsx` — Fire button.
- `webview-ui/src/App.tsx` — fire/rehire callbacks + wiring.

---

## Task 1: Constants and the `SeveranceEntry` type

**Files:**

- Modify: `src/constants.ts`
- Modify: `server/src/constants.ts`
- Modify: `src/types.ts`
- Modify: `webview-ui/src/office/types.ts`

- [ ] **Step 1: Add severance path constants to `src/constants.ts`**

Append to the end of `src/constants.ts`:

```ts
// ── Severance Store ─────────────────────────────────────────
export const SEVERANCE_DIR_NAME = 'severance';
export const SEVERANCE_STUBS_DIR_NAME = 'stubs';
export const SEVERANCE_INDEX_FILENAME = 'index.json';
```

- [ ] **Step 2: Add retention/purge timing constants to `server/src/constants.ts`**

Append to the end of `server/src/constants.ts`:

```ts
// ── Severance Retention ─────────────────────────────────────
/** Fired conversations are kept this long before permanent deletion. */
export const SEVERANCE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** How often the reaper sweeps the severance store for expired stubs. */
export const SEVERANCE_PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Polling backup interval for the severance index watcher. */
export const SEVERANCE_INDEX_POLL_INTERVAL_MS = 2000;
```

- [ ] **Step 3: Add `SeveranceEntry` to `src/types.ts`**

Append to the end of `src/types.ts`:

```ts
/** One fired conversation held in the severance store. */
export interface SeveranceEntry {
  /** Claude session id == stub file basename. */
  sessionId: string;
  /** `~/.claude/projects/<hash>` directory name. */
  projectHash: string;
  /** Absolute path to the original project directory. */
  projectDir: string;
  /** Human-readable workspace folder name. */
  folderName: string;
  /** Display name (derived from the conversation's first user prompt). */
  displayName: string;
  /** Character palette index 0-5 (supplied by the webview at fire time). */
  palette: number;
  /** Character hue shift in degrees (supplied by the webview at fire time). */
  hueShift: number;
  /** Epoch ms when the conversation was fired. */
  firedAt: number;
}
```

- [ ] **Step 4: Add the mirrored `SeveranceEntry` type to the webview**

Append to the end of `webview-ui/src/office/types.ts`:

```ts
/** One fired conversation shown in the graveyard strip (mirror of the extension type). */
export interface SeveranceEntry {
  sessionId: string;
  projectHash: string;
  projectDir: string;
  folderName: string;
  displayName: string;
  palette: number;
  hueShift: number;
  firedAt: number;
}
```

- [ ] **Step 5: Verify it type-checks**

Run: `npm run check-types`
Expected: PASS (no output errors).

- [ ] **Step 6: Commit**

```bash
git add src/constants.ts server/src/constants.ts src/types.ts webview-ui/src/office/types.ts
git commit -m "feat: add severance constants and SeveranceEntry type"
```

---

## Task 2: `transcriptCompactor.ts` — compaction logic (TDD)

**Files:**

- Create: `src/transcriptCompactor.ts`
- Create: `server/__tests__/transcriptCompactor.test.ts`
- Modify: `server/tsconfig.test.json`

- [ ] **Step 1: Add the new module to the test tsconfig**

In `server/tsconfig.test.json`, change the `include` array to add `"../src/transcriptCompactor.ts"`:

```json
  "include": ["__tests__/**/*.ts", "src/**/*.ts", "../src/types.ts", "../src/timerManager.ts", "../src/transcriptCompactor.ts"]
```

- [ ] **Step 2: Write the failing test**

Create `server/__tests__/transcriptCompactor.test.ts`:

```ts
import { describe, expect, it } from 'vitest';

import { compactTranscript, extractDisplayName } from '../../src/transcriptCompactor.js';

/** Build one JSONL line from a record object. */
function line(rec: Record<string, unknown>): string {
  return JSON.stringify(rec);
}

const firstUser = {
  type: 'user',
  uuid: 'u1',
  parentUuid: 'pre-existing',
  sessionId: 's1',
  cwd: '/home/x',
  version: '2.1.143',
  gitBranch: 'main',
  timestamp: '2026-05-01T00:00:00.000Z',
  message: { role: 'user', content: 'Build the login page' },
};

const assistantToolUse = {
  type: 'assistant',
  uuid: 'a1',
  parentUuid: 'u1',
  sessionId: 's1',
  message: {
    role: 'assistant',
    content: [
      { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/home/x/login.tsx' } },
    ],
  },
};

const toolResult = {
  type: 'user',
  uuid: 'u2',
  parentUuid: 'a1',
  sessionId: 's1',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
};

const lastAssistant = {
  type: 'assistant',
  uuid: 'a2',
  parentUuid: 'u2',
  sessionId: 's1',
  message: { role: 'assistant', content: [{ type: 'text', text: 'Login page is done.' }] },
};

describe('compactTranscript', () => {
  it('keeps first user prompt and last assistant text, re-chained', () => {
    const out = compactTranscript([
      line(firstUser),
      line(assistantToolUse),
      line(toolResult),
      line(lastAssistant),
    ]);
    expect(out).not.toBeNull();
    expect(out).toHaveLength(2);
    const u = JSON.parse(out![0]);
    const a = JSON.parse(out![1]);
    expect(u.type).toBe('user');
    expect(u.uuid).toBe('u1');
    expect(u.parentUuid).toBeNull(); // re-rooted
    expect(a.type).toBe('assistant');
    expect(a.parentUuid).toBe('u1'); // re-chained to first user
  });

  it('appends a compaction summary mentioning touched files', () => {
    const out = compactTranscript([
      line(firstUser),
      line(assistantToolUse),
      line(toolResult),
      line(lastAssistant),
    ]);
    const a = JSON.parse(out![1]);
    const text = a.message.content[0].text as string;
    expect(text).toContain('Login page is done.');
    expect(text).toContain('[Compacted]');
    expect(text).toContain('/home/x/login.tsx');
  });

  it('emits valid JSON on every output line', () => {
    const out = compactTranscript([line(firstUser), line(lastAssistant)]);
    for (const l of out!) {
      expect(() => JSON.parse(l)).not.toThrow();
    }
  });

  it('ignores unparseable lines', () => {
    const out = compactTranscript(['not json', '', line(firstUser), '{bad', line(lastAssistant)]);
    expect(out).not.toBeNull();
    expect(out).toHaveLength(2);
  });

  it('returns null when there is no user prompt', () => {
    expect(compactTranscript([line(lastAssistant)])).toBeNull();
  });

  it('returns null when there is no assistant text record', () => {
    expect(compactTranscript([line(firstUser), line(assistantToolUse)])).toBeNull();
  });

  it('returns null for empty input', () => {
    expect(compactTranscript([])).toBeNull();
  });

  it('treats a user record that only carries tool_result as not a prompt', () => {
    // toolResult alone has no real user prompt -> null
    expect(compactTranscript([line(toolResult), line(lastAssistant)])).toBeNull();
  });
});

describe('extractDisplayName', () => {
  it('returns the first user prompt, truncated', () => {
    expect(extractDisplayName([line(firstUser)])).toBe('Build the login page');
  });

  it('truncates long prompts to 40 chars with an ellipsis', () => {
    const longUser = { ...firstUser, message: { role: 'user', content: 'x'.repeat(100) } };
    const name = extractDisplayName([line(longUser)]);
    expect(name.length).toBeLessThanOrEqual(41);
    expect(name.endsWith('…')).toBe(true);
  });

  it('falls back to a short session id when no prompt exists', () => {
    expect(extractDisplayName([line(lastAssistant)])).toBe('a2'.slice(0, 8));
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm run test:server -- transcriptCompactor`
Expected: FAIL — `Cannot find module '../../src/transcriptCompactor.js'`.

- [ ] **Step 4: Write the implementation**

Create `src/transcriptCompactor.ts`:

```ts
/**
 * Compacts a Claude Code JSONL transcript into a minimal summary "stub".
 *
 * The stub keeps two REAL records — the first user prompt and the last
 * assistant text message — re-chained so the result is a valid two-record
 * transcript (parentUuid: null -> firstUser -> lastAssistant). The heavy
 * tool_use / tool_result middle is dropped; a one-line work summary is
 * appended to the assistant text.
 *
 * Returns null when the transcript lacks the records needed to build a
 * structurally valid stub — callers MUST treat null as "do not fire".
 */

interface TranscriptRecord {
  type?: string;
  uuid?: string;
  parentUuid?: string | null;
  message?: { role?: string; content?: unknown };
  [key: string]: unknown;
}

const DISPLAY_NAME_MAX = 40;

function parseRecords(rawLines: string[]): TranscriptRecord[] {
  const records: TranscriptRecord[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as TranscriptRecord);
    } catch {
      // Ignore malformed lines (partial writes, corruption).
    }
  }
  return records;
}

/** Extract plain text from string content or an array of text blocks. */
function getText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const texts = content
      .filter(
        (b): b is { type: string; text: string } =>
          typeof b === 'object' &&
          b !== null &&
          (b as { type?: string }).type === 'text' &&
          typeof (b as { text?: string }).text === 'string',
      )
      .map((b) => b.text);
    if (texts.length > 0) return texts.join('\n');
  }
  return null;
}

/** A user record carrying a real prompt (string, or an array with no tool_result). */
function isUserTextPrompt(rec: TranscriptRecord): boolean {
  if (rec.type !== 'user') return false;
  const content = rec.message?.content;
  if (typeof content === 'string') return content.trim().length > 0;
  if (Array.isArray(content)) {
    return !content.some(
      (b) => typeof b === 'object' && b !== null && (b as { type?: string }).type === 'tool_result',
    );
  }
  return false;
}

function isAssistantText(rec: TranscriptRecord): boolean {
  return rec.type === 'assistant' && getText(rec.message?.content) !== null;
}

/** One-line summary of intervening work: tool-call count and touched files. */
function summariseWork(records: TranscriptRecord[]): string {
  const files = new Set<string>();
  let toolCalls = 0;
  for (const rec of records) {
    if (rec.type !== 'assistant') continue;
    const content = rec.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      const b = block as { type?: string; input?: Record<string, unknown> };
      if (b.type !== 'tool_use') continue;
      toolCalls++;
      const input = b.input ?? {};
      const fp = input.file_path ?? input.path ?? input.notebook_path;
      if (typeof fp === 'string') files.add(fp);
    }
  }
  const parts: string[] = [`${toolCalls} tool call${toolCalls === 1 ? '' : 's'}`];
  if (files.size > 0) {
    const list = [...files].slice(0, 8).join(', ');
    parts.push(`files: ${list}${files.size > 8 ? ` (+${files.size - 8} more)` : ''}`);
  }
  return parts.join(' · ');
}

/**
 * Compact a transcript. Returns the stub's JSONL lines, or null if a valid
 * stub cannot be built.
 */
export function compactTranscript(rawLines: string[]): string[] | null {
  const records = parseRecords(rawLines);
  if (records.length === 0) return null;

  const firstUser = records.find(isUserTextPrompt);
  if (!firstUser || !firstUser.uuid) return null;

  let lastAssistant: TranscriptRecord | undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    if (isAssistantText(records[i])) {
      lastAssistant = records[i];
      break;
    }
  }
  if (!lastAssistant) return null;

  // Re-root the user record and re-chain the assistant to it.
  const compactedUser: TranscriptRecord = { ...firstUser, parentUuid: null };

  const existingText = getText(lastAssistant.message?.content) ?? '';
  const summary = summariseWork(records);
  const compactedAssistant: TranscriptRecord = {
    ...lastAssistant,
    parentUuid: firstUser.uuid,
    message: {
      ...(lastAssistant.message ?? {}),
      role: 'assistant',
      content: [{ type: 'text', text: `${existingText}\n\n📋 [Compacted] ${summary}`.trim() }],
    },
  };

  const out = [JSON.stringify(compactedUser), JSON.stringify(compactedAssistant)];

  // Structural validity check: every output line must parse.
  for (const l of out) {
    try {
      JSON.parse(l);
    } catch {
      return null;
    }
  }
  return out;
}

/** Derive a short display name from the transcript's first user prompt. */
export function extractDisplayName(rawLines: string[]): string {
  const records = parseRecords(rawLines);
  const firstUser = records.find(isUserTextPrompt);
  if (firstUser) {
    const text = getText(firstUser.message?.content) ?? '';
    const oneLine = text.replace(/\s+/g, ' ').trim();
    if (oneLine.length > DISPLAY_NAME_MAX) {
      return oneLine.slice(0, DISPLAY_NAME_MAX) + '…';
    }
    if (oneLine.length > 0) return oneLine;
  }
  // Fallback: short session id from the first record that has a uuid.
  const withUuid = records.find((r) => typeof r.uuid === 'string');
  return (withUuid?.uuid ?? 'session').slice(0, 8);
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm run test:server -- transcriptCompactor`
Expected: PASS — all 11 tests green.

- [ ] **Step 6: Verify type-check passes**

Run: `npm run check-types`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/transcriptCompactor.ts server/__tests__/transcriptCompactor.test.ts server/tsconfig.test.json
git commit -m "feat: add transcript compactor for severance stubs"
```

---

## Task 3: `severanceManager.ts` — index read/write + corruption recovery (TDD)

**Files:**

- Create: `src/severanceManager.ts`
- Create: `server/__tests__/severanceManager.test.ts`
- Modify: `server/tsconfig.test.json`

- [ ] **Step 1: Add the module to the test tsconfig**

In `server/tsconfig.test.json`, append `"../src/severanceManager.ts"` to the `include` array:

```json
  "include": ["__tests__/**/*.ts", "src/**/*.ts", "../src/types.ts", "../src/timerManager.ts", "../src/transcriptCompactor.ts", "../src/severanceManager.ts"]
```

- [ ] **Step 2: Write the failing test**

Create `server/__tests__/severanceManager.test.ts`:

```ts
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SeveranceEntry } from '../../src/types.js';
import { readSeveranceIndex, writeSeveranceIndex } from '../../src/severanceManager.js';

describe('severanceManager index I/O', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-test-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns an empty array when no index file exists', () => {
    expect(readSeveranceIndex(dir)).toEqual([]);
  });

  it('round-trips entries through write then read', () => {
    const entry: SeveranceEntry = {
      sessionId: 's1',
      projectHash: '-home-x',
      projectDir: '/p',
      folderName: 'x',
      displayName: 'hi',
      palette: 2,
      hueShift: 0,
      firedAt: 1000,
    };
    writeSeveranceIndex(dir, [entry]);
    expect(readSeveranceIndex(dir)).toEqual([entry]);
  });

  it('quarantines a corrupt index file and returns empty', () => {
    const indexPath = path.join(dir, 'index.json');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(indexPath, '{ this is not json');
    expect(readSeveranceIndex(dir)).toEqual([]);
    expect(fs.existsSync(indexPath)).toBe(false);
    const quarantined = fs.readdirSync(dir).filter((f) => f.startsWith('index.json.corrupt-'));
    expect(quarantined).toHaveLength(1);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm run test:server -- severanceManager`
Expected: FAIL — `Cannot find module '../../src/severanceManager.js'`.

- [ ] **Step 4: Write the initial implementation**

Create `src/severanceManager.ts`:

```ts
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { LAYOUT_FILE_DIR, SEVERANCE_DIR_NAME, SEVERANCE_INDEX_FILENAME } from './constants.js';
import type { SeveranceEntry } from './types.js';

/** Default severance store directory: ~/.pixel-agents/severance. */
export function getSeveranceDir(): string {
  return path.join(os.homedir(), LAYOUT_FILE_DIR, SEVERANCE_DIR_NAME);
}

function indexPath(severanceDir: string): string {
  return path.join(severanceDir, SEVERANCE_INDEX_FILENAME);
}

/** Atomic write: mkdir -p, write .tmp, rename into place. */
function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = filePath + '.tmp';
  fs.writeFileSync(tmpPath, content, 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Read the severance index. A missing file yields []. A corrupt file is
 * renamed to `index.json.corrupt-<timestamp>` and [] is returned, so the
 * feature self-heals instead of crashing.
 */
export function readSeveranceIndex(severanceDir: string): SeveranceEntry[] {
  const filePath = indexPath(severanceDir);
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error('index is not an array');
    return parsed.filter(
      (e): e is SeveranceEntry =>
        typeof e === 'object' && e !== null && typeof (e as SeveranceEntry).sessionId === 'string',
    );
  } catch (err) {
    console.error('[Pixel Agents] Severance index unreadable, quarantining:', err);
    try {
      fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
    } catch {
      /* ignore */
    }
    return [];
  }
}

/** Write the severance index atomically. */
export function writeSeveranceIndex(severanceDir: string, entries: SeveranceEntry[]): void {
  try {
    writeFileAtomic(indexPath(severanceDir), JSON.stringify(entries, null, 2));
  } catch (err) {
    console.error('[Pixel Agents] Failed to write severance index:', err);
  }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm run test:server -- severanceManager`
Expected: PASS — 3 tests green.

- [ ] **Step 6: Commit**

```bash
git add src/severanceManager.ts server/__tests__/severanceManager.test.ts server/tsconfig.test.json
git commit -m "feat: add severance index read/write with corruption recovery"
```

---

## Task 4: `fireSession` (TDD)

**Files:**

- Modify: `src/severanceManager.ts`
- Modify: `server/__tests__/severanceManager.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `server/__tests__/severanceManager.test.ts`:

```ts
describe('fireSession', () => {
  let dir: string;
  let projectDir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-sev-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-proj-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  function writeTranscript(sessionId: string): string {
    const file = path.join(projectDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        message: { role: 'user', content: 'Do the thing' },
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
      }),
    ];
    fs.writeFileSync(file, lines.join('\n') + '\n');
    return file;
  }

  it('compacts, stores a stub, deletes the original, and indexes the entry', async () => {
    const { fireSession } = await import('../../src/severanceManager.js');
    const jsonlFile = writeTranscript('s1');
    const entry = fireSession(dir, {
      sessionId: 's1',
      jsonlFile,
      projectDir,
      folderName: 'proj',
      palette: 3,
      hueShift: 45,
      firedAt: 5000,
    });
    expect(entry).not.toBeNull();
    expect(entry!.displayName).toBe('Do the thing');
    expect(entry!.palette).toBe(3);
    expect(fs.existsSync(jsonlFile)).toBe(false); // original destroyed
    expect(fs.existsSync(path.join(dir, 'stubs', 's1.jsonl'))).toBe(true);
    expect(readSeveranceIndex(dir).map((e) => e.sessionId)).toEqual(['s1']);
  });

  it('aborts and keeps the original when compaction fails', async () => {
    const { fireSession } = await import('../../src/severanceManager.js');
    // A transcript with no assistant text record -> compactTranscript returns null.
    const jsonlFile = path.join(projectDir, 's2.jsonl');
    fs.writeFileSync(
      jsonlFile,
      JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }) + '\n',
    );
    const entry = fireSession(dir, {
      sessionId: 's2',
      jsonlFile,
      projectDir,
      folderName: 'proj',
      palette: 0,
      hueShift: 0,
      firedAt: 1,
    });
    expect(entry).toBeNull();
    expect(fs.existsSync(jsonlFile)).toBe(true); // original untouched
    expect(readSeveranceIndex(dir)).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm run test:server -- severanceManager`
Expected: FAIL — `fireSession` is not exported.

- [ ] **Step 3: Implement `fireSession`**

Add to `src/severanceManager.ts`. First, add `SEVERANCE_STUBS_DIR_NAME` to the existing `./constants.js` import so it reads:

```ts
import {
  LAYOUT_FILE_DIR,
  SEVERANCE_DIR_NAME,
  SEVERANCE_INDEX_FILENAME,
  SEVERANCE_STUBS_DIR_NAME,
} from './constants.js';
```

Add a new import for the compactor:

```ts
import { compactTranscript, extractDisplayName } from './transcriptCompactor.js';
```

Then append the stub-path helpers and the fire logic:

```ts
function stubsDir(severanceDir: string): string {
  return path.join(severanceDir, SEVERANCE_STUBS_DIR_NAME);
}

function stubPath(severanceDir: string, sessionId: string): string {
  return path.join(stubsDir(severanceDir), `${sessionId}.jsonl`);
}

/** Arguments for firing a live conversation. */
export interface FireSessionArgs {
  sessionId: string;
  /** Absolute path to the live transcript under ~/.claude/projects. */
  jsonlFile: string;
  /** Absolute path to the ~/.claude/projects/<hash> directory. */
  projectDir: string;
  folderName: string;
  palette: number;
  hueShift: number;
  firedAt: number;
}

/**
 * Fire a conversation: compact it, store the stub, destroy the original,
 * and append an index entry. Transactional — the original JSONL is deleted
 * ONLY after a valid stub has been written. Returns the new index entry,
 * or null if compaction failed (in which case nothing is changed).
 */
export function fireSession(severanceDir: string, args: FireSessionArgs): SeveranceEntry | null {
  let rawLines: string[];
  try {
    rawLines = fs.readFileSync(args.jsonlFile, 'utf-8').split('\n');
  } catch (err) {
    console.error('[Pixel Agents] fireSession: cannot read transcript:', err);
    return null;
  }

  const stub = compactTranscript(rawLines);
  if (!stub || stub.length === 0) {
    return null; // compaction failed — abort, original untouched
  }

  const displayName = extractDisplayName(rawLines);

  try {
    // 1. Write the stub.
    writeFileAtomic(stubPath(severanceDir, args.sessionId), stub.join('\n') + '\n');
  } catch (err) {
    console.error('[Pixel Agents] fireSession: cannot write stub:', err);
    return null; // original still untouched
  }

  // 2. Destroy the original (point of no return).
  try {
    fs.unlinkSync(args.jsonlFile);
  } catch (err) {
    console.error('[Pixel Agents] fireSession: cannot delete original:', err);
    // Roll back the stub so we do not orphan it.
    try {
      fs.unlinkSync(stubPath(severanceDir, args.sessionId));
    } catch {
      /* ignore */
    }
    return null;
  }

  // 3. Index the entry.
  const entry: SeveranceEntry = {
    sessionId: args.sessionId,
    projectHash: path.basename(args.projectDir),
    projectDir: args.projectDir,
    folderName: args.folderName,
    displayName,
    palette: args.palette,
    hueShift: args.hueShift,
    firedAt: args.firedAt,
  };
  const index = readSeveranceIndex(severanceDir).filter((e) => e.sessionId !== args.sessionId);
  index.push(entry);
  writeSeveranceIndex(severanceDir, index);
  return entry;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm run test:server -- severanceManager`
Expected: PASS — all 5 tests green.

- [ ] **Step 5: Commit**

```bash
git add src/severanceManager.ts server/__tests__/severanceManager.test.ts
git commit -m "feat: add transactional fireSession to severance manager"
```

---

## Task 5: `rehireSession` (TDD)

**Files:**

- Modify: `src/severanceManager.ts`
- Modify: `server/__tests__/severanceManager.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `server/__tests__/severanceManager.test.ts`:

```ts
describe('rehireSession', () => {
  let dir: string;
  let projectDir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-sev-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-proj-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  it('restores the stub to the project dir and de-indexes it', async () => {
    const { fireSession, rehireSession } = await import('../../src/severanceManager.js');
    const jsonlFile = path.join(projectDir, 's1.jsonl');
    fs.writeFileSync(
      jsonlFile,
      [
        JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
        }),
      ].join('\n') + '\n',
    );
    fireSession(dir, {
      sessionId: 's1',
      jsonlFile,
      projectDir,
      folderName: 'p',
      palette: 0,
      hueShift: 0,
      firedAt: 1,
    });

    const result = rehireSession(dir, 's1');
    expect(result).not.toBeNull();
    expect(result!.restoredPath).toBe(jsonlFile);
    expect(fs.existsSync(jsonlFile)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'stubs', 's1.jsonl'))).toBe(false);
    expect(readSeveranceIndex(dir)).toEqual([]);
  });

  it('returns null when the session is not in the index', async () => {
    const { rehireSession } = await import('../../src/severanceManager.js');
    expect(rehireSession(dir, 'missing')).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm run test:server -- severanceManager`
Expected: FAIL — `rehireSession` is not exported.

- [ ] **Step 3: Implement `rehireSession`**

Append to `src/severanceManager.ts`:

```ts
/** Result of a successful rehire. */
export interface RehireResult {
  /** Absolute path the stub was restored to under ~/.claude/projects. */
  restoredPath: string;
  /** The project directory the conversation was restored into. */
  projectDir: string;
}

/**
 * Rehire a fired conversation: move its stub back into ~/.claude/projects so
 * it becomes a live conversation again, and remove its index entry. Returns
 * null if the session is not indexed or its stub file is missing (e.g. it
 * was purged by another window).
 */
export function rehireSession(severanceDir: string, sessionId: string): RehireResult | null {
  const index = readSeveranceIndex(severanceDir);
  const entry = index.find((e) => e.sessionId === sessionId);
  if (!entry) return null;

  const stub = stubPath(severanceDir, sessionId);
  if (!fs.existsSync(stub)) {
    // Stale entry — drop it so the graveyard refreshes.
    writeSeveranceIndex(
      severanceDir,
      index.filter((e) => e.sessionId !== sessionId),
    );
    return null;
  }

  const restoredPath = path.join(entry.projectDir, `${sessionId}.jsonl`);
  try {
    if (!fs.existsSync(entry.projectDir)) {
      fs.mkdirSync(entry.projectDir, { recursive: true });
    }
    // copy + unlink (rename can fail across filesystems).
    fs.copyFileSync(stub, restoredPath);
    fs.unlinkSync(stub);
  } catch (err) {
    console.error('[Pixel Agents] rehireSession: cannot restore stub:', err);
    return null;
  }

  writeSeveranceIndex(
    severanceDir,
    index.filter((e) => e.sessionId !== sessionId),
  );
  return { restoredPath, projectDir: entry.projectDir };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm run test:server -- severanceManager`
Expected: PASS — all 7 tests green.

- [ ] **Step 5: Commit**

```bash
git add src/severanceManager.ts server/__tests__/severanceManager.test.ts
git commit -m "feat: add rehireSession to severance manager"
```

---

## Task 6: `purgeExpired` (TDD)

**Files:**

- Modify: `src/severanceManager.ts`
- Modify: `server/__tests__/severanceManager.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `server/__tests__/severanceManager.test.ts`:

```ts
describe('purgeExpired', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-sev-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function seed(sessionId: string): void {
    fs.mkdirSync(path.join(dir, 'stubs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'stubs', `${sessionId}.jsonl`), '{}\n');
  }

  it('deletes only entries older than the retention window', async () => {
    const { purgeExpired } = await import('../../src/severanceManager.js');
    const now = 1_000_000;
    const retention = 7 * 24 * 60 * 60 * 1000;
    const fresh: SeveranceEntry = {
      sessionId: 'fresh',
      projectHash: 'h',
      projectDir: '/p',
      folderName: 'f',
      displayName: 'd',
      palette: 0,
      hueShift: 0,
      firedAt: now - 1000,
    };
    const stale: SeveranceEntry = {
      sessionId: 'stale',
      projectHash: 'h',
      projectDir: '/p',
      folderName: 'f',
      displayName: 'd',
      palette: 0,
      hueShift: 0,
      firedAt: now - retention - 1,
    };
    seed('fresh');
    seed('stale');
    writeSeveranceIndex(dir, [fresh, stale]);

    const removed = purgeExpired(dir, now, retention);
    expect(removed.map((e) => e.sessionId)).toEqual(['stale']);
    expect(readSeveranceIndex(dir).map((e) => e.sessionId)).toEqual(['fresh']);
    expect(fs.existsSync(path.join(dir, 'stubs', 'stale.jsonl'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'stubs', 'fresh.jsonl'))).toBe(true);
  });

  it('returns an empty array when nothing is expired', async () => {
    const { purgeExpired } = await import('../../src/severanceManager.js');
    expect(purgeExpired(dir, 1000, 5000)).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm run test:server -- severanceManager`
Expected: FAIL — `purgeExpired` is not exported.

- [ ] **Step 3: Implement `purgeExpired`**

Append to `src/severanceManager.ts`:

```ts
/**
 * Permanently delete every stub whose firedAt is older than retentionMs.
 * Returns the removed entries. Idempotent and multi-window safe.
 *
 * @param onWillWrite optional — invoked immediately before the index is
 *   rewritten (only when entries are actually purged), so a caller's index
 *   watcher can suppress the self-echo.
 */
export function purgeExpired(
  severanceDir: string,
  now: number,
  retentionMs: number,
  onWillWrite?: () => void,
): SeveranceEntry[] {
  const index = readSeveranceIndex(severanceDir);
  const expired: SeveranceEntry[] = [];
  const kept: SeveranceEntry[] = [];
  for (const entry of index) {
    if (now - entry.firedAt >= retentionMs) {
      expired.push(entry);
    } else {
      kept.push(entry);
    }
  }
  if (expired.length === 0) return [];

  for (const entry of expired) {
    try {
      fs.unlinkSync(stubPath(severanceDir, entry.sessionId));
    } catch {
      // Best-effort: file may already be gone.
    }
  }
  onWillWrite?.();
  writeSeveranceIndex(severanceDir, kept);
  return expired;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm run test:server -- severanceManager`
Expected: PASS — all 11 tests green (9 existing + 2 new).

- [ ] **Step 5: Commit**

```bash
git add src/severanceManager.ts server/__tests__/severanceManager.test.ts
git commit -m "feat: add purgeExpired reaper to severance manager"
```

---

## Task 7: `watchSeveranceIndex` for cross-window sync

**Files:**

- Modify: `src/severanceManager.ts`

This mirrors `watchLayoutFile` in `src/layoutPersistence.ts` (which is verified by use, not unit-tested — `fs.watch` timing is impractical to unit test).

- [ ] **Step 1: Implement `watchSeveranceIndex`**

Append to `src/severanceManager.ts` — first extend the constants import to also pull in the poll interval:

```ts
import {
  LAYOUT_FILE_DIR,
  SEVERANCE_DIR_NAME,
  SEVERANCE_INDEX_FILENAME,
  SEVERANCE_STUBS_DIR_NAME,
} from './constants.js';
import { SEVERANCE_INDEX_POLL_INTERVAL_MS } from '../server/src/constants.js';
```

Then append:

```ts
/** Handle for a severance index watcher. */
export interface SeveranceWatcher {
  /** Call right before writing the index ourselves, to suppress the self-echo. */
  markOwnWrite(): void;
  dispose(): void;
}

/**
 * Watch the severance index for changes made by other VS Code windows.
 * Hybrid fs.watch + polling, identical strategy to watchLayoutFile.
 */
export function watchSeveranceIndex(
  severanceDir: string,
  onExternalChange: (entries: SeveranceEntry[]) => void,
): SeveranceWatcher {
  const filePath = indexPath(severanceDir);
  let skipNextChange = false;
  let lastMtime = 0;
  let fsWatcher: fs.FSWatcher | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  try {
    if (fs.existsSync(filePath)) lastMtime = fs.statSync(filePath).mtimeMs;
  } catch {
    /* ignore */
  }

  function checkForChange(): void {
    if (disposed) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs <= lastMtime) return;
      lastMtime = stat.mtimeMs;
      if (skipNextChange) {
        skipNextChange = false;
        return;
      }
      onExternalChange(readSeveranceIndex(severanceDir));
    } catch (err) {
      console.error('[Pixel Agents] Error checking severance index:', err);
    }
  }

  function startFsWatch(): void {
    if (disposed || fsWatcher) return;
    try {
      if (!fs.existsSync(filePath)) return;
      fsWatcher = fs.watch(filePath, () => checkForChange());
      fsWatcher.on('error', () => {
        fsWatcher?.close();
        fsWatcher = null;
      });
    } catch {
      /* file may not exist yet — polling retries */
    }
  }

  startFsWatch();
  pollTimer = setInterval(() => {
    if (disposed) return;
    if (!fsWatcher) startFsWatch();
    checkForChange();
  }, SEVERANCE_INDEX_POLL_INTERVAL_MS);

  return {
    markOwnWrite(): void {
      skipNextChange = true;
      try {
        if (fs.existsSync(filePath)) lastMtime = fs.statSync(filePath).mtimeMs;
      } catch {
        /* ignore */
      }
    },
    dispose(): void {
      disposed = true;
      fsWatcher?.close();
      fsWatcher = null;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    },
  };
}
```

- [ ] **Step 2: Verify type-check and existing tests still pass**

Run: `npm run check-types && npm run test:server -- severanceManager`
Expected: PASS (9 severanceManager tests still green).

- [ ] **Step 3: Commit**

```bash
git add src/severanceManager.ts
git commit -m "feat: add cross-window severance index watcher"
```

---

## Task 8: Export `adoptExternalSession` and add `adoptExistingFolderSessions`

**Files:**

- Modify: `src/fileWatcher.ts`

- [ ] **Step 1: Export `adoptExternalSession`**

In `src/fileWatcher.ts`, find the declaration `function adoptExternalSession(` (around line 918) and add the `export` keyword:

```ts
export function adoptExternalSession(
```

- [ ] **Step 2: Add `adoptExistingFolderSessions`**

Append this new exported function to the end of `src/fileWatcher.ts`:

```ts
/**
 * Adopt every existing conversation JSONL in a project directory as an idle
 * external agent (an "employee"). Skips files already tracked by an agent and
 * files whose session id is in the severance index (fired employees — their
 * stub lives in the graveyard, not at a desk).
 * Run once after restoreAgents on webview-ready.
 */
export function adoptExistingFolderSessions(
  projectDir: string,
  firedSessionIds: Set<string>,
  knownJsonlFiles: Set<string>,
  nextAgentIdRef: { current: number },
  agents: Map<number, AgentState>,
  fileWatchers: Map<number, fs.FSWatcher>,
  pollingTimers: Map<number, ReturnType<typeof setInterval>>,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  permissionTimers: Map<number, ReturnType<typeof setTimeout>>,
  webview: vscode.Webview | undefined,
  persistAgents: () => void,
): void {
  let files: string[];
  try {
    files = fs
      .readdirSync(projectDir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => path.join(projectDir, f));
  } catch {
    return; // directory may not exist yet
  }

  const folderName = folderNameFromProjectDir(path.basename(projectDir));

  for (const file of files) {
    // Skip fired employees — their stub belongs in the graveyard, not at a desk.
    if (firedSessionIds.has(path.basename(file, '.jsonl'))) continue;

    const normalized = path.resolve(file);
    let tracked = false;
    for (const agent of agents.values()) {
      if (path.resolve(agent.jsonlFile) === normalized) {
        tracked = true;
        break;
      }
    }
    if (tracked) continue;

    knownJsonlFiles.add(file);
    adoptExternalSession(
      file,
      projectDir,
      nextAgentIdRef,
      agents,
      fileWatchers,
      pollingTimers,
      waitingTimers,
      permissionTimers,
      webview,
      persistAgents,
      folderName,
    );
    console.log(`[Pixel Agents] Watcher: adopted existing folder session ${path.basename(file)}`);
  }
}
```

- [ ] **Step 3: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/fileWatcher.ts
git commit -m "feat: adopt existing folder conversations as idle employees"
```

---

## Task 9: Provider — severance state, load on ready, purge timer, watcher

**Files:**

- Modify: `src/PixelAgentsViewProvider.ts`

- [ ] **Step 1: Add imports**

In `src/PixelAgentsViewProvider.ts`, add to the imports near the other `./` imports:

```ts
import {
  getSeveranceDir,
  readSeveranceIndex,
  purgeExpired,
  watchSeveranceIndex,
  type SeveranceWatcher,
} from './severanceManager.js';
import { SEVERANCE_PURGE_INTERVAL_MS, SEVERANCE_RETENTION_MS } from '../server/src/constants.js';
```

> Note: `../server/src/constants.js` is already imported by `fileWatcher.ts`; confirm the relative path resolves the same way from `PixelAgentsViewProvider.ts` (both are in `src/`). The `adoptExistingFolderSessions` import is added in Task 10, where it is first used — adding it here would fail `noUnusedLocals`. Run `npm run lint` and reorder imports if `simple-import-sort` requires it.

- [ ] **Step 2: Add instance fields**

Find the field declarations near `watchAllSessions = { current: false };` (around line 91) and add below them:

```ts
  // Severance (fire/rehire lifecycle)
  private severanceWatcher: SeveranceWatcher | undefined;
  private severancePurgeTimer: ReturnType<typeof setInterval> | undefined;
```

- [ ] **Step 3: Add a helper that pushes the current severance index to the webview**

Add this private method to the class (near the other private helpers, e.g. after `persistAgents`):

```ts
  /** Read the severance index and push it to the webview. */
  private pushSeverance(messageType: 'severanceLoaded' | 'severanceUpdated'): void {
    const entries = readSeveranceIndex(getSeveranceDir());
    this.webview?.postMessage({ type: messageType, entries });
  }

  /** Run the reaper and notify the webview if anything was purged. */
  private runSeverancePurge(): void {
    const removed = purgeExpired(
      getSeveranceDir(),
      Date.now(),
      SEVERANCE_RETENTION_MS,
      () => this.severanceWatcher?.markOwnWrite(),
    );
    if (removed.length > 0) {
      this.pushSeverance('severanceUpdated');
    }
  }
```

- [ ] **Step 4: Wire load + purge + watcher into the `webviewReady` handler**

In the `webviewReady` branch, immediately after the `settingsLoaded` `postMessage` call (around line 511), add:

```ts
// Severance: purge expired, push current state, start reaper + watcher.
this.runSeverancePurge();
this.pushSeverance('severanceLoaded');
if (!this.severancePurgeTimer) {
  this.severancePurgeTimer = setInterval(
    () => this.runSeverancePurge(),
    SEVERANCE_PURGE_INTERVAL_MS,
  );
}
if (!this.severanceWatcher) {
  this.severanceWatcher = watchSeveranceIndex(getSeveranceDir(), (entries) => {
    this.webview?.postMessage({ type: 'severanceUpdated', entries });
  });
}
```

- [ ] **Step 5: Dispose the timer and watcher**

Find the `dispose()` method and add to its body (null the fields after cleanup, matching the existing timer-disposal pattern in the file):

```ts
if (this.severancePurgeTimer) {
  clearInterval(this.severancePurgeTimer);
  this.severancePurgeTimer = undefined;
}
this.severanceWatcher?.dispose();
this.severanceWatcher = undefined;
```

- [ ] **Step 6: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/PixelAgentsViewProvider.ts
git commit -m "feat: load severance state, reaper timer, and index watcher"
```

---

## Task 10: Provider — `adoptExistingFolderSessions` call

**Files:**

- Modify: `src/PixelAgentsViewProvider.ts`

- [ ] **Step 1: Add the import**

Add this import to `src/PixelAgentsViewProvider.ts` near the other imports (run `npm run lint` afterward and reorder if `simple-import-sort` requires):

```ts
import { adoptExistingFolderSessions } from './fileWatcher.js';
```

- [ ] **Step 2: Call `adoptExistingFolderSessions` after `ensureProjectScan`**

In the `webviewReady` handler, immediately after the `ensureProjectScan(...)` call (it ends around line 553), add. This reads the severance index once and passes the set of fired session ids so fired conversations are NOT adopted as desk characters:

```ts
// Show every existing conversation in this folder as an idle employee,
// skipping any that are currently fired (in the graveyard).
const firedSessionIds = new Set(readSeveranceIndex(getSeveranceDir()).map((e) => e.sessionId));
adoptExistingFolderSessions(
  projectDir,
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
```

(`readSeveranceIndex` and `getSeveranceDir` are imported in Task 9.)

- [ ] **Step 3: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 4: Manual verification**

Build and load the extension (`npm run build`, then F5). Open the Pixel Agents panel on a folder that has past conversations in `~/.claude/projects/<hash>/`. Confirm a character appears for each existing conversation.

- [ ] **Step 5: Commit**

```bash
git add src/PixelAgentsViewProvider.ts
git commit -m "feat: adopt existing folder conversations on panel open"
```

---

## Task 11: Provider — `fireSession` message handler

**Files:**

- Modify: `src/PixelAgentsViewProvider.ts`

- [ ] **Step 1: Add `fireSession` to the severanceManager import**

Add `fireSession` to the existing `import { ... } from './severanceManager.js';` block in `src/PixelAgentsViewProvider.ts` (the one that already imports `getSeveranceDir`, `purgeExpired`, `readSeveranceIndex`, `watchSeveranceIndex`, `SeveranceWatcher`). Run `npm run lint` afterward and let it sort if needed.

- [ ] **Step 2: Add the `fireSession` branch to the message dispatch**

Add a new `else if` branch in the `onDidReceiveMessage` chain (e.g. right after the `setWatchAllSessions` branch):

```ts
      } else if (message.type === 'fireSession') {
        const agentId = message.id as number;
        const agent = this.agents.get(agentId);
        if (agent) {
          // fireSession writes the index; the watcher self-echo is harmless —
          // the webview just re-renders the same graveyard data idempotently.
          const entry = fireSession(getSeveranceDir(), {
            sessionId: agent.sessionId,
            jsonlFile: agent.jsonlFile,
            projectDir: agent.projectDir,
            folderName: agent.folderName ?? path.basename(agent.projectDir),
            palette: (message.palette as number) ?? 0,
            hueShift: (message.hueShift as number) ?? 0,
            firedAt: Date.now(),
          });
          if (entry) {
            this.knownJsonlFiles.delete(agent.jsonlFile);
            removeAgent(
              agentId,
              this.agents,
              this.fileWatchers,
              this.pollingTimers,
              this.waitingTimers,
              this.permissionTimers,
              this.jsonlPollTimers,
              this.persistAgents,
            );
            this.webview?.postMessage({ type: 'agentClosed', id: agentId });
            this.pushSeverance('severanceUpdated');
          } else {
            // Compaction failed — show the notice from the extension host.
            // (window.alert/confirm are no-ops inside a VS Code webview.)
            vscode.window.showWarningMessage(
              'Pixel Agents: Could not compact the conversation — it stays at its desk.',
            );
          }
        }
```

> Note: `removeAgent` and `path` are already imported in this file (used elsewhere in the dispatch — confirm by reading the file). Confirm the `removeAgent` parameter list above matches its actual signature; if `src/agentManager.ts`'s `removeAgent` takes a different argument list, use the actual one. The handler is already `async`.

- [ ] **Step 3: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/PixelAgentsViewProvider.ts
git commit -m "feat: handle fireSession message in the provider"
```

---

## Task 12: Provider — `rehireSession` message handler

**Files:**

- Modify: `src/PixelAgentsViewProvider.ts`

- [ ] **Step 1: Add the imports**

Add `rehireSession` to the existing `import { ... } from './severanceManager.js';` block, and add `adoptExternalSession` to the existing `import { ... } from './fileWatcher.js';` block (which already imports `adoptExistingFolderSessions`). Run `npm run lint` afterward and let it sort if needed.

- [ ] **Step 2: Add the `rehireSession` branch to the message dispatch**

Add a new `else if` branch right after the `fireSession` branch:

```ts
      } else if (message.type === 'rehireSession') {
        const sessionId = message.sessionId as string;
        // rehireSession writes the index; the watcher self-echo is harmless.
        const result = rehireSession(getSeveranceDir(), sessionId);
        if (result) {
          this.knownJsonlFiles.add(result.restoredPath);
          adoptExternalSession(
            result.restoredPath,
            result.projectDir,
            this.nextAgentId,
            this.agents,
            this.fileWatchers,
            this.pollingTimers,
            this.waitingTimers,
            this.permissionTimers,
            this.webview,
            this.persistAgents,
            path.basename(result.projectDir),
          );
        }
        this.pushSeverance('severanceUpdated');
```

> Note: `adoptExternalSession` is exported from `fileWatcher.ts` (Task 8). `path` is already imported. Confirm the `adoptExternalSession` parameter list above matches its actual signature in `src/fileWatcher.ts`.

- [ ] **Step 3: Verify type-check and lint pass**

Run: `npm run check-types && npm run lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/PixelAgentsViewProvider.ts
git commit -m "feat: handle rehireSession message in the provider"
```

---

## Task 13: Webview — severance message handling

**Files:**

- Modify: `webview-ui/src/hooks/useExtensionMessages.ts`

- [ ] **Step 1: Import the type and add state**

Add to the imports in `useExtensionMessages.ts`:

```ts
import type { SeveranceEntry } from '../office/types.js';
```

Add a `useState` near the other state declarations (e.g. by `watchAllSessions`):

```ts
const [severanceEntries, setSeveranceEntries] = useState<SeveranceEntry[]>([]);
```

- [ ] **Step 2: Add fields to `ExtensionMessageState`**

In the `ExtensionMessageState` interface, add:

```ts
  severanceEntries: SeveranceEntry[];
```

- [ ] **Step 3: Handle the incoming messages**

Add this `else if` branch to the message handler chain (e.g. after the `settingsLoaded` branch):

```ts
        } else if (msg.type === 'severanceLoaded' || msg.type === 'severanceUpdated') {
          const entries = (msg.entries as SeveranceEntry[]) ?? [];
          setSeveranceEntries(entries);
          os.severanceEntries = entries;
```

> Note: there is no `fireFailed` webview message — compaction failures are surfaced directly from the extension host via `vscode.window.showWarningMessage` (browser dialog APIs like `window.alert` are no-ops inside a VS Code webview). `os.severanceEntries` is added to `OfficeState` in Task 14; do Task 14 first so this assignment type-checks.

- [ ] **Step 4: Return the new field**

Add `severanceEntries` to the returned object at the end of the hook:

```ts
    severanceEntries,
```

- [ ] **Step 5: Commit**

```bash
git add webview-ui/src/hooks/useExtensionMessages.ts
git commit -m "feat: handle severance messages in the webview"
```

---

## Task 14: Webview — `severanceEntries` field on `OfficeState`

**Files:**

- Modify: `webview-ui/src/office/engine/officeState.ts`

- [ ] **Step 1: Import the type**

Ensure `SeveranceEntry` is importable. In `officeState.ts`, add it to the existing import from `../types.js`:

```ts
import type { /* existing imports... */ SeveranceEntry } from '../types.js';
```

> If `officeState.ts` imports types from `../types.js` already, add `SeveranceEntry` to that list. Otherwise add a new `import type { SeveranceEntry } from '../types.js';` line.

- [ ] **Step 2: Add the field**

In the `OfficeState` class body, add near the other public fields (e.g. after `hoveredTile`):

```ts
  /** Fired conversations shown in the graveyard strip. */
  severanceEntries: SeveranceEntry[] = [];
```

- [ ] **Step 3: Verify the webview builds**

Run: `cd webview-ui && npx tsc -b && cd ..`
Expected: PASS (Task 13's assignment now type-checks).

- [ ] **Step 4: Commit**

```bash
git add webview-ui/src/office/engine/officeState.ts
git commit -m "feat: hold severance entries on office state"
```

---

## Task 15: Webview — graveyard strip rendering

**Files:**

- Modify: `webview-ui/src/constants.ts`
- Modify: `webview-ui/src/office/engine/renderer.ts`

- [ ] **Step 1: Add graveyard constants**

Append to `webview-ui/src/constants.ts`:

```ts
// ── Graveyard (severance strip) ──────────────────────────────
export const GRAVEYARD_STRIP_HEIGHT_PX = 56;
export const GRAVEYARD_GHOST_SLOT_WIDTH_PX = 64;
export const GRAVEYARD_GHOST_ALPHA = 0.45;
export const GRAVEYARD_LABEL = 'SEVERANCE';
export const GRAVEYARD_STRIP_BG = 'rgba(10, 10, 20, 0.85)';
export const GRAVEYARD_STRIP_BORDER = '#2a2a3a';
export const GRAVEYARD_LABEL_COLOR = '#8a8a9a';
export const GRAVEYARD_COUNTDOWN_COLOR = '#c8c8d8';
export const GRAVEYARD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
```

- [ ] **Step 2: Add the render state type and a `GraveyardRenderState` parameter**

In `renderer.ts`, near the `SelectionRenderState` / `EditorRenderState` type definitions, add:

```ts
/** Hit-target bounds for one graveyard ghost (device pixels). */
export interface GraveyardGhostBounds {
  sessionId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GraveyardRenderState {
  entries: SeveranceEntry[];
  /** Mutated by renderFrame: per-ghost click bounds for hit-testing. */
  ghostBounds: GraveyardGhostBounds[];
}
```

Add the import at the top of `renderer.ts`:

```ts
import type { SeveranceEntry } from '../types.js';
import {
  GRAVEYARD_COUNTDOWN_COLOR,
  GRAVEYARD_GHOST_ALPHA,
  GRAVEYARD_GHOST_SLOT_WIDTH_PX,
  GRAVEYARD_LABEL,
  GRAVEYARD_LABEL_COLOR,
  GRAVEYARD_RETENTION_MS,
  GRAVEYARD_STRIP_BG,
  GRAVEYARD_STRIP_BORDER,
  GRAVEYARD_STRIP_HEIGHT_PX,
} from '../../constants.js';
```

> Add any of these constant names that are not already imported; merge into the existing `../../constants.js` import if one exists.

- [ ] **Step 3: Add the `renderFrame` parameter**

Change the `renderFrame` signature to accept a final optional `graveyard` parameter:

```ts
export function renderFrame(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  tileMap: TileTypeVal[][],
  furniture: FurnitureInstance[],
  characters: Character[],
  zoom: number,
  panX: number,
  panY: number,
  selection?: SelectionRenderState,
  editor?: EditorRenderState,
  tileColors?: Array<ColorValue | null>,
  layoutCols?: number,
  layoutRows?: number,
  graveyard?: GraveyardRenderState,
): { offsetX: number; offsetY: number } {
```

- [ ] **Step 4: Add the render function**

Add this function near the other private render helpers in `renderer.ts`:

```ts
/** Draw the screen-space graveyard strip along the bottom edge. */
function renderGraveyardStrip(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  graveyard: GraveyardRenderState,
): void {
  graveyard.ghostBounds = [];
  if (graveyard.entries.length === 0) return;

  const stripH = GRAVEYARD_STRIP_HEIGHT_PX;
  const stripY = canvasHeight - stripH;

  // Background + top border.
  ctx.fillStyle = GRAVEYARD_STRIP_BG;
  ctx.fillRect(0, stripY, canvasWidth, stripH);
  ctx.fillStyle = GRAVEYARD_STRIP_BORDER;
  ctx.fillRect(0, stripY, canvasWidth, 2);

  // Label.
  ctx.fillStyle = GRAVEYARD_LABEL_COLOR;
  ctx.font = '10px monospace';
  ctx.textBaseline = 'top';
  ctx.fillText(GRAVEYARD_LABEL, 6, stripY + 4);

  // Ghost slots.
  const now = Date.now();
  const slotW = GRAVEYARD_GHOST_SLOT_WIDTH_PX;
  let x = 6;
  const ghostY = stripY + 16;
  for (const entry of graveyard.entries) {
    const daysLeft = Math.max(
      0,
      Math.ceil((GRAVEYARD_RETENTION_MS - (now - entry.firedAt)) / (24 * 60 * 60 * 1000)),
    );

    ctx.save();
    ctx.globalAlpha = GRAVEYARD_GHOST_ALPHA;
    try {
      const sprites = getCharacterSprites(entry.palette, entry.hueShift);
      const spriteData = sprites.down[1]; // standing/idle frame
      const cached = getCachedSprite(spriteData, 2);
      ctx.drawImage(cached, x + slotW / 2 - cached.width / 2, ghostY);
    } catch {
      /* sprite unavailable — skip the image, keep the slot */
    }
    ctx.restore();

    ctx.fillStyle = GRAVEYARD_COUNTDOWN_COLOR;
    ctx.font = '9px monospace';
    ctx.fillText(`${daysLeft}d left`, x + 4, stripY + stripH - 12);

    graveyard.ghostBounds.push({ sessionId: entry.sessionId, x, y: stripY, w: slotW, h: stripH });
    x += slotW;
    if (x > canvasWidth - slotW) break; // strip is full
  }
}
```

> Note: `getCharacterSprites` (from `../sprites/spriteData.js`) and `getCachedSprite` (from `../sprites/spriteCache.js`) are already imported by `renderer.ts` — confirm and reuse. `sprites.down` is the directional frame array on `CharacterSprites`; index `1` is the standing pose (per CLAUDE.md: idle uses walk2). If the field name differs, use whatever directional-down frame array `getCharacterSprite` reads.

- [ ] **Step 5: Call it as the final overlay pass**

In `renderFrame`, immediately before `return { offsetX, offsetY };`, add:

```ts
if (graveyard) {
  renderGraveyardStrip(ctx, canvasWidth, canvasHeight, graveyard);
}
```

- [ ] **Step 6: Verify the webview builds**

Run: `cd webview-ui && npx tsc -b && cd ..`
Expected: PASS (the new param is optional; `OfficeCanvas` is updated in Task 16).

- [ ] **Step 7: Commit**

```bash
git add webview-ui/src/constants.ts webview-ui/src/office/engine/renderer.ts
git commit -m "feat: render the graveyard strip overlay"
```

---

## Task 16: Webview — pass graveyard data and hit-test clicks

**Files:**

- Modify: `webview-ui/src/office/components/OfficeCanvas.tsx`

- [ ] **Step 1: Add a prop for the rehire callback**

In the `OfficeCanvas` props interface, add (optional — Task 18 supplies it; optional keeps this task's commit building green):

```ts
  onRehire?: (sessionId: string) => void;
```

- [ ] **Step 2: Add a graveyard render-state ref**

Near the other refs (e.g. `deleteButtonBoundsRef`), add:

```ts
const graveyardStateRef = useRef<GraveyardRenderState>({ entries: [], ghostBounds: [] });
```

Add the import for the type:

```ts
import type { GraveyardRenderState } from '../engine/renderer.js';
```

- [ ] **Step 3: Feed entries in and pass `graveyard` to `renderFrame`**

In the render loop, right before the `renderFrame(...)` call, refresh the entries from office state:

```ts
graveyardStateRef.current.entries = officeState.severanceEntries;
```

Then add `graveyardStateRef.current` as the final argument to the `renderFrame(...)` call (after `layoutRows`):

```ts
      graveyardStateRef.current,
```

- [ ] **Step 4: Hit-test graveyard clicks in `handleClick`**

At the very top of the `handleClick` callback body (before the `screenToWorld` / `getCharacterAt` logic), add:

```ts
// Graveyard ghost click → rehire.
{
  const pos = screenToWorld(e.clientX, e.clientY);
  if (pos) {
    for (const b of graveyardStateRef.current.ghostBounds) {
      if (
        pos.deviceX >= b.x &&
        pos.deviceX <= b.x + b.w &&
        pos.deviceY >= b.y &&
        pos.deviceY <= b.y + b.h
      ) {
        onRehire?.(b.sessionId);
        return;
      }
    }
  }
}
```

Add `onRehire` to the `handleClick` `useCallback` dependency array.

- [ ] **Step 5: Verify the webview builds**

Run: `cd webview-ui && npx tsc -b && cd ..`
Expected: PASS (App.tsx passes `onRehire` in Task 18).

- [ ] **Step 6: Commit**

```bash
git add webview-ui/src/office/components/OfficeCanvas.tsx
git commit -m "feat: render graveyard data and hit-test rehire clicks"
```

---

## Task 17: Webview — Fire button in `ToolOverlay` (+ extension-side confirm)

**Files:**

- Modify: `webview-ui/src/office/components/ToolOverlay.tsx`
- Modify: `src/PixelAgentsViewProvider.ts`

- [ ] **Step 1: Add the prop**

In the `ToolOverlayProps` interface, add (optional — Task 18 supplies it; optional keeps this task's commit building green):

```ts
  onFireAgent?: (id: number) => void;
```

And add `onFireAgent` to the destructured props of the component.

- [ ] **Step 2: Add the Fire button next to the close button**

In the JSX, inside the same `isSelected && !isSub` block that renders the close `×` button, add a Fire button immediately before the close `Button`. The confirmation is handled extension-side (Step 3) — `window.confirm` is a no-op inside a VS Code webview, so the button just sends the request:

```tsx
<Button
  variant="ghost"
  size="icon"
  onClick={(e) => {
    e.stopPropagation();
    onFireAgent?.(id);
  }}
  title="Fire employee"
  className="ml-2 shrink-0 leading-none"
>
  🔥
</Button>
```

- [ ] **Step 3: Add the modal confirm to the provider's `fireSession` handler**

In `src/PixelAgentsViewProvider.ts`, the `fireSession` message handler currently does `const agent = this.agents.get(agentId); if (agent) { <fire logic> }`. Wrap the entire `<fire logic>` (everything inside `if (agent)`) in a modal confirmation — `vscode.window.showWarningMessage` with `{ modal: true }` works reliably from the extension host. The branch becomes exactly:

```ts
      } else if (message.type === 'fireSession') {
        const agentId = message.id as number;
        const agent = this.agents.get(agentId);
        if (agent) {
          const choice = await vscode.window.showWarningMessage(
            'Fire this employee? They get a 7-day severance window in the graveyard, then are permanently deleted.',
            { modal: true },
            'Fire',
          );
          if (choice === 'Fire') {
            // fireSession writes the index; the watcher self-echo is harmless —
            // the webview just re-renders the same graveyard data idempotently.
            const entry = fireSession(getSeveranceDir(), {
              sessionId: agent.sessionId,
              jsonlFile: agent.jsonlFile,
              projectDir: agent.projectDir,
              folderName:
                agent.folderName ?? folderNameFromProjectDir(path.basename(agent.projectDir)),
              palette: (message.palette as number) ?? 0,
              hueShift: (message.hueShift as number) ?? 0,
              firedAt: Date.now(),
            });
            if (entry) {
              this.knownJsonlFiles.delete(agent.jsonlFile);
              removeAgent(
                agentId,
                this.agents,
                this.fileWatchers,
                this.pollingTimers,
                this.waitingTimers,
                this.permissionTimers,
                this.jsonlPollTimers,
                this.persistAgents,
              );
              this.webview?.postMessage({ type: 'agentClosed', id: agentId });
              this.pushSeverance('severanceUpdated');
            } else {
              // Compaction failed — show the notice from the extension host.
              vscode.window.showWarningMessage(
                'Pixel Agents: Could not compact the conversation — it stays at its desk.',
              );
            }
          }
        }
```

This wraps the existing fire logic (built in Tasks 11-13) in `if (choice === 'Fire')`. Verify the inner fire logic matches what is already in the file before wrapping — preserve it exactly, only add the `showWarningMessage` confirm and the `if (choice === 'Fire')` wrapper.

- [ ] **Step 4: Verify**

Run `cd webview-ui && npx tsc -b && cd ..`, `npm run check-types`, and `npm run lint` — all expect PASS.

- [ ] **Step 5: Commit**

```bash
git add webview-ui/src/office/components/ToolOverlay.tsx src/PixelAgentsViewProvider.ts
git commit -m "feat: add Fire button with extension-side confirm"
```

---

## Task 18: Webview — wire fire/rehire in `App.tsx`

**Files:**

- Modify: `webview-ui/src/App.tsx`

- [ ] **Step 1: Destructure `severanceEntries`**

Add `severanceEntries` to the destructuring of `useExtensionMessages(...)`:

```ts
  severanceEntries,
```

> `severanceEntries` is not consumed directly in `App.tsx` (it flows to the renderer via `officeState.severanceEntries`, set in Task 13). Reference it once to satisfy `noUnusedLocals` — e.g. pass it nowhere is fine only if it is used; simplest is to NOT destructure it here and rely solely on `officeState.severanceEntries`. **Decision:** do not destructure `severanceEntries` in `App.tsx`; the office state already holds it. Skip this step's destructuring and proceed to Step 2.

- [ ] **Step 2: Add the fire and rehire callbacks**

Near `handleCloseAgent` / `handleClick`, add:

```ts
const handleFireAgent = useCallback((id: number) => {
  const os = getOfficeState();
  const ch = os.characters.get(id);
  vscode.postMessage({
    type: 'fireSession',
    id,
    palette: ch?.palette ?? 0,
    hueShift: ch?.hueShift ?? 0,
  });
}, []);

const handleRehire = useCallback((sessionId: string) => {
  vscode.postMessage({ type: 'rehireSession', sessionId });
}, []);
```

- [ ] **Step 3: Pass the callbacks to the components**

Add `onFireAgent={handleFireAgent}` to the `<ToolOverlay ... />` element's props.

Add `onRehire={handleRehire}` to the `<OfficeCanvas ... />` element's props.

- [ ] **Step 4: Verify the full build and lint pass**

Run: `npm run build`
Expected: PASS — type-check, lint, esbuild, and Vite build all succeed.

- [ ] **Step 5: Commit**

```bash
git add webview-ui/src/App.tsx
git commit -m "feat: wire fire and rehire actions in the webview"
```

---

## Task 19: Full verification and end-to-end manual test

**Files:** none (verification only)

- [ ] **Step 1: Run the full test suite**

Run: `npm test`
Expected: PASS — all webview and server tests green, including the new `transcriptCompactor` (11) and `severanceManager` (9) tests.

- [ ] **Step 2: Run the full build**

Run: `npm run build`
Expected: PASS — check-types, lint, esbuild, Vite all succeed.

- [ ] **Step 3: Manual end-to-end test in the Extension Development Host**

Press F5. In the Extension Development Host window, open a folder with existing Claude conversations and open the Pixel Agents panel. Verify, in order:

1. A character appears for every conversation in the folder.
2. Select a character → the 🔥 Fire button appears in the overlay.
3. Click Fire → confirm dialog → character despawns (matrix effect) and a ghost appears in the bottom `SEVERANCE` strip with an `Nd left` countdown.
4. Check `~/.pixel-agents/severance/index.json` exists and lists the entry; check `~/.pixel-agents/severance/stubs/<sessionId>.jsonl` exists; check the original JSONL is gone from `~/.claude/projects/<hash>/`.
5. Click the graveyard ghost → the employee returns to a desk (matrix spawn) and the ghost disappears; the stub is back in `~/.claude/projects/<hash>/`.
6. Fire a conversation again, then manually edit `index.json` to set its `firedAt` to `1` (long expired), reload the panel → confirm the ghost is gone and the stub file is deleted.

- [ ] **Step 4: Commit any verification notes (optional) and finish**

If all checks pass, the feature is complete. Use `superpowers:finishing-a-development-branch` to decide on integration.

---

## Self-Review Notes

- **Spec coverage:** Component 1 (show all conversations) → Tasks 8, 10. Component 2 (severance store) → Tasks 3-7. Component 3 (firing, transactional) → Tasks 4, 11, 17. Component 4 (compactTranscript) → Task 2. Component 5 (graveyard rendering) → Tasks 15, 16. Component 6 (rehiring) → Tasks 5, 12. Component 7 (7-day reaper) → Tasks 6, 9. Protocol messages (`severanceLoaded`/`severanceUpdated`/`fireSession`/`rehireSession`) → Tasks 9, 11, 12, 13. Data model `SeveranceEntry` → Task 1.
- **Known risk carried from the spec:** the compacted stub's `claude --resume` fidelity is best-effort; the validity check is structural only. Task 4's transactional guard ensures a failed compaction blocks the fire rather than destroying data.
- **Type consistency:** `SeveranceEntry`, `FireSessionArgs`, `RehireResult`, `SeveranceWatcher`, `GraveyardRenderState`, `GraveyardGhostBounds` are each defined once and referenced consistently. `fireSession`/`rehireSession`/`purgeExpired`/`compactTranscript`/`extractDisplayName` signatures match between definition and call sites.
