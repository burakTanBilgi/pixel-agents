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
