import { describe, expect, it } from 'vitest';
import { resolveEmbeddingModel, resolveGenerationModel } from './config';

describe('provider-specific model resolution', () => {
  const env = {
    LLM_MODEL: 'generic', OPENAI_MODEL: 'openai-model', GEMINI_MODEL: 'gemini-model', XAI_MODEL: 'grok-model',
    EMBEDDING_MODEL: 'generic-embedding', OPENAI_EMBEDDING_MODEL: 'openai-embedding', GEMINI_EMBEDDING_MODEL: 'gemini-embedding',
  } as NodeJS.ProcessEnv;

  it.each([
    ['ollama', 'generic'], ['openai', 'openai-model'], ['gemini', 'gemini-model'], ['xai', 'grok-model'], ['grok', 'grok-model'],
  ])('resolves %s generation models', (provider, expected) => {
    expect(resolveGenerationModel(provider, env)).toBe(expected);
  });

  it('keeps embedding resolution independent from generation', () => {
    expect(resolveEmbeddingModel('ollama', env)).toBe('generic-embedding');
    expect(resolveEmbeddingModel('openai', env)).toBe('openai-embedding');
    expect(resolveEmbeddingModel('gemini', env)).toBe('gemini-embedding');
  });
});
