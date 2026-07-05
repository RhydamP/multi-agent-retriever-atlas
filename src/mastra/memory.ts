import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { config } from '../server/config';

export const mastraStorage = new LibSQLStore({
  id: 'local-mastra-storage',
  url: config.mastraDbUrl,
});

export const conversationMemory = new Memory({
  storage: mastraStorage,
  options: {
    lastMessages: 8,
  },
});
