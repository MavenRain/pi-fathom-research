import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";

const model = "fathom-search-4b:latest";
const url = "https://example.org/edition";
const fact = "The print run was 4,512 copies.";
const answer = fact + " " + url;
const calls = [
  { name: "search_urls", arguments: JSON.stringify({ query: "edition print run", top_k: 3 }) },
  { name: "query_url", arguments: JSON.stringify({ url, goal: "print run" }) },
];

type Chat = {
  model: string;
  tools: { function: { name: string; parameters: { required: string[]; properties: object } } }[];
  messages: { role: string; content: string }[];
};

function completion(res: ServerResponse, turn: number) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  function chunk(delta: object, finish_reason: string | null = null) {
    const data = {
      id: "chatcmpl-" + turn, object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason }],
    };
    res.write("data: " + JSON.stringify(data) + "\n\n");
  }
  const tool = calls[turn];
  chunk({ role: "assistant" });
  if (tool) {
    chunk({ tool_calls: [{ index: 0, id: "call_" + turn, type: "function", function: tool }] });
    chunk({}, "tool_calls");
  } else {
    chunk({ content: answer });
    chunk({}, "stop");
  }
  res.end("data: [DONE]\n\n");
}

test("real Pi sends only the two research tools through a full search and extraction", t => runPi(t, "start"));
test("the Exa command uses the same two tools and keeps the goal local", t => runPi(t, "exa"));

async function runPi(t: TestContext, command: "start" | "exa") {
  const agent = await mkdtemp(join(tmpdir(), "pi-fathom-test-"));
  t.after(() => rm(agent, { recursive: true, force: true }));
  const chats: Chat[] = [];
  const web: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part.toString();
    const data = body && JSON.parse(body);
    if (req.url === "/v1/chat/completions") {
      chats.push(data);
      completion(res, chats.length - 1);
      return;
    }
    web.push([req.url, data]);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/experimental/web_search") {
      res.end(JSON.stringify({ results: [{ title: "Edition", url, content: "An official statement." }] }));
    } else if (req.url === "/api/experimental/web_fetch") {
      res.end(JSON.stringify({ title: "Edition", content: "Unrelated preface\n\n" + fact + "\n\nHidden footer" }));
    } else if (req.url === "/mcp") {
      const text = data.params.name === "web_search_exa"
        ? "Title: Edition\nURL: " + url + "\nHighlights:\nAn official statement."
        : "# Edition\nURL: " + url + "\n\nUnrelated preface\n\n" + fact + "\n\nHidden footer";
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } }));
    } else {
      res.writeHead(404).end("{}");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const run = promisify(execFile)("npm", [
    "--silent", "run", command, "--", "--no-session", "--print",
    "How large was the first edition print run of the Brookcap Almanac? " +
    "Use search_urls once, then query_url once on the returned URL with goal 'print run'. " +
    "Give the number of copies and cite the full URL.",
  ], {
    env: {
      ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agent,
      FATHOM_WEB_PROVIDER: "ollama",
      FATHOM_TEST_FIXTURE_ORIGIN: "http://127.0.0.1:" + address.port,
    },
    timeout: 30_000,
  });
  run.child.stdin?.end();
  const { stdout } = await run;
  assert.ok(stdout.includes(answer), stdout);
  assert.equal(chats.length, 3);
  for (const chat of chats) {
    assert.equal(chat.model, model);
    assert.deepEqual(chat.tools.map(t => t.function.name).sort(), ["query_url", "search_urls"]);
    const schemas = Object.fromEntries(chat.tools.map(t => [t.function.name, t.function.parameters]));
    assert.deepEqual(schemas.search_urls?.required, ["query"]);
    assert.deepEqual(Object.keys(schemas.search_urls!.properties).sort(), ["query", "top_k"]);
    assert.deepEqual(schemas.query_url?.required.sort(), ["goal", "url"]);
    assert.deepEqual(Object.keys(schemas.query_url!.properties).sort(), ["goal", "url"]);
    const system = chat.messages.find(m => m.role === "system")?.content;
    assert.match(system ?? "", /web research assistant/);
    assert.doesNotMatch(system ?? "", /coding assistant|AGENTS\.md/);
  }
  if (command === "start") {
    assert.deepEqual(web, [
      ["/api/experimental/web_search", { query: "edition print run", max_results: 3 }],
      ["/api/experimental/web_fetch", { url }],
    ]);
  } else {
    const rpc = (name: string, args: object) => ["/mcp", {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    }];
    assert.deepEqual(web, [
      rpc("web_search_exa", { query: "edition print run", numResults: 3,
        objective: "Find primary sources and specific evidence for this query." }),
      rpc("web_fetch_exa", { urls: [url], maxCharacters: 40000 }),
    ]);
  }
  const results = chats[2]!.messages.filter(m => m.role === "tool").map(m => JSON.parse(m.content));
  assert.equal(results[0].results[0].url, url);
  assert.deepEqual(results[1], { title: "Edition", url, excerpts: [fact] });
}
