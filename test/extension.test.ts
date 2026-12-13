import test from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import register from "../index.ts";

test("the dedicated extension narrows active tools on start and before every turn", async () => {
  const names: string[] = [];
  const providers: unknown[] = [];
  let active = ["bash", "write", "web_fetch", "mcp__files"];
  const hooks = new Map<string, (event: object) => unknown>();
  const host = {
    registerProvider(id: string, config: { baseUrl: string; models: { id: string }[] }) {
      providers.push([id, config.baseUrl, config.models.map(m => m.id)]);
    },
    registerTool(tool: { name: string }) { names.push(tool.name); },
    setActiveTools(tools: string[]) { active = [...tools]; },
    getActiveTools() { return active; },
    on(name: string, callback: (event: object) => unknown) { hooks.set(name, callback); },
  };
  register(host as unknown as ExtensionAPI);
  assert.deepEqual(providers, [["fathom", "http://127.0.0.1:11434/v1", ["fathom-search-4b:latest"]]]);
  assert.deepEqual(names, ["search_urls", "query_url"]);
  await hooks.get("session_start")!({});
  assert.deepEqual(active, names);
  active.push("read");
  const turn = await hooks.get("before_agent_start")!({ systemPrompt: "Default coding prompt" });
  assert.deepEqual(active, names);
  assert.doesNotMatch(JSON.stringify(turn), /Default coding prompt/);
  assert.match(JSON.stringify(turn), /query_url/);
  const check = hooks.get("tool_call")!;
  assert.equal((await check({ toolName: "bash" }) as { block: boolean }).block, true);
  for (const toolName of names) assert.equal(await check({ toolName }), undefined);
});
