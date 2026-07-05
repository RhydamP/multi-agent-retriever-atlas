import { describe, expect, it } from 'vitest';
import { fallbackRoute } from './agents';

describe('orchestrator fallback routing', () => {
  it('routes document-based content through document and writer agents', () => {
    const route = fallbackRoute('Write a professional LinkedIn post from the first document');
    expect(route.intents).toContain('document');
    expect(route.intents).toContain('writing');
    expect(route.writing?.format).toBe('linkedin post');
  });

  it('routes sourced current questions to research', () => {
    expect(fallbackRoute('Research the latest changes and find sources').intents).toContain('research');
  });
});
