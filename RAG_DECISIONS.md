# RAG Design Decisions

The assignment asks for exploration rather than choosing the first retrieval technique that works. The options below were evaluated against a one-day, local-first demo.

## Approaches evaluated

| Approach | Retrieval quality | Latency | Scalability | Complexity | User experience |
|---|---|---|---|---|---|
| Basic vector RAG | Good for paraphrases and conceptual questions, weaker for exact names, IDs, and numbers. | One embedding call plus vector search. | Good with a real vector index; a local scan is limited. | Low to medium. | Usually natural, but exact-detail misses can feel arbitrary. |
| Keyword search | Excellent for exact terms and identifiers, weak for synonyms and paraphrases. | Very low and works without a model. | Good with full-text indexes. | Low. | Fast and dependable for lookup, but brittle for conversational questions. |
| Hybrid vector + keyword | Covers semantic and exact-match retrieval better than either alone. | Slightly above vector-only because both scores are calculated. | Good when backed by vector and full-text indexes. | Medium. | More consistent across natural questions and precise extraction. |
| Reranking | Can improve ordering by judging query-passage relevance after broad retrieval. | Highest; adds another model call or reranker pass. | Expensive as candidate counts grow. | Medium to high. | Better difficult-query quality, but local-model delays are noticeable. |
| Metadata-aware RAG | Constrains or boosts by document, page, slide, sheet, and conversational reference. Particularly useful for comparisons. | Small filtering/scoring overhead. | Good when metadata columns are indexed. | Medium. | Clearer citations and fewer answers from the wrong file. |

## What worked and what was challenging

### Basic vector RAG

Embeddings made differently worded questions match relevant prose. However, cosine similarity alone was not consistently strong for spreadsheet values, product codes, dates, and filenames. It also needs a running embedding model during ingestion and query time.

### Keyword search

Keyword overlap was simple, fast, explainable, and a valuable offline fallback. It performed well for exact budget labels and named entities. It missed passages that expressed the same idea with different vocabulary.

### Hybrid retrieval

Combining normalized cosine similarity with keyword coverage produced the most balanced behavior for mixed document types. The demo uses 70% vector and 30% keyword scoring. These weights are understandable defaults, not claimed universal optima; production tuning would use an evaluation dataset.

### Reranking

A cross-encoder or LLM reranker could improve ambiguous queries after retrieving a larger candidate set. It was not selected for the minimum demo because another local inference noticeably increases latency and memory use. The natural extension is: retrieve 15 hybrid candidates, rerank them, and send the best six to the Document Agent.

### Metadata-aware retrieval

Preserving source locations made document references useful rather than decorative. Alias resolution narrows retrieval to “the first file” or “that PDF.” Comparison queries retrieve across each selected document instead of allowing the highest-scoring document to dominate.

## Final decision

The demo uses **metadata-aware hybrid RAG** because it balances accuracy and simplicity:

1. Mastra recursively chunks text while ingestion preserves page, slide, sheet, or section boundaries.
2. Ollama `nomic-embed-text` generates local embeddings.
3. SQLite stores chunk text, metadata, and embedding arrays.
4. Query-time scoring combines 70% vector similarity and 30% keyword coverage.
5. Resolved document and location metadata add small boosts or filters.
6. The top six chunks ground the Document Agent and become structured citations.
7. If embeddings fail, keyword-only retrieval keeps the demo usable and reports degraded mode.

For the expected small collection, an in-process vector scan keeps setup transparent and avoids Docker. At larger scale, keep the same chunk metadata and scoring policy but move vectors to LibSQL Vector, pgvector, Qdrant, or another indexed store and add a reranker only if evaluation data justifies its latency.
