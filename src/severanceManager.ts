import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  LAYOUT_FILE_DIR,
  SEVERANCE_DIR_NAME,
  SEVERANCE_INDEX_FILENAME,
  SEVERANCE_STUBS_DIR_NAME,
} from './constants.js';
import type { SeveranceEntry } from './types.js';

/** Default severance store directory: ~/.pixel-agents/severance. */
export function getSeveranceDir(): string {
  return path.join(os.homedir(), LAYOUT_FILE_DIR, SEVERANCE_DIR_NAME);
}

function indexPath(severanceDir: string): string {
  return path.join(severanceDir, SEVERANCE_INDEX_FILENAME);
}

function stubsDir(severanceDir: string): string {
  return path.join(severanceDir, SEVERANCE_STUBS_DIR_NAME);
}

function stubPath(severanceDir: string, sessionId: string): string {
  return path.join(stubsDir(severanceDir), `${sessionId}.jsonl`);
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
