import { describe, expect, it } from 'vitest';
import { fallbackRoute, normalizeRoute, tryDeterministicRoute } from './agents';
import { instantChatReply } from '../server/orchestrator';

describe('orchestrator fallback routing', () => {
  it('routes document-based content through document and writer agents', () => {
    const route = fallbackRoute('Write a professional LinkedIn post from the first document');
    expect(route.intents).toContain('document');
    expect(route.intents).toContain('writing');
    expect(route.writing?.format).toBe('linkedin post');
  });

  it('routes sourced current questions to research', () => {
    const route = fallbackRoute('Research the latest changes and find sources');
    expect(route.intents).toContain('research');
    expect(route.knowledgeSource).toBe('web');
  });

  it('routes greetings immediately without invoking model classification', () => {
    expect(tryDeterministicRoute('hoi')).toMatchObject({ intents: ['chat'] });
    expect(instantChatReply('hoi')).toBe('Hello! How can I help you today?');
    expect(tryDeterministicRoute('yo')).toMatchObject({ intents: ['chat'] });
    expect(instantChatReply('yo')).toBe('Hello! How can I help you today?');
  });

  it('routes common assistant questions without invoking a model', () => {
    expect(tryDeterministicRoute('What can you do?')).toMatchObject({ intents: ['chat'] });
    expect(instantChatReply('What can you do?')).toContain('research topics');
  });

  it('does not send document questions to web research just because they say what is', () => {
    const route = tryDeterministicRoute('What is the budget in the first PDF?');
    expect(route?.intents).toContain('document');
    expect(route?.intents).not.toContain('research');
  });

  it('routes research-based writing through research and writer agents', () => {
    const route = tryDeterministicRoute('Write a blog about the latest AI trends with sources');
    expect(route?.intents).toEqual(expect.arrayContaining(['research', 'writing']));
  });

  it('does not treat latest uploaded file as a web-research request', () => {
    const route = tryDeterministicRoute('Write a LinkedIn post from the latest uploaded file');
    expect(route?.intents).toEqual(expect.arrayContaining(['document', 'writing']));
    expect(route?.intents).not.toContain('research');
  });

  it('recognizes common factual question forms as research', () => {
    expect(tryDeterministicRoute('Who founded Doon University?')?.intents).toContain('research');
    expect(tryDeterministicRoute('When was Doon University founded?')?.intents).toContain('research');
    expect(tryDeterministicRoute('Where is Doon University?')?.intents).toContain('research');
  });

  it('recognizes generate and prepare as writing requests', () => {
    expect(tryDeterministicRoute('Generate a short press release')?.intents).toContain('writing');
    expect(tryDeterministicRoute('Prepare an email from the first document')?.intents).toEqual(
      expect.arrayContaining(['document', 'writing']),
    );
  });

  it('routes explicit general research without model classification', () => {
    expect(tryDeterministicRoute('Tell me about Doon University')?.intents).toContain('research');
  });

  it('leaves ambiguous contextual follow-ups for model classification', () => {
    expect(tryDeterministicRoute('make it shorter')).toBeNull();
  });

  it('recognizes docs shorthand as an explicit document request', () => {
    const route = tryDeterministicRoute('from docs what you know', { hasDocuments: true });
    expect(route?.intents).toContain('document');
    expect(route?.intents).not.toContain('research');
    expect(route?.knowledgeSource).toBe('documents');
  });

  it('treats research report as a writing format instead of automatic web research', () => {
    const route = fallbackRoute('write a research report from the docs', { hasDocuments: true });
    expect(route.intents).toEqual(expect.arrayContaining(['document', 'writing']));
    expect(route.intents).not.toContain('research');
    expect(route.knowledgeSource).toBe('documents');
    expect(route.writing?.format).toBe('research report');
  });

  it('uses LLM classification for ambiguous knowledge references but has a document-safe fallback', () => {
    const message = 'write a research on the knowledge you have';
    expect(tryDeterministicRoute(message, { hasDocuments: true })).toBeNull();
    expect(fallbackRoute(message, { hasDocuments: true })).toMatchObject({
      intents: expect.arrayContaining(['document', 'writing']),
      knowledgeSource: 'documents',
      writing: { format: 'research report' },
    });
  });

  it('keeps explicit online research separate from a research report', () => {
    const route = fallbackRoute('Research this topic online and write a report');
    expect(route.intents).toEqual(expect.arrayContaining(['research', 'writing']));
    expect(route.knowledgeSource).toBe('web');
  });

  it('normalizes contradictory LLM routing output', () => {
    const route = normalizeRoute({
      intents: ['writing', 'chat'],
      knowledgeSource: 'documents',
      documentReferences: ['active document'],
      writing: { format: 'report' },
    });
    expect(route.intents).toEqual(expect.arrayContaining(['document', 'writing']));
    expect(route.intents).not.toContain('chat');
    expect(route.knowledgeSource).toBe('documents');
  });
});
