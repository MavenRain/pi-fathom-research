import assert from "node:assert/strict";
import test from "node:test";
import { createResearch } from "../research.ts";

const site = "https://example.org/press";

function exaFixture(replies: string[]) {
  const sent: { method: string; params: { name: string; arguments: object } }[] = [];
  const api = createResearch({
    provider: "exa",
    fetch: async (input, init) => {
      assert.equal(input, "https://mcp.exa.ai/mcp");
      sent.push(JSON.parse(String(init.body)));
      return new Response(replies.shift());
    },
  });
  return { ...api, sent };
}

function message(text: string, isError = false) {
  return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }], isError } });
}

test("explicit Exa mode converts search highlights and page text to the same two tool results", async () => {
  const first = "Title: Press room\nURL: " + site +
    "\nPublished: N/A\nAuthor: N/A\nHighlights:\nAnnual report available.";
  const second = "Title: Details\nURL: " + site + "/details\nHighlights:\nRead more.";
  const report = "# Press room\nURL: " + site + "\n\nYearly visitors reached 987.\n\nOther news." +
    "\n\n[Showing characters 0 to 130. Call web_fetch_exa with this URL and offset=130 to read more.]";
  const { sent, searchUrls, queryUrl } = exaFixture([
    "event: message\r\ndata: " + message(first + "\n\n---\n\n" + second) + "\r\n\r\n",
    message(report),
  ]);
  assert.deepEqual((await searchUrls("annual report", 2)).results, [
    { title: "Press room", url: site, snippet: "Annual report available." },
    { title: "Details", url: site + "/details", snippet: "Read more." },
  ]);
  assert.equal(sent[0]?.method, "tools/call");
  assert.equal(sent[0]?.params.name, "web_search_exa");
  assert.match(JSON.stringify(sent[0]?.params.arguments), /annual report/);
  const answer = await queryUrl(site, "yearly visitors");
  assert.deepEqual(answer.excerpts, ["Yearly visitors reached 987."]);
  assert.equal(answer.title, "Press room");
  assert.match(answer.note!, /partial/i);
  assert.deepEqual(sent[1]?.params, {
    name: "web_fetch_exa", arguments: { urls: [site], maxCharacters: 40000 },
  });
  assert.deepEqual((await queryUrl(site, "offset web_fetch_exa")).excerpts, []);
});

test("malformed and failed Exa calls cannot turn into evidence or trigger another provider", async () => {
  const { queryUrl, sent } = exaFixture([
    message("provider secret", true), message("not a document"), "data: not-json",
    JSON.stringify({ error: { message: "private" } }),
  ]);
  for (let i = 0; i < 4; i++) {
    await assert.rejects(queryUrl(site, "document"), (error: Error) => {
      assert.match(error.message, /Exa/);
      assert.doesNotMatch(error.message, /provider secret|private/);
      return true;
    });
  }
  assert.equal(sent.length, 4);
  assert.throws(() => createResearch({ provider: "typo" }), /FATHOM_WEB_PROVIDER/);
});
