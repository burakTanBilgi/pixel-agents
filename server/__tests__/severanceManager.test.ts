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

  it('rolls back the stub and index when deleting the original fails', async () => {
    const { fireSession } = await import('../../src/severanceManager.js');
    // Place the transcript in a subdirectory we make read-only so that
    // fs.unlinkSync on the file inside it throws EACCES — simulating a
    // delete failure without needing to spy on the ESM fs namespace.
    const lockedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-agents-locked-'));
    const jsonlFile = path.join(lockedDir, 's3.jsonl');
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
    fs.writeFileSync(jsonlFile, lines.join('\n') + '\n');
    // Remove write permission from the directory so unlink fails.
    fs.chmodSync(lockedDir, 0o555);
    let entry: ReturnType<typeof fireSession>;
    try {
      entry = fireSession(dir, {
        sessionId: 's3',
        jsonlFile,
        projectDir,
        folderName: 'proj',
        palette: 0,
        hueShift: 0,
        firedAt: 1,
      });
    } finally {
      // Restore permissions so afterEach cleanup can remove the temp dir.
      fs.chmodSync(lockedDir, 0o755);
      fs.rmSync(lockedDir, { recursive: true, force: true });
    }
    expect(entry).toBeNull();
    expect(fs.existsSync(path.join(dir, 'stubs', 's3.jsonl'))).toBe(false); // stub rolled back
    expect(readSeveranceIndex(dir)).toEqual([]); // index rolled back
  });
});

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

  it('drops a stale index entry when the stub file is missing', async () => {
    const { rehireSession } = await import('../../src/severanceManager.js');
    // Index has an entry but no stub file on disk (e.g. purged by another window).
    writeSeveranceIndex(dir, [
      {
        sessionId: 'ghost',
        projectHash: 'h',
        projectDir,
        folderName: 'p',
        displayName: 'd',
        palette: 0,
        hueShift: 0,
        firedAt: 1,
      },
    ]);
    const result = rehireSession(dir, 'ghost');
    expect(result).toBeNull();
    expect(readSeveranceIndex(dir)).toEqual([]); // stale entry dropped
  });
});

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

  it('invokes onWillWrite once, right before the index is rewritten', async () => {
    const { purgeExpired } = await import('../../src/severanceManager.js');
    const now = 1_000_000;
    const retention = 1000;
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
    seed('stale');
    writeSeveranceIndex(dir, [stale]);
    let calls = 0;
    purgeExpired(dir, now, retention, () => {
      calls++;
    });
    expect(calls).toBe(1);
  });

  it('does not invoke onWillWrite when nothing is expired', async () => {
    const { purgeExpired } = await import('../../src/severanceManager.js');
    let calls = 0;
    purgeExpired(dir, 1000, 5000, () => {
      calls++;
    });
    expect(calls).toBe(0);
  });
});
