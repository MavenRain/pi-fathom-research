// A fixed client for Exa's two public methods. No server tools are added to Pi.
export type WebInput = { query: string; max_results: number } | { url: string };

export function exaRequest(input: WebInput) {
  const params = "query" in input ? {
    name: "web_search_exa",
    arguments: {
      query: input.query,
      numResults: input.max_results,
      objective: "Find primary sources and specific evidence for this query.",
    },
  } : {
    name: "web_fetch_exa",
    arguments: { urls: [input.url], maxCharacters: 40000 },
  };
  return { jsonrpc: "2.0", id: 1, method: "tools/call", params };
}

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

export function exaResponse(input: WebInput, body: string) {
  const text = content(body);
  if ("query" in input) {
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
