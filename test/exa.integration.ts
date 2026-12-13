import assert from "node:assert/strict";
import test from "node:test";
import { createResearch } from "../research.ts";

// Explicit network test with a public query and a stable primary source.
test("Exa returns compact SQLite search hits and goal-selected release evidence", async () => {
  const research = createResearch({ provider: "exa" });
  const search = await research.searchUrls("site:sqlite.org STRICT tables introduced release", 3);
  assert.ok(search.results.length >= 1 && search.results.length <= 3);
  assert.ok(search.results.some(hit => /(^|\.)sqlite\.org$/.test(new URL(hit.url).hostname)));
  assert.ok(JSON.stringify(search).length <= 4096);
  const url = "https://www.sqlite.org/releaselog/3_37_0.html";
  const evidence = await research.queryUrl(url, "SQLite release date STRICT tables");
  assert.equal(evidence.url, url);
  assert.match(evidence.excerpts.join(" "), /STRICT tables/i);
  assert.match(evidence.excerpts.join(" "), /2021-11-27/);
  assert.ok(JSON.stringify(evidence).length <= 4096);
});
