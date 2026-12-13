import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createResearch, ollamaOrigin } from "../research.ts";

const url = "https://example.org/reports/2024?lang=en";
const page = {
  title: "Report 2024",
  content: "The visitor count was 1,234.\n\nRevenue rose by 8 percent.",
  links: ["https://irrelevant.example/"],
};

function fixture(data: unknown) {
  const calls: { url: string; body: unknown }[] = [];
  const research = createResearch({
    fetch: async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      assert.equal(init?.method, "POST");
      assert.equal(init.redirect, "error");
      return Response.json(data);
    },
  });
  return { calls, ...research };
}

test("search preserves order and usable links, removes repeat hits and compacts snippets", async () => {
  const { calls, searchUrls } = fixture({
    results: [
      { url: "file:///etc/hosts", title: "not a web page" },
      { url, title: "  Example\n Report ", content: "Evidence   here " + "🧪 ".repeat(500) },
      { url: url + "&utm_source=mail#section", title: "repeat" },
      { url: "https://example.org/2", title: "Next" },
      { url: "https://example.org/3", title: "Extra" },
    ],
  });
  const { results } = await searchUrls("  2024   report  ", 2);
  assert.deepEqual(calls, [{
    url: "http://127.0.0.1:11434/api/experimental/web_search",
    body: { query: "2024 report", max_results: 2 },
  }]);
  assert.deepEqual(results.map(hit => hit.url), [url, "https://example.org/2"]);
  assert.equal(results[0]?.title, "Example Report");
  assert.match(results[0]!.snippet, /^Evidence here/);
  assert.ok(Array.from(results[0]!.snippet).length <= 180);
  assert.ok(results[0]!.snippet.isWellFormed());
});

test("tool outputs have a hard serialized budget and never cut a URL in half", async () => {
  const results = Array.from({ length: 10 }, (_, i) => ({
    url: "https://example.org/item-" + i + "/" + "a".repeat(750),
    title: '"'.repeat(300),
    content: "🪐".repeat(900),
  }));
  const search = await fixture({ results }).searchUrls("item", 10);
  assert.ok(search.results.length > 0);
  assert.ok(JSON.stringify(search).length <= 4096);
  for (const hit of search.results) assert.ok(results.some(raw => hit.url === raw.url));

  const evidence = await fixture({
    title: '"'.repeat(900),
    content: Array.from({ length: 3 }, (_, i) => "needle " + i + " " + '"'.repeat(580)).join("\n\n"),
  }).queryUrl(results[0]!.url, "needle");
  assert.equal(evidence.url, results[0]!.url);
  assert.ok(evidence.excerpts.length > 0);
  assert.ok(JSON.stringify(evidence).length <= 4096);
});

test("page goal stays local and repeated goals reuse the last fetch", async () => {
  const { calls, queryUrl } = fixture(page);
  const first = await queryUrl(url, "visitor count");
  const second = await queryUrl(url, "revenue");
  assert.deepEqual(calls, [{
    url: "http://127.0.0.1:11434/api/experimental/web_fetch", body: { url },
  }]);
  assert.deepEqual(first, { title: page.title, url, excerpts: ["The visitor count was 1,234."] });
  assert.deepEqual(second.excerpts, ["Revenue rose by 8 percent."]);
  const miss = await queryUrl(url, "headquarters");
  assert.deepEqual(miss.excerpts, []);
  assert.match(miss.note!, /no matching/i);
  assert.doesNotMatch(JSON.stringify(miss), /irrelevant|Revenue/);
});

test("empty searches are distinct from broken responses and defaults are compact", async () => {
  const { calls, searchUrls } = fixture({ results: [] });
  assert.deepEqual((await searchUrls("question")).results, []);
  assert.deepEqual(calls[0]?.body, { query: "question", max_results: 5 });
  await assert.rejects(fixture({ error: "sensitive upstream error" }).searchUrls("query"), /invalid/i);
  await assert.rejects(fixture({}).queryUrl(url, "revenue"), /invalid/i);
  await assert.rejects(fixture({ content: "  " }).queryUrl(url, "revenue"), /no readable/i);
});

test("reject invalid inputs and local destinations before any I/O", async () => {
  const { calls, searchUrls, queryUrl } = fixture(page);
  for (const invalid of ["file:///etc/hosts", "ftp://example.org", "https://user:pass@example.org",
    "http://localhost:8888", "http://127.1", "http://[::1]", "https://intranet.local/",
    "http://192.168.1.2/", "http://localhost./", "https://example.org/\nhttp://other.example",
    "https://example.org/" + "x".repeat(2100)]) {
    await assert.rejects(queryUrl(invalid, "goal"), /URL/);
  }
  for (const k of [0, 1.5, 11, NaN]) await assert.rejects(searchUrls("q", k), /top_k/);
  await assert.rejects(searchUrls("   "), /query/);
  await assert.rejects(queryUrl(url, " "), /goal/);
  assert.equal(calls.length, 0);
  assert.equal(ollamaOrigin("http://127.0.0.1:1234/"), "http://127.0.0.1:1234");
  assert.throws(() => ollamaOrigin("http://example.org"), /loopback/i);
});

test("failures are actionable without returning server bodies or unbounded content", async () => {
  for (const [status, expected] of [[401, /ollama signin/i], [404, /endpoint/i], [429, /rate/i],
    [502, /502/], [200, /invalid/i]] as const) {
    const { searchUrls } = createResearch({ fetch: async () => new Response("private detail", { status }) });
    await assert.rejects(searchUrls("query"), (error: Error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /private detail/);
      return true;
    });
  }
  const large = fixture({ content: "X".repeat(1_100_000) });
  await assert.rejects(large.queryUrl(url, "hello"), /too large/i);
});

test("cancellation skips the network, including a cached page", async () => {
  const { calls, queryUrl, searchUrls } = fixture(page);
  const cancelled = AbortSignal.abort();
  await assert.rejects(searchUrls("query", 1, cancelled), { name: "AbortError" });
  await queryUrl(url, "revenue");
  await assert.rejects(queryUrl(url, "revenue", cancelled), { name: "AbortError" });
  assert.equal(calls.length, 1);
});

test("cancellation during body delivery never commits incomplete evidence to the cache", async () => {
  const controller = new AbortController();
  let reads = 0;
  const research = createResearch({ fetch: async () => {
    if (++reads !== 1) return Response.json(page);
    return new Response(new ReadableStream({
      pull(stream) {
        stream.enqueue(new TextEncoder().encode(JSON.stringify({ content: "Revenue fell." })));
        controller.abort();
        stream.close();
      },
    }));
  } });
  await assert.rejects(research.queryUrl(url, "revenue", controller.signal), { name: "AbortError" });
  assert.deepEqual((await research.queryUrl(url, "revenue")).excerpts, ["Revenue rose by 8 percent."]);
  assert.equal(reads, 2);
  research.clear();
  await research.queryUrl(url, "visitors");
  assert.equal(reads, 3);
});

test("the request deadline cancels a slow backend and allows the next attempt", async () => {
  let tries = 0;
  const research = createResearch({
    timeoutMs: 20,
    fetch: async (_, init) => {
      if (++tries === 1) await delay(1000, undefined, { signal: init.signal! });
      return Response.json({ results: [] });
    },
  });
  await assert.rejects(research.searchUrls("hello"), /timed out/i);
  assert.deepEqual(await research.searchUrls("hello"), { results: [] });
  assert.equal(tries, 2);
});
