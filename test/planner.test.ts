import assert from "node:assert/strict";
import test from "node:test";
import { planPage, planSearch } from "../planner.ts";
import { createResearch } from "../research.ts";

test("the adapter passes Unicode, quotes and line breaks to errand as data", async () => {
  const plan = await planSearch("ollama", '  東京\n\t"A"   $HOME  ', undefined);
  assert.deepEqual(plan, { body: { query: '東京 "A" $HOME', max_results: 5 }, limit: 5 });
  const page = await planPage("exa", "https://example.org/?p=2", "local   goal");
  assert.equal(page.goal, "local goal");
  assert.doesNotMatch(JSON.stringify(page.body), /local|goal/);
});

test("the Pi adapter preserves Unicode whitespace and length rules at the errand boundary", async () => {
  const { body } = await planSearch("ollama", "\u00a0one\u2003\u2028two\u3000");
  assert.equal(body.query, "one two");
  const address = "https://example.org/";
  await assert.rejects(planPage("exa", address, "\u00a0\u3000"), /goal must be/);
  const max = "🌏".repeat(256);
  assert.equal((await planPage("ollama", address, max)).goal, max);
  await assert.rejects(planSearch("exa", max + "x"), /query must be/);
  await assert.rejects(planPage("ollama", address, max + "x"), /goal must be/);
});

test("a missing compiler fails before either tool makes a web request", async () => {
  let requests = 0;
  const research = createResearch({ fetch: async () => {
    requests++;
    return Response.json({});
  } });
  const previous = process.env.PATH;
  try {
    process.env.PATH = "";
    await assert.rejects(planSearch("exa", "example", 1), /errand-lang.*langc.*PATH/);
    await assert.rejects(research.searchUrls("example"), /errand-lang.*langc.*PATH/);
    await assert.rejects(research.queryUrl("https://example.org/", "goal"), /errand-lang.*langc.*PATH/);
    assert.equal(requests, 0);
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
});
