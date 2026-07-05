import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { embed, embedMany } from 'ai';
import { config } from '../server/config';

const ollama = createOpenAICompatible({
  name: 'ollama',
  baseURL: config.ollamaBaseUrl,
  apiKey: 'ollama',
  supportsStructuredOutputs: true,
});

const openai = createOpenAI({ apiKey: process.env.OPENAI_API_KEY });
const google = createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY });

export function getLanguageModel() {
  switch (config.modelProvider) {
    case 'openai':
      return openai(process.env.OPENAI_MODEL ?? config.llmModel);
    case 'gemini':
    case 'google':
      return google(process.env.GEMINI_MODEL ?? config.llmModel);
    default:
      return ollama(config.llmModel);
  }
}

export function getEmbeddingModel() {
  switch (config.embeddingProvider) {
    case 'openai':
      return openai.textEmbeddingModel(process.env.OPENAI_EMBEDDING_MODEL ?? config.embeddingModel);
    case 'gemini':
    case 'google':
      return google.textEmbeddingModel(process.env.GEMINI_EMBEDDING_MODEL ?? config.embeddingModel);
    default:
      return ollama.embeddingModel(config.embeddingModel);
  }
}

export async function embedTexts(values: string[]): Promise<number[][]> {
  if (!values.length) return [];
  const result = await embedMany({ model: getEmbeddingModel(), values, maxRetries: 1 });
  return result.embeddings;
}

export async function embedText(value: string): Promise<number[]> {
  const result = await embed({ model: getEmbeddingModel(), value, maxRetries: 1 });
  return result.embedding;
}

async function ollamaHasModel(model: string): Promise<boolean> {
  const apiRoot = config.ollamaBaseUrl.replace(/\/v1$/, '');
  const response = await fetch(`${apiRoot}/api/tags`, { signal: AbortSignal.timeout(2_500) });
  if (!response.ok) return false;
  const body = (await response.json()) as { models?: Array<{ name: string; model?: string }> };
  const wanted = model.replace(/:latest$/, '');
  return Boolean(
    body.models?.some(({ name, model: fullName }) =>
      [name, fullName].filter(Boolean).some((candidate) => candidate!.replace(/:latest$/, '') === wanted),
    ),
  );
}

export async function providerHealth(): Promise<{ llm: boolean; embedding: boolean; notes: string[] }> {
  const notes: string[] = [];
  let llm = false;
  let embedding = false;

  if (config.modelProvider === 'ollama') {
    try {
      llm = await ollamaHasModel(config.llmModel);
      if (!llm) notes.push(`Ollama model ${config.llmModel} is not available.`);
    } catch {
      notes.push('Ollama is not reachable. Start Ollama before chatting.');
    }
  } else {
    llm = config.modelProvider === 'openai' ? Boolean(process.env.OPENAI_API_KEY) : Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY);
    if (!llm) notes.push(`Missing API key for ${config.modelProvider}.`);
  }

  if (config.embeddingProvider === 'ollama') {
    try {
      embedding = await ollamaHasModel(config.embeddingModel);
      if (!embedding) notes.push(`Embedding model ${config.embeddingModel} is not available; keyword retrieval will still work.`);
    } catch {
      notes.push('Local embeddings are unavailable; keyword retrieval will still work.');
    }
  } else {
    embedding = config.embeddingProvider === 'openai' ? Boolean(process.env.OPENAI_API_KEY) : Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY);
  }

  return { llm, embedding, notes };
}
