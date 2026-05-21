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

  it('returns null when the first user prompt has no uuid', () => {
    const noUuid = { type: 'user', message: { role: 'user', content: 'hi' } };
    expect(compactTranscript([line(noUuid), line(lastAssistant)])).toBeNull();
  });

  it('picks the last assistant text in a multi-turn transcript', () => {
    const firstReply = {
      type: 'assistant',
      uuid: 'ar1',
      parentUuid: 'u1',
      sessionId: 's1',
      message: { role: 'assistant', content: [{ type: 'text', text: 'first reply' }] },
    };
    const secondUser = {
      type: 'user',
      uuid: 'u3',
      parentUuid: 'ar1',
      sessionId: 's1',
      message: { role: 'user', content: 'do more' },
    };
    const out = compactTranscript([
      line(firstUser),
      line(firstReply),
      line(secondUser),
      line(lastAssistant),
    ]);
    const a = JSON.parse(out![1]);
    expect(a.message.content[0].text).toContain('Login page is done.');
    expect(a.message.content[0].text).not.toContain('first reply');
  });

  it('returns null for empty input', () => {
    expect(compactTranscript([])).toBeNull();
  });

  it('treats a user record that only carries tool_result as not a prompt', () => {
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
