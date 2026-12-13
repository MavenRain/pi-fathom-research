function invalid(): never {
  throw new Error("Invalid Exa web response. Try another source.");
}

function content(body: string): string {
  // Streamable HTTP can return either JSON or a message in an event stream.
  const payload = body.trimStart().startsWith("{") ? body : body.split(/\r?\n/)
    .filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
  let envelope;
  try {
    envelope = JSON.parse(payload);
  } catch {
    invalid();
  }
  if (envelope?.error || envelope?.result?.isError) {
    throw new Error("Exa could not complete the request. Check its free rate limit or try another source.");
  }
  const blocks: unknown = envelope?.result?.content;
  if (!Array.isArray(blocks) || !blocks.every(b => b?.type === "text" && typeof b.text === "string")) invalid();
  return blocks.map(b => b.text).join("\n\n---\n\n").replace(/\r\n/g, "\n").trim();
}

export function exaResponse(path: "web_search" | "web_fetch", body: string) {
  const text = content(body);
  if (path === "web_search") {
    if (!text || /^no (?:search )?results (?:were )?found\b/i.test(text)) return { results: [] };
    const results = text.split(/\n+---\n+(?=Title: )/).map(block => {
      const header = /^Title: ([^\n]*)\nURL: ([^\n]+)/.exec(block);
      if (!header) invalid();
      const snippet = block.split(/\n(?:Highlights|Text):[ \t]*/i, 2)[1] ?? "";
      return { title: header[1], url: header[2], content: snippet };
    });
    return { results };
  }
  const header = /^(?:# |Title: )([^\n]*)\nURL: [^\n]+\n+/.exec(text);
  if (!header) invalid();
  const footer = /\n+\[Showing characters \d+ to \d+\. Call web_fetch_exa [^\n]*\]$/;
  const page = text.slice(header[0].length);
  return { title: header[1], content: page.replace(footer, ""), partial: footer.test(page) };
}
