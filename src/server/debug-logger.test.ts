import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { config } from './config';
import { debugLog, withDebugTrace } from './debug-logger';

describe('full debug logger', () => {
  it('correlates complete prompt logs while redacting secrets and embedding arrays', async () => {
    const traceId = randomUUID();
    await withDebugTrace(
      { traceId, sessionId: 'logger-test', userPrompt: 'complete test prompt' },
      () => debugLog('test', 'prompt-to-answer', {
        completePrompt: 'complete test prompt',
        completeAnswer: 'complete test answer',
        apiKey: 'must-not-be-written',
        embedding: [0.1, 0.2, 0.3],
      }),
    );

    const records = (await readFile(config.debugLogFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as any);
    const record = records.find((candidate) => candidate.traceId === traceId);
    expect(record.data.completePrompt).toBe('complete test prompt');
    expect(record.data.completeAnswer).toBe('complete test answer');
    expect(record.data.apiKey).toBe('[redacted]');
    expect(record.data.embedding).toBe('[omitted 3 dimensions]');
  });
});
