import { Mastra } from '@mastra/core/mastra';
import { documentAgent, orchestratorAgent, researchAgent, writerAgent } from './agents';
import { mastraStorage } from './memory';

// Four concrete Mastra agents are registered here. The API controller deliberately
// executes the typed route so the demo remains predictable on a small local model.
export const mastra = new Mastra({
  storage: mastraStorage,
  agents: {
    orchestratorAgent,
    researchAgent,
    documentAgent,
    writerAgent,
  },
});
