# Assignment Explanation

## Architecture and agent responsibilities

Atlas uses four real Mastra `Agent` instances registered on one `Mastra` application:

| Agent | Responsibility |
|---|---|
| Orchestrator | Classifies intent, resolves conversational context, coordinates routes, synthesizes the final response, and owns recent-chat memory. |
| Research | Answers from supplied web evidence, preserves numbered citations, and declines unsupported conclusions. |
| Document | Answers, summarizes, compares, and extracts details only from retrieved chunks. |
| Writer | Produces requested content using the specified format, tone, length, and grounded factual brief. |

The routing decision is structured JSON containing `intents`, `documentReferences`, `researchQuery`, and writing requirements. A deterministic keyword classifier is used only if the local model does not return valid structured output.

Explicit application-level execution is intentional. Fully autonomous tool delegation is attractive, but small local models can choose the wrong tool or stop early. Typed routing preserves a visible multi-agent design while making a one-day demo repeatable.

## Collaboration flows

```text
Research question       search → Research → Orchestrator
Document question       retrieve → Document → Orchestrator
Writing request         Writer → Orchestrator
Document-based writing  retrieve → Document brief → Writer → Orchestrator
Research-based writing  search → Research brief → Writer → Orchestrator
Mixed factual request   Research + Document → Orchestrator synthesis
```

Specialists receive only the context they need. Research sees extracted web evidence; Document sees selected chunks; Writer sees the user’s writing requirements and any factual brief. The final API response includes both the answer and structured citation objects for the UI.

## Document ingestion and RAG

Each extractor emits sections with location metadata:

- PDF: page number via PDF.js.
- PowerPoint: slide number from the OOXML package.
- Excel: sheet name via ExcelJS.
- Word: document-level text via Mammoth; page numbers are not reliably represented in DOCX.
- Text/Markdown: document section.

Mastra `MDocument` recursively chunks each section with overlap. Every stored chunk contains:

```text
documentId, fileName, fileType, page/slide/sheet,
chunkIndex, text, embedding
```

Retrieval scans the demo-sized local collection and calculates:

```text
0.70 × normalized cosine similarity
+ 0.30 × query keyword coverage
+ document/location metadata boosts
```

The top six chunks are supplied to the Document Agent. Comparisons select chunks round-robin across requested documents so one document cannot crowd out the other. If embeddings are unavailable, keyword retrieval still works and the UI reports degraded mode.

The deliberate comparison of alternative RAG designs is in [RAG_DECISIONS.md](./RAG_DECISIONS.md).

## Memory design

Memory is split into three clear layers rather than putting every old message into every prompt.

### Short-term conversation memory

Mastra `Memory` backed by local `LibSQLStore` retains the latest eight messages for the session thread. The browser keeps a stable `sessionId` in local storage, so a refresh continues the same logical conversation.

### Long-term conversation memory

After meaningful research, document, writing, or explicit preference turns, the backend stores:

- Topic.
- Compact user/assistant summary.
- Related document IDs.
- Timestamp.
- Embedding when available.

The next request retrieves the three most relevant summaries with the same hybrid semantic/keyword idea. This lets a late prompt such as “what did we say about that PDF?” recover relevant older discussion without injecting every historical message.

### Document memory

Documents have a stored summary and aliases such as:

- Original filename and filename stem.
- `first document`, `second file`, and similar ordinal references.
- `latest uploaded file` and `latest pdf/pptx/...`.
- Detected first-line title.
- Active document IDs from the most recent document turn.

These mappings resolve expressions such as “that document,” “the first file,” and “the marketing deck.”

## Local-first design

- Ollama is the default provider for both generation and embeddings.
- OpenAI and Gemini are optional environment-variable switches.
- SQLite-compatible local files hold all application and Mastra state.
- Uploaded files never leave the machine unless a cloud model is deliberately configured.
- DuckDuckGo provides no-key search; Tavily is an optional more stable adapter.
- There is no Docker, authentication, queue, background worker, billing, or deployment layer.

## Reliability and limitations

- Research answers are constrained to fetched evidence and expose their links, but source authority scoring is heuristic rather than a formal fact-checking system.
- DuckDuckGo HTML is suitable for a demonstration but can change or rate-limit requests.
- Vector scanning is intentionally simple and should be replaced by a vector index for large collections.
- OCR, charts/images inside documents, password-protected files, macros, and legacy `.doc/.ppt/.xls` formats are out of scope.
- Local model output quality and latency depend on Mac hardware. A larger Ollama model or optional cloud model improves synthesis without changing the architecture.

## Talking points for evaluation

1. The system has actual specialist Mastra agents, not one prompt wearing four hats.
2. Typed routing gives the Orchestrator a clear contract and makes agent collaboration observable.
3. Hybrid retrieval addresses both semantic paraphrases and exact names/numbers.
4. Metadata improves citations and multi-document comparisons.
5. The three memory layers solve different problems and avoid stale-context overload.
6. Provider, search, and embedding adapters are replaceable without changing agent responsibilities.
