import * as cheerio from 'cheerio';
import { config } from '../config';
import type { SearchSource } from '../domain';
import { debugError, debugLog } from '../debug-logger';

const userAgent = 'Mozilla/5.0 (compatible; LocalMastraDemo/1.0; +http://localhost)';

export function authorityScore(url: string, rank: number): number {
  try {
    const parsed = new URL(url);
    let score = Math.max(0, 1 - rank * 0.08);
    if (parsed.protocol === 'https:') score += 0.08;
    if (/\.(gov|edu)(\.[a-z]{2})?$/i.test(parsed.hostname) || /\.ac\.[a-z]{2}$/i.test(parsed.hostname)) score += 0.25;
    if (/wikipedia\.org$|who\.int$|un\.org$|worldbank\.org$|oecd\.org$/i.test(parsed.hostname)) score += 0.12;
    return score;
  } catch {
    return 0;
  }
}

function unwrapDuckDuckGoUrl(href: string): string {
  try {
    const parsed = new URL(href, 'https://html.duckduckgo.com');
    return parsed.searchParams.get('uddg') ?? parsed.href;
  } catch {
    return href;
  }
}

async function fetchReadableContent(url: string): Promise<string> {
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(7_000),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return '';
    const html = (await response.text()).slice(0, 750_000);
    const $ = cheerio.load(html);
    $('script, style, nav, footer, header, form, aside, noscript, svg').remove();
    const paragraphs = $('main p, article p, [role="main"] p, body p')
      .map((_, element) => $(element).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter((text) => text.length > 50);
    return [...new Set(paragraphs)].join('\n').slice(0, 2_000);
  } catch (error) {
    await debugError('web-search.fetch', 'page-fetch-failed', error, { url });
    return '';
  }
}

async function searchDuckDuckGo(query: string): Promise<SearchSource[]> {
  await debugLog('web-search', 'duckduckgo-request', { query });
  const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { 'user-agent': userAgent, accept: 'text/html' },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`DuckDuckGo search failed with HTTP ${response.status}.`);
  const $ = cheerio.load(await response.text());
  const raw: Array<Omit<SearchSource, 'content' | 'authorityScore'>> = [];
  $('.result').each((_, element) => {
    if (raw.length >= 8) return;
    const link = $(element).find('.result__a').first();
    const title = link.text().replace(/\s+/g, ' ').trim();
    const url = unwrapDuckDuckGoUrl(link.attr('href') ?? '');
    const snippet = $(element).find('.result__snippet').text().replace(/\s+/g, ' ').trim();
    if (title && /^https?:\/\//.test(url)) raw.push({ title, url, snippet });
  });
  const hydrated = await Promise.all(
    raw.slice(0, 5).map(async (source, index) => ({
      ...source,
      content: await fetchReadableContent(source.url),
      authorityScore: authorityScore(source.url, index),
    })),
  );
  const ranked = hydrated.sort((a, b) => b.authorityScore - a.authorityScore).slice(0, 5);
  await debugLog('web-search', 'duckduckgo-response', { query, sources: ranked });
  return ranked;
}

async function searchTavily(query: string): Promise<SearchSource[]> {
  await debugLog('web-search', 'tavily-request', { query });
  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ api_key: config.tavilyApiKey, query, search_depth: 'advanced', max_results: 5, include_raw_content: true }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Tavily search failed with HTTP ${response.status}.`);
  const body = (await response.json()) as {
    results?: Array<{ title: string; url: string; content?: string; raw_content?: string }>;
  };
  const sources = (body.results ?? []).map((result, index) => ({
    title: result.title,
    url: result.url,
    snippet: result.content ?? '',
    content: (result.raw_content ?? result.content ?? '').slice(0, 2_000),
    authorityScore: authorityScore(result.url, index),
  }));
  await debugLog('web-search', 'tavily-response', { query, sources });
  return sources;
}

export async function searchWeb(query: string): Promise<SearchSource[]> {
  const provider = config.tavilyApiKey ? 'tavily' : 'duckduckgo';
  await debugLog('web-search', 'provider-selected', { query, provider });
  return config.tavilyApiKey ? searchTavily(query) : searchDuckDuckGo(query);
}
