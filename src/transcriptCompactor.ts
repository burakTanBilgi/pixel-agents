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
    if (content.length === 0) return false;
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
