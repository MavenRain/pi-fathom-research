import assert from "node:assert/strict";
import test from "node:test";
import { extractPassages } from "../evidence.ts";

test("changing the goal changes the primary evidence on the same page", () => {
  const release = "The first stable release shipped on 12 March 2024.";
  const cost = "The business subscription price is $75 per month.";
  const page = ["Sign in | Home | Pricing", release, cost, "More articles"].join("\n\n");
  assert.deepEqual(extractPassages(page, "When did the stable release ship?"), [release]);
  assert.deepEqual(extractPassages(page, "What is the subscription price?"), [cost]);
  assert.deepEqual(extractPassages(page, "Where is the Dublin office?"), []);
  assert.deepEqual(extractPassages(page, "what is the?"), []);
  assert.deepEqual(extractPassages("", "release"), []);
});

test("coverage and proximity beat repetition and duplicated navigation", () => {
  const best = "Battery life is rated at 14 hours on one charge.";
  const page = [
    "Home | Battery life | Shop | Subscribe | Login | Contact",
    "Battery ".repeat(150),
    "Life expectancy of a device depends on use.",
    best,
    best,
    best.toUpperCase(),
  ].join("\n\n");
  const matches = extractPassages(page, "battery life");
  assert.equal(matches[0], best);
  assert.equal(matches.filter(s => s.toLowerCase() === best.toLowerCase()).length, 1);
  assert.ok(matches.length <= 3);
  assert.deepEqual(matches, extractPassages(page, "battery life"));
});

test("non-English and numeric goal terms are matched in the source", () => {
  const page = "Abrimos en Málaga en 1998.\n\n大阪の開業日は2024年です。\n\nLyon opened in 2015.";
  assert.deepEqual(extractPassages(page, "MÁLAGA 1998"), ["Abrimos en Málaga en 1998."]);
  assert.deepEqual(extractPassages(page, "大阪 開業日"), ["大阪の開業日は2024年です。"]);
  assert.deepEqual(extractPassages(page, "2015"), ["Lyon opened in 2015."]);
});

test("a distant hit in a single long line survives the window boundaries", () => {
  const fact = "Cadmium threshold is 42 ppm.";
  const page = "Noise 🟢 ".repeat(50_000) + fact + " More unrelated text.".repeat(500);
  const matches = extractPassages(page, "cadmium threshold");
  assert.ok(matches.some(s => s.includes(fact)));
  for (const excerpt of matches) {
    assert.ok(page.includes(excerpt));
    assert.ok([...excerpt].length <= 600);
    assert.equal(excerpt.isWellFormed(), true);
  }
});

test("headings and line-wrapped values stay together, and snippets are verbatim", () => {
  const page = "Overview\n\n## Median dosage\n  Adults\t  4.8 mg per day\n\nMore reading";
  assert.deepEqual(extractPassages(page, "median dosage"), [
    "## Median dosage Adults 4.8 mg per day",
  ]);
});
