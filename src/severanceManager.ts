import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { SEVERANCE_INDEX_POLL_INTERVAL_MS } from '../server/src/constants.js';
import {
  LAYOUT_FILE_DIR,
  SEVERANCE_DIR_NAME,
  SEVERANCE_INDEX_FILENAME,
  SEVERANCE_STUBS_DIR_NAME,
} from './constants.js';
import { compactTranscript, extractDisplayName } from './transcriptCompactor.js';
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
  if (!stub) {
    return null; // compaction failed — abort, original untouched
  }

  const displayName = extractDisplayName(rawLines);

  // 1. Write the stub.
  try {
    writeFileAtomic(stubPath(severanceDir, args.sessionId), stub.join('\n') + '\n');
  } catch (err) {
    console.error('[Pixel Agents] fireSession: cannot write stub:', err);
    return null; // original still untouched
  }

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

  // 2. Persist the index entry BEFORE destroying the original, then verify it
  //    landed (writeSeveranceIndex swallows its own errors). If it did not
  //    persist, abort with the original still intact.
  const index = readSeveranceIndex(severanceDir).filter((e) => e.sessionId !== args.sessionId);
  index.push(entry);
  writeSeveranceIndex(severanceDir, index);
  if (!readSeveranceIndex(severanceDir).some((e) => e.sessionId === args.sessionId)) {
    console.error('[Pixel Agents] fireSession: index write failed — aborting, original kept');
    try {
      fs.unlinkSync(stubPath(severanceDir, args.sessionId));
    } catch {
      /* ignore */
    }
    return null; // original untouched
  }

  // 3. Destroy the original — point of no return (stub + index are both safe).
  try {
    fs.unlinkSync(args.jsonlFile);
  } catch (err) {
    console.error('[Pixel Agents] fireSession: cannot delete original:', err);
    // Roll back: remove the index entry and the orphaned stub.
    writeSeveranceIndex(
      severanceDir,
      readSeveranceIndex(severanceDir).filter((e) => e.sessionId !== args.sessionId),
    );
    try {
      fs.unlinkSync(stubPath(severanceDir, args.sessionId));
    } catch {
      /* ignore */
    }
    return null;
  }

  return entry;
}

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
    // If copyFileSync succeeded but unlinkSync(stub) failed, both the restored
    // file and the stub now exist and the index entry is still present (the
    // write-back below has not run). That is duplicate data, not data loss —
    // the caller gets null and the entry stays so a later rehire can retry.
    console.error('[Pixel Agents] rehireSession: cannot restore stub:', err);
    return null;
  }

  writeSeveranceIndex(
    severanceDir,
    index.filter((e) => e.sessionId !== sessionId),
  );
  return { restoredPath, projectDir: entry.projectDir };
}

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
