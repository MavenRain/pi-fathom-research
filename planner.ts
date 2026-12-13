import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const program = fileURLToPath(new URL("./research.lang", import.meta.url));
const execute = promisify(execFile);
const errors: Record<string, string> = {
  top_k: "top_k must be an integer from 1 to 10.",
  query: "query must be 1 to 512 characters.",
  goal: "goal must be 1 to 512 characters.",
  url: "A URL is required.",
  provider: "FATHOM_WEB_PROVIDER must be ollama or exa.",
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Keep the adapter's UTF-16 limit. Map each JS whitespace character to one
// space so errand can trim and collapse runs without changing the input length.
function piText(text: string, key: "query" | "goal"): string {
  if (typeof text !== "string" || text.length > 512) throw new Error(errors[key]);
  return text.replace(/\s/gu, " ");
}

// Send research input through stdin, never a command string or process arguments.
async function requestPlan(input: object, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const data = JSON.stringify(input);
  const proc = execute("langc", ["run", program, "main"], {
    encoding: "utf8", timeout: 10_000, maxBuffer: 32_768, signal,
  });
  // Prefer the compiler's exit status if it closes the input pipe early.
  let writeError: Error | undefined;
  proc.child.stdin?.once("error", error => { writeError = error; }).end(data);
  let plan: unknown;
  try {
    const { stdout } = await proc;
    if (writeError) throw writeError;
    plan = JSON.parse(stdout);
  } catch (error) {
    signal?.throwIfAborted();
    if (object(error) && error.code === "ENOENT") {
      throw new Error("Install errand-lang and put langc on PATH to use the research tools.");
    }
    throw new Error("Could not run research.lang. Check it with langc check --json research.lang.");
  }
  signal?.throwIfAborted();
  if (object(plan) && typeof plan.error === "string") {
    throw new Error(errors[plan.error] ?? "The research request was rejected.");
  }
  if (!object(plan) || !object(plan.body)) throw new Error("Invalid response from research.lang.");
  return { body: plan.body, limit: plan.limit, goal: plan.goal };
}

export async function planSearch(provider: string, query: string, top_k?: number, signal?: AbortSignal) {
  const { body, limit } = await requestPlan({ provider, tool: "search_urls", query: piText(query, "query"), top_k }, signal);
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new Error("Invalid result limit from research.lang.");
  }
  return { body, limit };
}

export async function planPage(provider: string, url: string, goal: string, signal?: AbortSignal) {
  const { body, goal: target } = await requestPlan({ provider, tool: "query_url", url, goal: piText(goal, "goal") }, signal);
  if (typeof target !== "string" || !target) throw new Error("Missing local goal from research.lang.");
  return { body, goal: target };
}
