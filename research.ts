import { extractPassages } from "./evidence.ts";
import { exaRequest, exaResponse, type WebInput } from "./exa.ts";

const maxReply = 4096;
const maxResponseBytes = 1024 * 1024;
const pageLifetimeMs = 120_000;
const oneLine = (s: string) => s.replace(/\s+/gu, " ").trim();
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function ollamaOrigin(value = "http://127.0.0.1:11434"): string {
  const u = new URL(value);
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ||
      u.username || u.password || u.pathname !== "/" || u.search || u.hash) {
    throw new Error("The test fixture must use an HTTP loopback origin.");
  }
  return u.origin;
}

// Only send public web addresses to the search service. The extension never
// opens the supplied URL itself, including when Ollama returns a redirect.
function webAddress(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 2048 || /[\s\\\p{Cc}]/u.test(value)) return;
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return;
  const u = new URL(value);
  const host = u.hostname.replace(/\.$/, "");
  if (u.username || u.password || u.href.length > 2048 || !host.includes(".") ||
      /^[\d.]+$/.test(host) || /(?:^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host)) return;
  return u;
}

function deduplicationKey(address: URL): string {
  const u = new URL(address);
  u.hash = "";
  for (const key of [...u.searchParams.keys()]) {
    if (/^(utm_.*|gclid|fbclid)$/i.test(key)) u.searchParams.delete(key);
  }
  return u.href;
}

function compact(value: unknown, size: number): string {
  if (typeof value !== "string") return "";
  const text = oneLine(value);
  const chars = Array.from(text);
  return chars.length <= size ? text : chars.slice(0, size - 1).join("").trimEnd() + "…";
}

function requiredText(text: string, name: string): string {
  if (typeof text !== "string" || !text.trim() || text.length > 512) {
    throw new Error(name + " must be 1 to 512 characters.");
  }
  return oneLine(text);
}

function httpFailure(status: number, service: string): Error {
  if (service === "Ollama") {
    if (status === 401 || status === 403) return new Error("Ollama web access denied. Check ollama signin and cloud access.");
    if (status === 404) return new Error("Ollama web endpoint unavailable. Check your Ollama version and web access.");
  }
  if (status === 429) return new Error(service + " web rate limit reached. Try again later.");
  return new Error(service + " web request failed (HTTP " + status + ").");
}

// Bound decoded bytes even when the server omits Content-Length.
async function readResponse(response: Response, service: string): Promise<string> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw response.ok ? new Error("Invalid empty " + service + " response.") : httpFailure(response.status, service);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponseBytes) {
        await reader.cancel();
        throw new Error(service + " web response too large. Try a narrower source.");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  return text + decoder.decode();
}

type SearchHit = { title: string; url: string; snippet: string };
type Evidence = { title: string; url: string; excerpts: string[]; note?: string };
type Page = { url: string; title: string; content: string; expires: number; partial: boolean };
type Options = {
  fixtureOrigin?: string;
  provider?: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
};

export function createResearch(options: Options = {}) {
  const base = ollamaOrigin(options.fixtureOrigin);
  const exaEndpoint = options.fixtureOrigin ? base + "/mcp" : "https://mcp.exa.ai/mcp";
  const provider = options.provider ?? "ollama";
  if (provider !== "ollama" && provider !== "exa") {
    throw new Error("FATHOM_WEB_PROVIDER must be ollama or exa.");
  }
  const service = provider === "exa" ? "Exa" : "Ollama";
  const request = options.fetch ?? fetch;
  let lastPage: Page | undefined;
  let expiry: NodeJS.Timeout | undefined;

  function clear() {
    clearTimeout(expiry);
    lastPage = undefined;
  }

  async function post(data: WebInput, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    const deadline = AbortSignal.timeout(options.timeoutMs ?? 25_000);
    const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const path = "query" in data ? "web_search" : "web_fetch";
    const endpoint = provider === "exa" ? exaEndpoint : base + "/api/experimental/" + path;
    try {
      const response = await request(endpoint, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify(provider === "exa" ? exaRequest(data) : data),
        signal: active,
      });
      const text = await readResponse(response, service);
      // A response can already be buffered when the user cancels in Pi.
      active.throwIfAborted();
      if (provider === "exa") return exaResponse(data, text);
      return JSON.parse(text);
    } catch (e) {
      signal?.throwIfAborted();
      if (deadline.aborted) throw new Error(service + " web request timed out.");
      if (e instanceof SyntaxError) throw new Error("Invalid JSON from " + service + " web service.");
      if (e instanceof TypeError) throw new Error("Cannot reach the " + service + " web service.");
      throw e;
    }
  }

  async function searchUrls(query: string, topK = 5, signal?: AbortSignal) {
    if (!Number.isInteger(topK) || topK < 1 || topK > 10) {
      throw new Error("top_k must be an integer from 1 to 10.");
    }
    const data = await post({
      query: requiredText(query, "query"), max_results: topK,
    }, signal);
    if (!record(data) || !Array.isArray(data.results)) throw new Error("Invalid " + service + " search response.");
    const results: SearchHit[] = [];
    const seen = new Set<string>();
    for (const item of data.results) {
      if (!record(item)) continue;
      const address = webAddress(item.url);
      if (!address) continue;
      const key = deduplicationKey(address);
      if (seen.has(key)) continue;
      const hit = {
        title: compact(item.title, 96) || address.hostname,
        url: address.href,
        snippet: compact(item.content, 180),
      };
      if (JSON.stringify({ results: [...results, hit] }).length > maxReply) continue;
      results.push(hit);
      seen.add(key);
      if (results.length === topK) break;
    }
    return { results };
  }

  async function queryUrl(url: string, goal: string, signal?: AbortSignal): Promise<Evidence> {
    signal?.throwIfAborted();
    const address = webAddress(url);
    if (!address) throw new Error("Use a public HTTP(S) URL with a domain name and no credentials.");
    const target = requiredText(goal, "goal");
    let page = lastPage;
    if (!page || page.url !== address.href || page.expires <= Date.now()) {
      const data = await post({ url: address.href }, signal);
      signal?.throwIfAborted();
      if (!record(data) || typeof data.content !== "string") throw new Error("Invalid " + service + " page response.");
      if (!data.content.trim()) throw new Error("No readable text on this page. Try a different source.");
      page = {
        url: address.href,
        title: compact(data.title, 96) || address.hostname,
        content: data.content,
        partial: data.partial === true,
        expires: Date.now() + pageLifetimeMs,
      };
      clear();
      lastPage = page;
      expiry = setTimeout(clear, pageLifetimeMs).unref();
    }
    const reply: Evidence = { title: page.title, url: page.url, excerpts: [] };
    if (page.partial) reply.note = "Partial page. The provider truncated the text.";
    for (const excerpt of extractPassages(page.content, target)) {
      reply.excerpts.push(excerpt);
      if (JSON.stringify(reply).length > maxReply) reply.excerpts.pop();
    }
    if (!reply.excerpts.length) {
      reply.note = (reply.note ? reply.note + " " : "") + "No matching excerpts. Try different terms or another source.";
    }
    return reply;
  }

  return { searchUrls, queryUrl, clear };
}
