# Atlas — Local Multi-Agent AI Assistant

Atlas is a one-day assignment demo built with Mastra and TypeScript. It researches the web with citations, analyzes uploaded documents with metadata-aware hybrid RAG, creates written content, and remembers earlier discussion across turns.

## What it demonstrates

- Four Mastra agents with explicit responsibilities: Orchestrator, Research, Document, and Writer.
- Typed intent routing followed by deterministic specialist hand-offs.
- PDF, DOCX, PPTX, XLSX, TXT, and Markdown extraction.
- Local Ollama generation and embeddings by default—no paid API is required.
- Persistent short-term Mastra memory plus searchable long-term summaries.
- Web and document citations in both API responses and the React UI.

## Prerequisites

- macOS with Node.js **22.13 or newer**. Current Mastra releases do not run on Node 20.
- Ollama for the default free/local setup.

Using `nvm` and Homebrew:

```bash
nvm install 22
nvm use 22
brew install ollama
brew services start ollama
ollama pull qwen3:4b
ollama pull nomic-embed-text
```

You may also start Ollama manually with `ollama serve`.

## Run locally

```bash
cp .env.example .env
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The API runs on port 4111 and Vite proxies `/api` to it.

Useful checks:

```bash
npm run typecheck
npm test
npm run build
npm start
```

`npm start` serves the built React app and API from [http://localhost:4111](http://localhost:4111).

## Configuration

The default `.env.example` uses:

```dotenv
MODEL_PROVIDER=ollama
LLM_MODEL=qwen3:4b
EMBEDDING_PROVIDER=ollama
EMBEDDING_MODEL=nomic-embed-text
OLLAMA_BASE_URL=http://127.0.0.1:11434/v1
```

To switch generation to OpenAI:

```dotenv
MODEL_PROVIDER=openai
OPENAI_API_KEY=...
OPENAI_MODEL=gpt-4o-mini
```

To switch generation to Gemini:

```dotenv
MODEL_PROVIDER=gemini
GOOGLE_GENERATIVE_AI_API_KEY=...
GEMINI_MODEL=gemini-2.5-flash
```

To use xAI's OpenAI-compatible API (both `xai` and `grok` are accepted):

```dotenv
MODEL_PROVIDER=xai
XAI_API_KEY=...
XAI_MODEL=grok-4.3
XAI_BASE_URL=https://api.x.ai/v1
EMBEDDING_PROVIDER=ollama
EMBEDDING_MODEL=nomic-embed-text
```

Generation and embeddings are configured independently, so cloud generation can still use local Ollama embeddings. Set `EMBEDDING_PROVIDER=openai` or `gemini` only when desired.

Web research uses DuckDuckGo HTML search without a key. If `TAVILY_API_KEY` is present, the backend automatically uses Tavily instead.

## Architecture

```text
React/Vite UI
     │  /api/chat, /api/upload
     ▼
Express API ──► Orchestrator Agent (typed intent + final response + Mastra memory)
                    │
          ┌─────────┼─────────┐
          ▼         ▼         ▼
      Research   Document    Writer
        Agent      Agent      Agent
          │          │         ▲
    web evidence  hybrid RAG ──┘
                    │
       SQLite documents, chunks,
       aliases, and long-term memory
```

The Orchestrator first returns structured routing JSON. Application code then executes that route predictably. For document- or research-based writing, the evidence agent produces a grounded brief before the Writer Agent runs. The Orchestrator produces the user-facing response and persists its recent conversation in Mastra Memory.

Local data is written to:

- `data/app.db`: documents, chunks, aliases, and compact long-term memories.
- `data/mastra.db`: Mastra conversation history.
- `data/uploads/`: original uploaded files with UUID-safe names.

These files are ignored by Git.

## API

- `POST /api/chat` — `{ "sessionId": "...", "message": "..." }`
- `POST /api/upload` — multipart fields `sessionId` and one or more `files`
- `GET /api/documents?sessionId=...`
- `DELETE /api/documents/:documentId?sessionId=...`
- `GET /api/memory?sessionId=...`
- `GET /api/health`

## Full debugging traces

Full prompt-to-answer tracing is enabled locally by default. Each `/api/chat` response includes a `debugTraceId` field and an `x-debug-trace-id` header. The UI shows the first eight characters beside the route badges.

For every trace, the logger records:

- Original user prompt and session context.
- Retrieved long-term memories and resolved document references.
- Complete routing prompt, fallback, raw structured result, and validated route.
- Web search query, source URLs, snippets, and extracted page content.
- RAG scores and complete selected chunk text.
- Complete Research, Document, Writer, and final Orchestrator prompts and outputs.
- Finish reasons, token usage, citations, timing, errors, and final API response.

Logs appear in the server terminal and as one JSON object per line in `data/debug-traces.jsonl`:

```bash
tail -f data/debug-traces.jsonl
jq 'select(.traceId == "PASTE-FULL-TRACE-ID")' data/debug-traces.jsonl
```

The file can contain uploaded document text and conversation content, so it is excluded from Git. API keys, authorization values, passwords, tokens, and embedding arrays are redacted. Disable or quiet tracing with:

```dotenv
DEBUG_FULL_LOGS=false
DEBUG_LOG_CONSOLE=false
```

Uploads are limited to 25 MB per file and ten files per request. Scanned PDFs are not OCR'd.

## Suggested demo

1. Upload a marketing PDF or deck and a spreadsheet.
2. Ask: `Summarize the first document and cite the relevant pages.`
3. Ask: `Compare its budget with the spreadsheet.`
4. Ask: `Write a concise professional LinkedIn post from those findings.`
5. Ask: `Research current trends related to this topic and cite reliable sources.`
6. Several turns later ask: `What did we say about that PDF?`

Other prompts:

- `What are the key dates in the latest uploaded file?`
- `Compare both documents and identify contradictions.`
- `Draft a friendly launch email from the marketing deck.`
- `Research retrieval-augmented generation and explain it with source links.`

## Troubleshooting

- **Model offline banner:** run `ollama list`, then pull the two default models and ensure Ollama is serving on port 11434.
- **Node engine error:** run `node -v`; it must be at least 22.13.
- **Keyword fallback badge:** query embeddings were unavailable, so retrieval used lexical matching. Start the configured embedding service; re-upload documents if their stored embeddings are also degraded.
- **Model timeout badge:** an agent exceeded its response deadline; document questions return relevant extracted passages when possible.
- **Extraction warning:** the text appears corrupted. Scanned PDFs and PDFs using legacy encoded Hindi fonts may require OCR or font-to-Unicode conversion; normal Unicode Hindi is supported.
- **DuckDuckGo failure:** search scraping is a demo fallback and can be rate-limited. Add a Tavily free-tier key for a more stable search adapter.

See [ASSIGNMENT_EXPLANATION.md](./ASSIGNMENT_EXPLANATION.md) for the presentation narrative and [RAG_DECISIONS.md](./RAG_DECISIONS.md) for the evaluated retrieval approaches.
