import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readSeveranceIndex, writeSeveranceIndex } from '../../src/severanceManager.js';
import type { SeveranceEntry } from '../../src/types.js';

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
