<div align="center">

# arXiv Paper Search

### Search academic papers without the noise — and run a full systematic review.

A **modern, dark-themed** web app for searching and exploring papers from the arXiv open-access archive — plus a **9-step systematic literature review pipeline** that searches 9 repositories concurrently, deduplicates, screens, retrieves full text, extracts evidence, synthesises findings, writes the review and verifies every citation.

No API keys required for arXiv search. Mistral AI is optional for smarter filtering and review stages.

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-green?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/) [![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/) [![Express](https://img.shields.io/badge/Express-5.x-lightgrey?style=flat-square)](https://expressjs.com/) [![Tailwind CSS](https://img.shields.io/badge/Tailwind-4.x-38bdf8?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/) [![License](https://img.shields.io/badge/License-ISC-00C853?style=flat-square)](LICENSE)

</div>

---

## Systematic Literature Review Pipeline

Open **`/review`**, enter a research question and watch the pipeline run live (Server-Sent Events), stage by stage:

| # | Step | What happens |
|---|------|--------------|
| 1 | **Understand** | Expands the question into keywords, synonyms, boolean queries and inclusion/exclusion criteria |
| 2 | **Discover** | Fans out to every selected repository **concurrently** (rate-limited, fail-safe) |
| 3 | **Deduplicate** | Matches on DOI / PMID / OpenAlex / S2 / DBLP / arXiv ids, normalised titles, then fuzzy title similarity ≥ 0.92 within ±1 year |
| 4 | **Screen** | Deterministic relevance scoring + AI include/exclude decisions with recorded reasons |
| 5 | **Full text** | Downloads only **legally accessible** PDFs (record links, Unpaywall OA locations, arXiv) and extracts text |
| 6 | **Evidence** | Extracts methodology, dataset, results, contributions, limitations and verbatim key quotes per study |
| 7 | **Synthesise** | Groups studies into themes, compares findings, records disagreements and research gaps |
| 8 | **Review** | Writes a structured Markdown review with numbered, traceable `[n]` citations |
| 9 | **Verify** | Resolves every citation (doi.org), audits that cited claims are supported by the extracted evidence, appends a verification appendix |

Everything is persisted in SQLite (`data/reviews.db`) with extracted full texts under `data/fulltext/<reviewId>/`.

### Discovery sources

| Source | Coverage | Access requirements |
|--------|----------|---------------------|
| arXiv | AI, CS, mathematics, physics | Free API |
| OpenAlex | Multidisciplinary research | API limits apply (`CONTACT_EMAIL` → polite pool) |
| Semantic Scholar | Papers and citation relationships | Limited public API (`SEMANTIC_SCHOLAR_API_KEY` optional) |
| Crossref | DOI and publication metadata | Public API |
| CORE | Open-access research | API key (`CORE_API_KEY`) — auto-disabled without it |
| PubMed | Medical and biological research | Public API |
| Europe PMC | Life sciences | Public API |
| DBLP | Computer science | Public API |
| OpenReview | Conference papers and peer reviews | API |
| Unpaywall | Open-access PDF discovery (step 5) | API with email (`CONTACT_EMAIL`) |

Sources are selected per review in the UI. Any source that is unavailable (missing key, rate limit, bot challenge) fails **gracefully** — the run continues with the rest and the error is recorded in the step detail.

### AI vs heuristic

Every LLM-heavy stage (query expansion, screening, evidence extraction, synthesis, drafting, claim verification) uses an AI provider when configured, and **falls back to deterministic heuristics** otherwise — keyword coverage scoring, vocabulary-based clustering, templated report drafting. The pipeline always completes.

---

## AI providers

One abstraction (`src/services/ai/`) serves both the quick-search filter and every pipeline stage. Configure a single provider or an ordered fallback chain — the first provider that answers wins, and auth/billing/rate-limit failures move automatically to the next one.

| Provider | Id | Config |
|----------|----|--------|
| OpenAI | `openai` | `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL` |
| xAI (Grok) | `xai` | `XAI_API_KEY`, `XAI_MODEL` |
| Google Gemini | `gemini` | `GEMINI_API_KEY`, `GEMINI_MODEL` (native `generateContent`) |
| Groq | `groq` | `GROQ_API_KEY`, `GROQ_MODEL` |
| DeepSeek | `deepseek` | `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL` |
| OpenRouter | `openrouter` | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` |
| Mistral AI | `mistral` | `MISTRAL_API_KEY`, `MISTRAL_MODEL`, `MISTRAL_ENDPOINT` |
| Ollama | `ollama` | `OLLAMA_BASE_URL` (default `http://localhost:11434/v1`), `OLLAMA_MODEL` — no key |
| llama.cpp | `llamacpp` | `LLAMACPP_BASE_URL` (default `http://localhost:8080/v1`), `LLAMACPP_MODEL` — no key |
| LM Studio | `lmstudio` | `LMSTUDIO_BASE_URL` (default `http://localhost:1234/v1`) — no key |
| Any OpenAI-compatible gateway | `custom` | `CUSTOM_AI_BASE_URL`, `CUSTOM_AI_API_KEY`, `CUSTOM_AI_MODEL` |

```bash
# single provider
AI_PROVIDER=openai

# ordered fallback chain — used when the first one fails
AI_PROVIDERS=openai,gemini,ollama

# disable all AI stages (heuristics only)
AI_FILTER_ENABLED=false
```

If neither `AI_PROVIDER` nor `AI_PROVIDERS` is set, every *configured* provider is used in the canonical order above. Local runtimes are auto-discovered: when nothing cloud-based is configured the app probes `localhost` for Ollama / llama.cpp / LM Studio and logs what it finds.

Behaviour worth knowing:

- **JSON mode with graceful degradation** — providers are asked for `response_format: json_object`; if a server rejects it (many local models do) the request is retried once without JSON mode and the answer is parsed tolerantly.
- **Error classification** — 401/403 (auth) and 402 (billing) skip to the next provider immediately; 429/5xx/network errors retry with backoff before falling back.
- **Local models need no key** — only a base URL; `Authorization` is omitted entirely.

Test the layer without spending tokens:

```bash
npm run test:ai      # 22 assertions against mock OpenAI + Gemini servers
npm run mock:ai      # mock LLM on :8099 — point AI_PROVIDER=openai at it
```

---

## Why?

Most academic search tools are either bare-bones or bloated. arXiv's own search returns walls of text with no filtering intelligence. This app gives you a clean, fast interface with optional AI filtering that actually understands whether a paper is relevant to your query — not just keyword matching.

> "Search smarter, not harder."

---

## Features

### Full-text arXiv Search

Query papers by keyword across all fields via the arXiv API. No API key required — just type and search.

### AI-Powered Filtering

Optional Mistral AI integration evaluates each paper's relevance to your query. Toggle it on or off per search. See exactly how many papers passed or were filtered out.

### Sort Options

Sort results by Submitted Date, Relevance, or Last Updated Date.

### Configurable Result Count

Retrieve 5–100 papers per search using a simple range slider.

### Dual View Modes

Switch between a **Cards** view (with abstracts, authors, and staggered animations) and a compact **Table** view for quick scanning.

### CSV Export

Download your search results as a CSV file with one click — ready for spreadsheets or further analysis.

### Dark Aesthetic

Glassmorphism-inspired design with amber accents, ambient glow orbs, and subtle grid textures. Responsive on desktop and mobile.

### And more

- **Fail-open AI** — if Mistral fails, papers still show unfiltered
- **Parallel AI processing** — multiple papers evaluated simultaneously
- **Transparent filtering** — see approved vs. rejected counts in the results header
- **Responsive layout** — sidebar on desktop, stacked on mobile
- **Error handling** — dedicated states for empty queries, no results, and API failures

---

## Quick Start

### Prerequisites

- Node.js 18+
- npm

### Run it

```bash
git clone https://github.com/uxlabspk/arXiv-Paper-Search.git
cd arXiv-Paper-Search
npm install
```

**(Optional)** Create a `.env` file to enable AI filtering:

```env
PORT=3000
MISTRAL_API_KEY=your_mistral_api_key_here
AI_FILTER_ENABLED=true
```

Get your API key from [Mistral AI Console](https://console.mistral.ai/).

**Development mode** (hot-reload):

```bash
npm run dev
```

**Production mode:**

```bash
npm start
```

The app will be available at [http://localhost:3000](http://localhost:3000).

---

## How it works

```
You type a query
    ↓
Express route         GET /search with query params (q, max, sort, ai_filter)
    ↓
arXiv API             Fetches papers via http://export.arxiv.org/api/query
    ↓
XML Parser            fast-xml-parser parses response into Paper objects
    ↓
(Optional) Mistral AI Each paper evaluated for relevance in parallel
    ↓
EJS Template          Renders results in Cards or Table view
    ↓
Browser               Dark UI with sort, filter stats, CSV export
```

**AI filtering flow:** Query hits `/search` → arXiv returns N papers → each paper's title + abstract + authors sent to Mistral → AI returns `{approved, reason}` → only approved papers render → stats shown in header.

**Fail-open:** If Mistral times out (30s) or errors, all papers pass through unfiltered.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Runtime | **Node.js 18+** |
| Language | **TypeScript 6** |
| Server | **Express 5** |
| Templating | **EJS 5** |
| Styling | **Tailwind CSS 4** |
| HTTP Client | **Axios** |
| XML Parsing | **fast-xml-parser** |
| AI Layer | **Provider-agnostic** — OpenAI, Grok, Gemini, Groq, DeepSeek, OpenRouter, Mistral, Ollama, llama.cpp, LM Studio (optional) |
| Storage | **SQLite** via `node:sqlite` |
| Dev Server | **tsx + nodemon** |

---

## Project Structure

```
arxiv-paper-search/
├── src/
│   ├── index.ts                  # Express server: /search + /review routes, SSE
│   ├── css/
│   │   └── main.css              # Tailwind CSS source
│   ├── db/
│   │   └── database.ts           # SQLite (node:sqlite): reviews, steps, papers, synthesis
│   ├── pipeline/
│   │   ├── types.ts              # ReviewConfig, step definitions
│   │   ├── events.ts             # Live-progress event bus (SSE)
│   │   ├── runner.ts             # 9-step orchestrator
│   │   └── steps/
│   │       ├── 1-understand.ts   # keywords, synonyms, queries, criteria
│   │       ├── 2-discover.ts     # concurrent multi-source fan-out
│   │       ├── 3-dedup.ts        # id + fuzzy-title deduplication
│   │       ├── 4-screen.ts       # scoring + AI/heuristic screening
│   │       ├── 5-fulltext.ts     # legal PDF download + text extraction (unpdf)
│   │       ├── 6-evidence.ts     # methodology/results/limitations extraction
│   │       ├── 7-synthesise.ts   # themes, disagreements, research gaps
│   │       ├── 8-review.ts       # Markdown review with [n] citations
│   │       ├── 9-verify.ts       # DOI resolution + claim-support audit
│   │       └── helpers.ts        # shared DB access for steps
│   ├── sources/                  # one adapter per repository
│   │   ├── base.ts               # SourceAdapter contract
│   │   ├── arxiv.ts  openalex.ts  semanticScholar.ts  crossref.ts
│   │   ├── pubmed.ts  europePmc.ts  dblp.ts  openreview.ts  core.ts
│   │   ├── unpaywall.ts          # OA PDF lookup by DOI (step 5)
│   │   └── index.ts              # registry (disabled adapters are skipped)
│   ├── services/
│   │   ├── arxiv.service.ts      # arXiv API integration & Paper types
│   │   ├── ai.service.ts         # provider-agnostic facade (chatJSON, filtering)
│   │   └── ai/
│   │       ├── providers.ts      # OpenAI-compatible + Gemini transports
│   │       └── registry.ts       # provider registry, chain, local probing
│   └── utils/
│       ├── http.ts               # rate-limited, retrying HTTP client
│       └── text.ts               # normalisation, title similarity, DOI/id extraction
├── views/
│   ├── landing.ejs               # Landing page with search form
│   ├── index.ejs                 # Search results (cards + table)
│   ├── review-new.ejs            # New review wizard + review history
│   ├── review.ejs                # Live pipeline progress + stage panels + report
│   └── 404.ejs
├── data/                         # SQLite db + extracted full texts (gitignored)
├── tests/
│   ├── ai-providers.test.ts      # 22 assertions vs mock OpenAI/Gemini servers
│   └── mock-ai-server.ts         # mock LLM for local pipeline testing
├── public/
│   └── css/
│       └── style.css             # Compiled Tailwind output
├── .env.example                  # Environment variables template
├── tailwind.config.js
├── postcss.config.js
├── tsconfig.json
└── package.json
```

---

## Configuration

All settings live in `.env`:

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `AI_FILTER_ENABLED` | `true` | Master AI switch (`false` = heuristics only) |
| `AI_PROVIDER` | — | Single AI provider id (see provider table) |
| `AI_PROVIDERS` | — | Ordered fallback chain, comma separated (e.g. `openai,gemini,ollama`) |
| `OPENAI_API_KEY` / `XAI_API_KEY` / `GEMINI_API_KEY` / `GROQ_API_KEY` / `DEEPSEEK_API_KEY` / `OPENROUTER_API_KEY` / `MISTRAL_API_KEY` | `''` | Provider credentials (whichever you use) |
| `OLLAMA_BASE_URL` / `LLAMACPP_BASE_URL` / `LMSTUDIO_BASE_URL` | localhost defaults | Local OpenAI-compatible runtimes (no key needed) |
| `CONTACT_EMAIL` | `''` | Polite-pool email (Crossref/OpenAlex) + **required by Unpaywall** for OA PDFs |
| `CORE_API_KEY` | `''` | Enables the CORE discovery source |
| `SEMANTIC_SCHOLAR_API_KEY` | `''` | Raises Semantic Scholar rate limits |
| `DB_PATH` | `./data/reviews.db` | SQLite location for reviews/papers |
| `MISTRAL_MODEL` | `mistral-small-latest` | Model for the Mistral provider |
| `MISTRAL_ENDPOINT` | `https://api.mistral.ai/v1` | Custom Mistral/base URL (full `…/chat/completions` URLs accepted) |

---

## Contributing

1. Fork it
2. Create a branch (`git checkout -b feat/my-thing`)
3. Commit (`git commit -m 'Add my thing'`)
4. Push (`git push origin feat/my-thing`)
5. Open a PR

---

## License

ISC — do whatever you want with it.

---

**If this saves you from yet another clunky academic search UI, give it a star.**

It helps others find it, and tells me this is worth continuing.

[⭐ Star this repo](https://github.com/uxlabspk/arXiv-Paper-Search/stargazers)
