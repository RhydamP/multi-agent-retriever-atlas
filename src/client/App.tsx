import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import type { ChatResponse, Citation, DocumentRecord, HealthResponse, ResponseWarning, RouteDecision } from '../shared/types';

interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  citations?: Citation[];
  route?: RouteDecision;
  degraded?: boolean;
  warnings?: ResponseWarning[];
  debugTraceId?: string;
}

function getSessionId(): string {
  const existing = localStorage.getItem('atlas-session-id');
  if (existing) return existing;
  const created = crypto.randomUUID();
  localStorage.setItem('atlas-session-id', created);
  return created;
}

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `Request failed with HTTP ${response.status}`);
  return body;
}

function FileIcon({ type }: { type: string }) {
  const label = type.replace('.', '').toUpperCase();
  return <span className={`file-icon file-${label.toLowerCase()}`}>{label}</span>;
}

function CitationList({ citations }: { citations: Citation[] }) {
  if (!citations.length) return null;
  return (
    <div className="citations">
      <p className="eyebrow">Sources & references</p>
      <div className="citation-grid">
        {citations.map((citation, index) => {
          const content = (
            <>
              <span className="citation-number">{citation.type === 'web' ? index + 1 : citation.type === 'document' ? 'DOC' : 'MEM'}</span>
              <span className="citation-copy">
                <strong>{citation.title}</strong>
                <small>
                  {citation.location ? `${citation.location} · chunk ${citation.chunkIndex}` : citation.url ? new URL(citation.url).hostname : 'Earlier conversation'}
                </small>
                {citation.excerpt && <span>{citation.excerpt}</span>}
              </span>
            </>
          );
          return citation.url ? (
            <a className="citation-card" href={citation.url} target="_blank" rel="noreferrer" key={`${citation.url}-${index}`}>{content}</a>
          ) : (
            <div className="citation-card" key={`${citation.title}-${index}`}>{content}</div>
          );
        })}
      </div>
    </div>
  );
}

export function App() {
  const sessionId = useMemo(getSessionId, []);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([
    {
      id: crypto.randomUUID(),
      role: 'assistant',
      text: 'Hello — I can research with sources, analyze your documents, or turn either into polished content. Upload a file or ask me something to begin.',
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingDocumentId, setDeletingDocumentId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const chatEnd = useRef<HTMLDivElement>(null);

  async function refreshDocuments() {
    const result = await api<{ documents: DocumentRecord[] }>(`/api/documents?sessionId=${encodeURIComponent(sessionId)}`);
    setDocuments(result.documents);
  }

  useEffect(() => {
    void Promise.all([
      refreshDocuments(),
      api<HealthResponse>('/api/health').then(setHealth),
    ]).catch((reason: Error) => setError(reason.message));
  }, [sessionId]);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, busy]);

  async function uploadFiles(files: FileList | File[]) {
    if (!files.length) return;
    setUploading(true);
    setError('');
    const form = new FormData();
    form.append('sessionId', sessionId);
    Array.from(files).forEach((file) => form.append('files', file));
    try {
      const result = await api<{ documents: DocumentRecord[]; warnings: string[] }>('/api/upload', { method: 'POST', body: form });
      await refreshDocuments();
      const summaries = result.documents.map((doc) => `### ${doc.fileName}\n${doc.summary}`).join('\n\n');
      const warnings = result.warnings.length ? `\n\n> ${result.warnings.join(' ')}` : '';
      setMessages((current) => [...current, {
        id: crypto.randomUUID(),
        role: 'assistant',
        text: `Uploaded and indexed ${result.documents.length} document${result.documents.length === 1 ? '' : 's'}.\n\n${summaries}${warnings}`,
      }]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Upload failed.');
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const message = input.trim();
    if (!message || busy) return;
    setInput('');
    setError('');
    setBusy(true);
    setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'user', text: message }]);
    try {
      const result = await api<ChatResponse>('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, message }),
      });
      setMessages((current) => [...current, {
        id: crypto.randomUUID(),
        role: 'assistant',
        text: result.answer,
        citations: result.citations,
        route: result.route,
        degraded: result.degraded,
        warnings: result.warnings,
        debugTraceId: result.debugTraceId,
      }]);
    } catch (reason) {
      const messageText = reason instanceof Error ? reason.message : 'Chat request failed.';
      setError(messageText);
      setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'assistant', text: `I couldn't complete that request: ${messageText}` }]);
    } finally {
      setBusy(false);
    }
  }

  async function removeDocument(document: DocumentRecord) {
    if (!window.confirm(`Delete “${document.fileName}” and its indexed content?`)) return;
    setDeletingDocumentId(document.id);
    setError('');
    try {
      await api(`/api/documents/${encodeURIComponent(document.id)}?sessionId=${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
      await refreshDocuments();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Document deletion failed.');
    } finally {
      setDeletingDocumentId(null);
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div><strong>Atlas</strong><span>Multi-Agent Assistant</span></div>
        </div>

        <section className="upload-section">
          <div className="section-heading"><span>Knowledge base</span><span>{documents.length}</span></div>
          <button
            className={`dropzone ${dragging ? 'is-dragging' : ''}`}
            onClick={() => fileInput.current?.click()}
            onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => { event.preventDefault(); setDragging(false); void uploadFiles(event.dataTransfer.files); }}
            disabled={uploading}
          >
            <span className="upload-glyph">↑</span>
            <strong>{uploading ? 'Reading documents…' : 'Upload documents'}</strong>
            <small>PDF, DOCX, PPTX, XLSX, TXT, MD</small>
          </button>
          <input ref={fileInput} hidden type="file" multiple accept=".pdf,.docx,.pptx,.xlsx,.txt,.md" onChange={(event) => event.target.files && void uploadFiles(event.target.files)} />
        </section>

        <div className="document-list">
          {documents.map((document) => (
            <div className="document-row" key={document.id} title={document.summary}>
              <FileIcon type={document.fileType} />
              <div><strong>{document.fileName}</strong><span>{document.chunkCount} chunks · {document.embeddingStatus}</span></div>
              <button
                className="delete-document"
                type="button"
                disabled={deletingDocumentId === document.id}
                onClick={() => void removeDocument(document)}
                aria-label={`Delete ${document.fileName}`}
              >{deletingDocumentId === document.id ? '…' : 'Delete'}</button>
            </div>
          ))}
          {!documents.length && <p className="empty-state">Uploaded files will appear here and stay local.</p>}
        </div>

        <div className="agent-stack">
          <p className="eyebrow">Agent team</p>
          {['Orchestrator', 'Research', 'Document', 'Writer'].map((name, index) => (
            <div key={name}><span className={`agent-dot agent-${index}`} />{name}<small>{index === 0 ? 'Routes & remembers' : index === 1 ? 'Web evidence' : index === 2 ? 'RAG analysis' : 'Content studio'}</small></div>
          ))}
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div><p className="eyebrow">LOCAL WORKSPACE</p><h1>Ask, analyze, create.</h1></div>
          <div className={`health-pill ${health?.llmAvailable ? 'online' : 'offline'}`}>
            <span />{health?.llmAvailable ? `${health.provider} · ${health.model}` : 'Model offline'}
          </div>
        </header>

        {health && !health.llmAvailable && (
          <div className="setup-banner">
            <strong>{health.provider === 'ollama' ? 'Ollama needs a quick hello.' : `${health.provider} is not configured.`}</strong>
            <span>{health.provider === 'ollama' ? <>Run <code>ollama pull {health.model}</code> and <code>ollama pull {health.embeddingModel}</code>, then refresh.</> : health.notes.join(' ')}</span>
          </div>
        )}
        {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError('')}>×</button></div>}

        <div className="chat-scroll">
          <div className="messages">
            {messages.map((message) => (
              <article className={`message ${message.role}`} key={message.id}>
                <div className="avatar">{message.role === 'assistant' ? 'A' : 'You'}</div>
                <div className="message-body">
                  {message.route && (
                    <div className="route-row">
                      {message.route.intents.map((intent) => <span key={intent}>{intent}</span>)}
                      {message.warnings?.map((warning) => (
                        <span className={`degraded degraded-${warning.code}`} title={warning.message} key={`${warning.code}-${warning.message}`}>
                          {warning.code === 'embedding_failure' ? 'Keyword fallback' : warning.code === 'model_timeout' ? 'Model timeout' : warning.code === 'model_empty' ? 'Empty model output' : warning.code === 'extraction_warning' ? 'Extraction warning' : 'Degraded response'}
                        </span>
                      ))}
                      {message.debugTraceId && <span title={message.debugTraceId}>trace {message.debugTraceId.slice(0, 8)}</span>}
                    </div>
                  )}
                  <ReactMarkdown>{message.text}</ReactMarkdown>
                  {message.citations && <CitationList citations={message.citations} />}
                </div>
              </article>
            ))}
            {busy && (
              <article className="message assistant">
                <div className="avatar">A</div>
                <div className="thinking"><span /><span /><span /> Coordinating agents</div>
              </article>
            )}
            <div ref={chatEnd} />
          </div>
        </div>

        <div className="composer-wrap">
          <form className="composer" onSubmit={submit}>
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder="Ask a research question, question a document, or request content…"
              rows={1}
              disabled={busy}
            />
            <button type="submit" disabled={busy || !input.trim()} aria-label="Send message">→</button>
          </form>
          <p>Local-first demo · Sources and document locations appear beneath answers</p>
        </div>
      </main>
    </div>
  );
}
