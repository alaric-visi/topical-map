# Topical Map Builder

Plan every page a website needs to cover a subject. Enter a seed keyword and the app builds a three-level map of pillars, clusters and supporting articles, then helps you take it through keyword data, content briefs, internal links, production and a live-site audit. The structure follows Koray Tuğberk GÜBÜR's topical authority method.

It is a React and TypeScript single-page app with a small stateless API. Maps are stored in the browser; there are no user accounts and no database to set up.

![Start screen with a seed keyword form and example topics](docs/screenshots/start-screen.png)

## Contents

- [Quick start](#quick-start)
- [What works without API keys](#what-works-without-api-keys)
- [A tour of the app](#a-tour-of-the-app)
- [Architecture](#architecture)
- [Data model and storage](#data-model-and-storage)
- [How the main features work](#how-the-main-features-work)
- [API reference](#api-reference)
- [Configuration](#configuration)
- [Security and abuse protection](#security-and-abuse-protection)
- [Design system](#design-system)
- [Deployment](#deployment)
- [Project structure](#project-structure)
- [Testing](#testing)
- [License](#license)

## Quick start

Developed and checked with Node.js 22.

```bash
npm install
npm run dev
```

Open <http://localhost:5173>. The dev server also serves the API, so nothing else needs to run.

To turn on the optional integrations, copy the example file, fill in the keys you have, and restart the dev server:

```bash
cp .env.example .env
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on port 5173, with the API mounted as middleware |
| `npm run build` | Type-check, then build into `dist/` |
| `npm run preview` | Serve the production build with the API |
| `npm start` | Standalone Node server for `dist/` and the API, port 8765 by default |
| `npm test` | Run the Vitest suite once |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run typecheck` | Type-check only |

## What works without API keys

| Feature | Needs |
| --- | --- |
| Template maps for six business types, all five views, editing, undo | Nothing |
| Internal link plans, slugs, priority scores, imports, exports, share links | Nothing |
| Coverage audit from a pasted sitemap or URL list, Search Console CSVs | Nothing |
| Fetching a sitemap by domain | `TOPICAL_MAP_SESSION_SECRET`, or any key below |
| AI maps, AI expansion, content briefs | `DSEEK` (DeepSeek) |
| Search volume, difficulty, CPC, intent, live top-10 results | `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` |

The client calls `/api/topical-map/status` to find out what is available and falls back to templates when AI is not.

## A tour of the app

The screenshots use a sample map with made-up metrics, owners, dates and brief text.

### Outline

The main editing view. Drag rows to reorder or re-nest them, rename in place, search, and filter by intent, section or status. The selected topic opens in the inspector.

![Outline view with the inspector open](docs/screenshots/outline-view.png)

| Keys | Action |
| --- | --- |
| `↑` `↓` | Move between topics |
| `→` `←` | Expand, collapse, or go to the parent |
| `Enter` | Add a topic below the selected one |
| `Tab` / `Shift+Tab` | Indent or outdent while typing a new topic |
| `F2` or double-click | Rename |
| `Space` | Open topic details |
| `Alt` + arrows | Move, indent or outdent the topic |
| `Delete` | Delete the topic, with undo |
| `Ctrl/⌘+Z`, `Ctrl/⌘+Shift+Z` | Undo, redo |
| `/` | Search |
| `Ctrl/⌘+V` | Paste an outline into the map |
| `?` | Show the shortcuts |

### Inspector

| Details | SEO | Brief | Links |
| --- | --- | --- | --- |
| ![Details tab](docs/screenshots/inspector-details.png) | ![SEO tab](docs/screenshots/inspector-seo.png) | ![Brief tab](docs/screenshots/inspector-brief.png) | ![Links tab](docs/screenshots/inspector-links.png) |
| Title, intent, status, section, priority, URL, owner, date, notes | Keywords, questions, rationale and keyword data | Angle, titles, meta description and heading outline | Planned links in and out, plus links added by hand |

### Table

Every topic with its keyword, volume, difficulty, CPC, priority score, intent, section, status, URL and link counts. Warning icons mark problems such as two pages sharing a URL or competing for the same results.

![Table view](docs/screenshots/table-view.png)

### Board

A production board with six statuses: idea, planned, briefed, writing, published and needs refresh. Filter it by pillar or owner.

![Board view](docs/screenshots/board-view.png)

### Map

A zoomable radial graph with the central entity in the middle. Solid lines show hierarchy and dashed lines show planned internal links. Colour it by intent, status or section, drag nodes to rearrange them, and export it as SVG or PNG.

![Map view](docs/screenshots/knowledge-graph.png)

Hovering over a topic brings its direct connections forward:

![Map view with one topic's connections highlighted](docs/screenshots/knowledge-graph-hover.png)

### Audit

Matches a live site to the map, showing topics with a page, topics not yet published, and pages the map doesn't cover. It can also compare up to three competitors and import Search Console data.

![Coverage audit](docs/screenshots/audit-view.png)

### Keyword import

Paste a list, or a CSV from Ahrefs, Semrush or Search Console. Up to 1,000 keywords are grouped into pages before you place them in the map.

![Keyword import dialog](docs/screenshots/keyword-import.png)

## Architecture

One router built on the standard Web `Request` and `Response` types serves every environment, so there is a single API implementation.

```mermaid
flowchart LR
    UI["React app<br/>Zustand, D3, dnd-kit"] <--> LS[("Browser localStorage")]
    UI -->|"/api/topical-map/*"| Host
    subgraph Host["One of three hosts"]
        Vite["Vite middleware<br/>vite.config.ts"]
        Node["Node server<br/>server.mjs"]
        Fn["Netlify Function"]
    end
    Host --> Router["server/router.ts"]
    Router --> Guard["Validation, bot check,<br/>sessions, daily limits"]
    Guard --> KV[("KV: Upstash,<br/>Netlify Blobs or memory")]
    Guard --> DS["DeepSeek"]
    Guard --> DFS["DataForSEO"]
    Guard --> Site["Sitemap fetcher"]
```

| Layer | Choice | Why |
| --- | --- | --- |
| UI | React 18, Vite 6, Tailwind CSS 3 | Table, board, map, audit and larger dialogs load on demand |
| State | Zustand with persist, plus Zundo | Undo history covers the map only, not selection or filters |
| Graph | `d3-hierarchy`, `d3-zoom`, `d3-shape`, `d3-selection` | D3 handles layout and zoom while React renders the SVG |
| Validation | `zod/mini` | Smaller bundle than full Zod; used on both client and server |
| Providers | Plain `fetch` | No vendor SDKs |

## Data model and storage

A map is one normalised document, `TopicalMapDoc` in [`src/app/model.ts`](src/app/model.ts):

```ts
interface TopicalMapDoc {
  schemaVersion: 2;
  id: string;
  name: string;
  centralEntity: string;      // the one thing the site is about
  sourceContext: string;      // what the site is and how it earns money
  businessType: 'local' | 'saas' | 'ecommerce' | 'affiliate' | 'publisher' | 'other';
  audience: string;
  location: string;
  urlStructure: 'nested' | 'pillar' | 'flat';
  locale: { country: string; language: string };
  rootIds: string[];
  nodes: Record<string, MapNode>;
  links: InternalLink[];
  createdAt: string;
  updatedAt: string;
}
```

- **Type follows depth.** Depth 0 is a pillar, 1 a cluster and 2 a supporting topic. Nothing nests deeper; deeper imports are lifted to the third level.
- **Edits are pure functions.** [`tree-ops.ts`](src/app/tree-ops.ts) returns a new document, or `null` when nothing changed.
- **Undo keeps 100 steps.** A whole AI generation counts as one.

Everything lives in `localStorage`, normally limited to around 5 MB per site:

| Key (prefix `topical-map-builder:`) | Contents |
| --- | --- |
| `v2` | The open map |
| `library`, `library:<id>` | Index of other saved maps, and each map |
| `backup` | Copy taken before a map is replaced or cleared |
| `unreadable` | Data that failed validation, kept rather than discarded |
| `ui` | View, colour mode, collapsed rows, map size |
| `serps` | Up to 2,000 cached search results |
| `audit` | Site and competitor URLs for up to five maps |
| `v1` | Legacy format, migrated on first load |

Clearing browser data deletes the maps. Export JSON for a lossless backup.

## How the main features work

### Map generation

| Size | Pillars | Clusters per pillar | Articles per cluster | Total |
| --- | --- | --- | --- | --- |
| Small | 3 | 3 | 2 | 30 |
| Medium | 4 | 4 | 4 | 84 |
| Large | 6 | 5 | 5 | 186 |

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant D as DeepSeek
    B->>A: POST /plan
    A->>D: Plan pillars
    A-->>B: session token
    D-->>A: streamed JSON
    A-->>B: meta, pillar, pillar…
    par Up to 3 pillars at once
        B->>A: POST /expand (session token)
        A->>D: Write clusters and articles
        A-->>B: item, item…
    end
    A-->>B: done (with usage and cost)
```

[`json-stream.ts`](server/json-stream.ts) emits each item as soon as its JSON closes, so the map grows while the model is writing. Each pillar gets its own request to stay within serverless time limits. If the limit is reached, the finished items are kept and the result is marked as truncated. Repeated titles are removed on the server before they count towards a level's limit.

### Priority score

`100 × demand × value × ease`, rounded:

- **Demand:** `log10(volume + 1) / 5`, capped at 1, so 100,000 searches a month scores in full.
- **Value:** 1 for core pages, 0.7 for outer pages.
- **Ease:** `1 − 0.8 × KD / 100`, or 0.6 when difficulty is unknown.

Topics without volume have no score.

### Keyword grouping

With search results available, keywords join the highest-volume keyword's page when their top 10s share at least three URLs by default. Without them, keywords are grouped by wording, ignoring word order, simple plurals and filler words.

### Internal links

The planner links each page to its parent, its children and its neighbours at the same level. It also links outer pages to a core page in the same pillar. Links added by hand survive re-planning.

### Site matching

Pages are matched to topics by exact URL, then slug, then word overlap, with a small boost when the folder matches the parent topic. Matches need a score of at least 0.6, and each page goes to one topic only. Home pages, assets, tag archives, account pages, pagination and URLs with query strings are ignored.

Search Console data also flags pages to refresh. A page needs at least 100 impressions, and either ranks around positions 5–20 or ranks higher with less than half the expected click-through rate.

### Import, export and sharing

| Format | Import | Export |
| --- | --- | --- |
| JSON | Yes | Yes, lossless |
| CSV | Yes (`,` `;` or tab) | Yes |
| Markdown or indented outline | Yes | Yes |
| OPML | Yes | Yes |
| Internal link plan (CSV) | No | Yes |
| Content briefs (Markdown) | No | Yes |
| SVG and PNG | No | Yes, from the Map view |

Share links hold the whole map, compressed with `lz-string`, after the `#` in the URL. Browsers don't send that part to the server. Anyone with the link can read the map, including its notes and owners. Briefs and Search Console figures are left out to keep links short.

## API reference

All routes start with `/api/topical-map`. Request bodies are JSON, limited to 64 KB, and defined in [`server/schemas.ts`](server/schemas.ts).

| Route | Purpose | Response | Cached for |
| --- | --- | --- | --- |
| `GET /status` | Available features, Turnstile key, maps left today | JSON | Not cached |
| `POST /plan` | Pillars for a seed keyword | NDJSON stream | 7 days |
| `POST /expand` | Fill a pillar's clusters (`fill`) or add children (`more`) | NDJSON stream | 7 days |
| `POST /metrics` | Volume, KD, CPC and intent, up to 300 keywords | JSON | 30 days; 7 if unknown |
| `POST /serp` | Top 10 results, up to 20 keywords | JSON | 14 days |
| `POST /brief` | Content brief for one page | JSON | 7 days |
| `POST /sitemap` | A site's page URLs, up to 5,000 from 25 files | JSON | 6 hours |

### Example

```bash
curl -N http://localhost:5173/api/topical-map/plan -H 'content-type: application/json' -d '{"seed":"espresso machines","size":"small","businessType":"affiliate","sourceContext":"Espresso equipment reviews","locale":{"country":"GB","language":"en"},"existingPillars":[]}'
```

This needs `DSEEK`, and a `turnstileToken` if Turnstile is on. The response has one JSON object per line (values shortened here):

```json
{"type":"session","token":"…","exp":1767100000000}
{"type":"meta","centralEntity":"…"}
{"type":"pillar","item":{"title":"…","targetKeyword":"…","intent":"commercial","section":"core","children":[]}}
{"type":"done","cached":false,"truncated":false,"usage":{"model":"…","costUsd":0.001}}
```

`/expand` sends `cluster` events in `fill` mode and `item` events in `more` mode. Streams can also contain `ping` and `error`. An error after streaming starts arrives as an event, because the HTTP status is already 200.

### Errors

Errors from the handlers use `{ "code": "…", "message": "…" }`. The router's own 404 and most 405 responses use `{ "error": "…" }`.

| Status | Codes |
| --- | --- |
| 400 | `bad_request`, `unsupported_country`, `bad_site`, `blocked_site` |
| 403 | `verification_failed` |
| 404 | `no_sitemap` |
| 413 | `too_large` |
| 429 | `rate_limited` (visitor), `budget_reached` (whole site); both include `retryAfter` in seconds |
| 500 | `data_failed`, `unreachable` |
| 502 | `ai_failed`, `refused`, `data_failed`, `unreachable` |
| 503 | `ai_disabled`, `data_disabled`, `ai_unavailable`, `ai_busy`, `ai_failed`, `data_busy`, `data_unavailable` |

## Configuration

Every variable is optional. `npm run dev` and `npm run preview` read `.env`; `npm start` does not (see [Node.js](#nodejs)).

### AI

| Variable | Default | Purpose |
| --- | --- | --- |
| `DSEEK` | None | DeepSeek API key |
| `TOPICAL_MAP_MODEL` | `deepseek-flash` | Model for everything |
| `TOPICAL_MAP_PLAN_MODEL` | `TOPICAL_MAP_MODEL` | Model for pillars and new clusters |
| `TOPICAL_MAP_FILL_MODEL` | `TOPICAL_MAP_MODEL` | Model for filling and briefs |
| `TOPICAL_MAP_PLAN_EFFORT` | `low` | Reasoning effort: `none`, `low`, `high` or `max` |
| `TOPICAL_MAP_FILL_EFFORT` | `none` | As above, for `/expand` and briefs |
| `TOPICAL_MAP_DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | Alternative endpoint |
| `TOPICAL_MAP_PRICES` | Built in | JSON price override; format in [`pricing.ts`](server/pricing.ts) |
| `TOPICAL_MAP_TIME_LIMIT_SECONDS` | `50` | Stop cleanly before the host's own limit |

Reported costs are estimates based on the price table in the code. Check them against DeepSeek's current prices.

### Keyword data, sessions and storage

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | None | DataForSEO credentials |
| `TOPICAL_MAP_SESSION_SECRET` | Derived from `DSEEK` or the DataForSEO password | Signs sessions and hashes visitor IPs |
| `TOPICAL_MAP_STORE` | Automatic | Force `netlify` or `memory` |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | None | Use Upstash Redis |
| `TURNSTILE_SECRET_KEY`, `TURNSTILE_SITE_KEY` | None | Cloudflare Turnstile; set both |

The store is Upstash if configured, then Netlify Blobs on Netlify, then process memory. Memory resets on restart and isn't shared between instances.

### Daily limits

Limits reset at midnight UTC. Set them with `TOPICAL_MAP_<NAME>_PER_VISITOR_PER_DAY` and `TOPICAL_MAP_<NAME>_PER_DAY`.

| `<NAME>` | Per visitor | Whole site |
| --- | --- | --- |
| `MAPS` | 5 | 300 |
| `EXPANDS` | 40 | 1,000 |
| `KEYWORDS` | 1,000 | 20,000 |
| `SERPS` | 150 | 3,000 |
| `BRIEFS` | 20 | 500 |
| `SITEMAPS` | 20 | 500 |

Cached results don't count. A new map's follow-up `/expand` calls are covered by its session, up to the number of pillars plus two.

## Security and abuse protection

- **Keys stay on the server.** The browser only learns which features are on.
- **Sessions:** tokens are signed with HMAC-SHA256, tied to the visitor and valid for 20 minutes. One Turnstile check covers a map's follow-up calls.
- **Rate limits:** counters use a keyed hash of the visitor's IP, never the IP itself. If the counter store fails, the request is refused rather than spending money unchecked.
- **Sitemap fetching (SSRF):** only HTTP(S) on ports 80 and 443, with no IP addresses, embedded logins or internal hostnames. Every resolved address must be public, and each of up to three redirects is checked again. Responses are limited to 10 MB and 8 seconds. The check and the request resolve DNS separately, so block private networks at the host too if this matters to you.
- **CSV exports:** cells starting with `=`, `+`, `-`, `@`, a tab or a carriage return are prefixed so spreadsheets don't run them as formulas.
- **Headers:** [`netlify.toml`](netlify.toml) sets `X-Frame-Options`, `X-Content-Type-Options` and `Referrer-Policy`. The Node server doesn't, so set them at your proxy.

**Third parties:** prompts go to DeepSeek and keywords to DataForSEO when those are on. Fonts load from Google Fonts. [`analytics.ts`](src/app/analytics.ts) sends events to Plausible or PostHog only if you add their script to the page; neither is included.

## Design system

Colours are RGB variables in [`src/index.css`](src/index.css), exposed as Tailwind classes in [`tailwind.config.js`](tailwind.config.js).

| Role | Value |
| --- | --- |
| Background | `#f5f5f5` |
| Ink | `#202020` |
| Accent (bronze) | `#816729` |
| Signal (orange) | `#ff682c` |
| Headings | Host Grotesk |
| Body | Inter |

The `.theme-ink` class switches the same variables to a dark surface, used for the inspector and selected rows. Intent, status and section colours are fixed values in `model.ts` so exported images keep them. The editor needs a window at least 1024px wide; smaller screens show a message instead.

## Deployment

### Netlify

Connect the repository. [`netlify.toml`](netlify.toml) sets the build command, publish folder, functions folder and headers. Add any keys as environment variables in the site settings. Limits and caching use Netlify Blobs unless Upstash is configured.

### Node.js

```bash
npm run build
```

```bash
PORT=8765 npm start
```

To load a `.env` file, start the server directly:

```bash
node --env-file=.env server.mjs
```

- Install dev dependencies too: the server uses `tsx` to run the TypeScript API.
- Limits identify visitors by the connecting address. Behind a reverse proxy, everyone shares the proxy's address and therefore one visitor allowance.
- With the memory store, run a single instance. Use Upstash for more.

## Project structure

```text
├── index.html                  Page shell and fonts
├── server.mjs                  Standalone Node server
├── vite.config.ts              Vite config and API middleware
├── netlify.toml                Netlify build and headers
├── netlify/functions/          Netlify entry point
├── docs/screenshots/           Images in this README
├── server/
│   ├── router.ts               Routes requests to handlers
│   ├── handlers.ts             Status, plan, expand; validation and limits
│   ├── data-handlers.ts        Metrics, search results, briefs
│   ├── audit-handlers.ts       Sitemap
│   ├── guard.ts                Sessions, Turnstile, visitor hashing
│   ├── kv.ts                   Upstash, Netlify Blobs and memory stores
│   ├── deepseek.ts             Streaming DeepSeek client
│   ├── dataforseo.ts           DataForSEO client
│   ├── site-fetch.ts           Guarded sitemap fetching and parsing
│   ├── json-stream.ts          Incremental JSON parser
│   ├── prompts.ts              Prompts, map sizes, prompt version
│   ├── schemas.ts              Request validation and output cleaning
│   ├── pricing.ts              Cost estimates
│   └── locations.ts            Country codes for DataForSEO
└── src/
    ├── index.css               Design tokens
    └── app/
        ├── TopicalMapBuilder.tsx   App shell, header, view switching
        ├── GeneratePanel.tsx       Seed form and site details
        ├── BranchArt.tsx           Start screen artwork
        ├── Outline.tsx, OutlineRow.tsx
        ├── TableView.tsx, BoardView.tsx, MapView.tsx, AuditView.tsx
        ├── DetailPanel.tsx, PageSections.tsx   Inspector
        ├── Dialogs.tsx, KeywordImportDialog.tsx
        ├── model.ts                Types, labels, validation
        ├── store.ts                Stores, persistence, undo
        ├── tree-ops.ts             Pure tree operations
        ├── projects.ts             Saved map library
        ├── generation.ts, ai.ts    AI generation and stream client
        ├── templates.ts            Business-type templates
        ├── data.ts                 Metrics, overlap, briefs, links
        ├── seo.ts                  Scores, URLs, links, grouping
        ├── audit.ts                Site matching and Search Console
        └── io.ts                   Import, export, share links
```

## Testing

```bash
npm test
```

Tests run in Vitest with jsdom. Network calls and DNS are faked, so no keys are needed. To run one file:

```bash
npx vitest run server/__tests__/server.test.ts
```

| File | Covers |
| --- | --- |
| `server/__tests__/server.test.ts` | Generation, sessions, Turnstile, limits |
| `server/__tests__/data.test.ts` | Metrics, search results, briefs, caching |
| `server/__tests__/audit.test.ts` | Sitemap parsing and SSRF checks |
| `src/app/__tests__/core.test.ts` | Tree operations and stores |
| `src/app/__tests__/seo.test.ts` | Scores, links, grouping |
| `src/app/__tests__/audit.test.ts` | Site matching and Search Console |
| `src/app/__tests__/*.test.tsx` | Generation flow, views, dialogs, inspector |

## License

[MIT](LICENSE)
