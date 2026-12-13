// Rank source text locally. Only the words used for scoring are folded or stemmed.
const stop = new Set((
  "a an the and or for from of with in on at by to about into as that this it its " +
  "what where when which why who whose how many much does do did has have had can " +
  "will would should is was are were be been there their please find show tell me " +
  "give get list provide identify determine check verify confirm according page website"
).split(" "));

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function words(text: string): string[] {
  const folded = text.normalize("NFKC").toLowerCase();
  const tokens = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Thai}]/u.test(folded)
    ? Array.from(segmenter.segment(folded)).filter(s => s.isWordLike).map(s => s.segment)
    : folded.match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.filter(t => !stop.has(t)).map(t =>
    /^[a-z]{4,}s$/.test(t) && !t.endsWith("ss") ? t.slice(0, -1) : t
  );
}

// Preserve headings and wrapped lines. Overlap long windows so a fact straddling
// a cut can still appear in full. Slice by code point to keep Unicode intact.
function* passages(text: string): Generator<string> {
  for (const block of text.replace(/\r\n?/g, "\n").split(/\n(?:[ \t]*\n)+|\n(?=#{1,6} )/)) {
    const paragraph = block.replace(/\s+/gu, " ").trim();
    if (!paragraph) continue;
    if (paragraph.length <= 600) {
      yield paragraph;
      continue;
    }
    const chars = Array.from(paragraph);
    let start = 0;
    while (start < chars.length) {
      let end = Math.min(start + 600, chars.length);
      if (end < chars.length) {
        while (end > start + 500 && chars[end] !== " ") end--;
        if (chars[end] !== " ") end = start + 600;
      }
      yield chars.slice(start, end).join("").trim();
      if (end === chars.length) break;
      start = end - 100;
      while (start < end - 60 && chars[start - 1] !== " ") start++;
    }
  }
}

export function extractPassages(text: string, goal: string): string[] {
  const terms = new Set(words(goal).slice(0, 48));
  if (!terms.size) return [];

  const frequency = new Map<string, number>();
  const hits: { text: string; matched: Set<string>; bonus: number }[] = [];
  let count = 0;
  for (const passage of passages(text)) {
    count++;
    const tokens = words(passage);
    const matched = new Set(tokens.filter(token => terms.has(token)));
    if (!matched.size) continue;
    for (const token of matched) frequency.set(token, (frequency.get(token) ?? 0) + 1);

    // Reward neighboring goal terms once. Repeating one word never adds weight.
    const close = tokens.some((t, i) =>
      i > 0 && matched.has(t) && t !== tokens[i - 1] && matched.has(tokens[i - 1]!)
    );
    const navigation = (passage.match(/\|/g)?.length ?? 0) >= 3 &&
      /\b(home|sign in|log ?in|subscribe|privacy|menu)\b/i.test(passage);
    const bonus = (close ? 1.25 : 1) * (navigation ? 0.25 : 1);
    hits.push({ text: passage, matched, bonus });
  }

  // Rarer matches carry more information than a site's repeated product name.
  const ranked = hits.map(hit => {
    let score = 0;
    for (const term of hit.matched) score += 1 + Math.log((count + 1) / (frequency.get(term)! + 1));
    return { text: hit.text, score: score * hit.bonus };
  }).sort((a, b) => b.score - a.score);

  const result: string[] = [];
  const seen = new Set<string>();
  for (const hit of ranked) {
    if (hit.score < ranked[0]!.score * 0.4) break;
    const key = hit.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(hit.text);
    if (result.length === 3) break;
  }
  return result;
}
