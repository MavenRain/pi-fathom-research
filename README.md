# Pi research mode for Fathom

Use [Fathom-Search-4B](https://huggingface.co/FractalAIResearch/Fathom-Search-4B)
in a dedicated Pi session. The model has two tools. `search_urls` finds
sources and `query_url` selects short excerpts relevant to a research goal.
Regular Pi sessions keep their own provider, tools, and prompt.

Both tools run [research.lang](./research.lang) with
[errand-lang](https://github.com/MavenRain/errand-lang). It validates the
query, goal and result count, then builds the Ollama or Exa request. The
TypeScript adapter registers the tools with Pi, sends the request and selects
excerpts locally. [verify.lang](./verify.lang) runs the offline checks.

## Install

Use Node.js 22.19 or newer and npm. The locked dependencies include Pi 1.10.
Both tools also require `langc` on `PATH`. If you already have errand-lang
installed, skip the compiler build. Building it from source requires Make,
a C99 compiler, TinyCC (`tcc`) and libtcc. The checks below were tested with
[errand-lang at 6e2f63e](https://github.com/MavenRain/errand-lang/tree/6e2f63ef95ab55cdcb1518089db327af6e8160a0).

```sh
git clone https://github.com/MavenRain/errand-lang.git
make -C errand-lang build
```

Add the absolute path to `errand-lang/build` to your `PATH` so Pi can find
`langc`. Then clone the extension and check both errand programs.

```sh
git clone https://github.com/MavenRain/pi-fathom-research.git
cd pi-fathom-research
npm ci --ignore-scripts
langc check --json research.lang
langc check --json verify.lang
```

For live research, the shared Ollama service at `127.0.0.1:11434` must have
the local model tag `fathom-search-4b:latest`. Check the tag with
`ollama show fathom-search-4b:latest`. The repository contains the extension
only. Neither launcher starts a model server or downloads model weights.

## Start a research session

Run the following commands from the cloned directory. For account-free web
access, use Exa.

```sh
npm run exa
```

This selects [Exa's public, rate-limited service](https://exa.ai/docs/get-started/exa-mcp)
for search and page retrieval. No Exa key or Ollama sign-in is required.

For a one-shot question without saving a session, use the same command with
`-- --no-session --print`.

```sh
npm run exa -- --no-session --print "Which SQLite version introduced STRICT tables? Verify the date and cite the official release notes."
```

For Ollama's own web service, sign in to Ollama and run this in the project
directory.

```sh
npm start
```

The launcher loads this extension explicitly. It disables extension discovery,
MCP, skills, prompt templates and project instruction files for this invocation.
The extension sets its own research prompt, resets the active tools on each turn,
and blocks calls to any other tool. Avoid globally installing the extension into
your regular coding agent, since it restricts every session in which it loads.

The model entry advertises the 40,960-token model limit to Pi. Ollama
controls its own allocation. The `CONTEXT` column of `ollama ps` reports
the actual context size while the model is running.

## Data flow

The adapter runs `langc run research.lang main` for each tool call. It writes
one JSON object to standard input (up to 16 KiB). Only the returned `body`
goes to the web provider. The search limit and page extraction goal are
separate fields for local use.

Only `ollama` and `exa` are valid values of `FATHOM_WEB_PROVIDER`. An error
never switches providers. Exa can return only the first part of a long page.
The response flags this when the service provides a continuation marker.

Search terms and requested URLs go to the chosen service. Keep sensitive terms
and private links out of research requests. For page fetches the extension
sends the URL without the research goal and selects evidence on your machine.
It makes no extra model calls to summarize the page. It caches only the
latest page in memory for up to two minutes and clears it at session boundaries.

| Tool | Inputs | Returned evidence |
| --- | --- | --- |
| `search_urls` | `query`, optional integer `top_k` from 1 to 10, default 5 | Ordered, deduplicated links with titles and snippets of up to 180 characters |
| `query_url` | One public `url` and a `goal` | Source URL and title with up to three excerpts of 600 characters each |

Each serialized result is capped at 4,096 UTF-16 code units. Links stay whole.
The selector uses word overlap, term rarity and proximity. It preserves source
wording with whitespace normalized. If it finds no matching text, try wording
from a search snippet. A match can still be irrelevant or contradict the
hypothesis, and synonyms alone can miss a relevant passage.

## Troubleshooting

- If Ollama denies web access, run `ollama signin` in your terminal and check
  that cloud features are enabled for the Ollama instance you are using.
- If the default endpoint is missing, check that your Ollama installation provides
  `/api/experimental/web_search` and `/api/experimental/web_fetch`.
- If the model is missing, check `ollama show fathom-search-4b:latest`. The
  extension does not download or modify models.
- Use a public HTTP(S) address with a domain name, without credentials. Each
  web request has a 25-second deadline and a 1 MiB response limit.

## Reproduce the checks

Run the full offline suite with one command. It uses fixtures, so it works
even when the shared model service is busy.

```sh
npm run check
```

This runs `langc run verify.lang main`. It checks the research program,
verifies formatting for both errand files, type-checks the TypeScript and
runs the unit tests (`npm test`) and Pi integration tests (`npm run test:pi`).

Both integration tests launch Pi with a temporary agent directory and a
loopback HTTP fixture. For each provider they check all three model requests,
both web request bodies, the evidence returned to Pi and the final citation.
These tests make no calls to Ollama or any external service.

For an opt-in live check of the Exa adapter, run `npm run test:exa`. It
sends a public SQLite query and fetches an official SQLite release page,
without calling the model.

See the [Fathom reference tools](https://github.com/FractalAIResearchLabs/Fathom-DeepResearch/blob/main/eval_search.py#L349-L378),
[Pi extensions](https://docs.pi.dev/latest/extensions), and
[Ollama web service](https://docs.ollama.com/capabilities/web-search).
