# Topical Map Builder

A standalone, full-stack TypeScript application for semantic SEO topical authority planning (based on the GÜBÜR framework). It provides hierarchical pillar → cluster → supporting topic modeling, streaming AI map generation, live keyword metrics and SERP overlap detection, content briefs, internal linking plans, sitemap/GSC auditing, a Kanban production board, and multi-format exports.

Templates, outline editing, the D3 radial map, table/board views, GSC CSV auditing, shareable URLs, and all exports work out of the box with **no API keys**. Optional integrations unlock AI generation/briefs via **DeepSeek** and live keyword/SERP intelligence via **DataForSEO**.

---

## Table of Contents

- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Core Features](#core-features)
- [API Reference](#api-reference)
- [Security & Abuse Protection](#security--abuse-protection)
- [Getting Started](#getting-started)
- [Configuration & Environment Variables](#configuration--environment-variables)
- [Deployment](#deployment)
- [Project Structure](#project-structure)
- [Testing](#testing)

---

## Screenshots

### Interactive Knowledge Graph
Draggable obsidian dot-grid canvas with glowing orbs, horizontal pill labels, curved Bezier edges, dashed internal-link arcs, single-pillar 360° centering, and exact full-viewport height (seed keyword bar hidden on the `Map` tab).

![Knowledge Graph View](docs/screenshots/knowledge-graph.png)

### Hover Focus Highlighting
Hovering any node highlights that topic, its direct neighbors, and connecting edges while smoothly dimming the rest of the graph. Grabbing any orb or pill label drags that node independently with live edge updates and a `Reset` button.

![Knowledge Graph Hover Focus](docs/screenshots/knowledge-graph-hover.png)

### Compact Tabbed Inspector (`Details` & `SEO`)
Right-hand inspector split into **Details**, **SEO**, **Brief**, and **Links** tabs with a level badge, parent breadcrumb, and sticky footer actions (`+ Subtopic`, AI expand, `Delete all`).

| Details Tab | SEO Tab |
| --- | --- |
| ![Inspector Details Tab](docs/screenshots/inspector-details.png) | ![Inspector SEO Tab](docs/screenshots/inspector-seo.png) |

### Outline View
Three-level pillar → cluster → supporting hierarchy with drag-and-drop reordering, role badges, intent indicators, search, and filters.

![Outline View](docs/screenshots/outline-view.png)

### Metrics Table & Kanban Board

| Metrics Table | Kanban Production Board |
| --- | --- |
| ![Metrics Table View](docs/screenshots/table-view.png) | ![Kanban Board View](docs/screenshots/board-view.png) |

### Sitemap & GSC Audit View
Map live URLs and Google Search Console CSV data against your planned topical authority tree to track coverage and spot content gaps.

![Audit View](docs/screenshots/audit-view.png)

---

## Architecture

The project uses a single framework-agnostic Web `Request`/`Response` router ([`server/router.ts`](server/router.ts)) mounted across three runtimes without duplicating logic:

```mermaid
flowchart LR
    UI["React + Vite Studio UI<br/>(Zustand + Zundo + D3 + dnd-kit)"] -->|"/api/topical-map/*"| Router["server/router.ts<br/>(Web Request / Response)"]

    subgraph Runtimes["Deployment & Dev Runtimes"]
        Vite["Vite Dev / Preview<br/>Middleware (vite.config.ts)"]
        Node["Standalone Node Server<br/>(server.mjs)"]
        Netlify["Netlify Function<br/>(netlify/functions/topical-map-api.mts)"]
    end

    Vite --> Router
    Node --> Router
    Netlify --> Router

    Router --> DeepSeek["DeepSeek API<br/>(Streaming NDJSON)"]
    Router --> DataForSEO["DataForSEO API<br/>(Metrics & SERP Top 10)"]
    Router --> Sitemap["SSRF-Safe Sitemap Fetcher<br/>(server/site-fetch.ts)"]
    Router --> KV["KV Layer (server/kv.ts)<br/>Upstash Redis / Netlify Blobs / Memory"]
```

### Key Technical Choices

- **Frontend State & Persistence**: Normalized tree document (`TopicalMapDoc`) managed by **Zustand** (`useMapStore` and `useUiStore`) with **Zundo** temporal middleware for undo/redo history, separated from ephemeral UI state.
- **Validation**: Uses `zod/mini` across both client models ([`src/app/model.ts`](src/app/model.ts)) and server request/output validation ([`server/schemas.ts`](server/schemas.ts)) to keep the client bundle lean while enforcing strict schema bounds.
- **Code Splitting**: Heavy views (`MapView` with D3, `TableView`, `BoardView`, `AuditView`, `KeywordImportDialog`, `MapsDialog`) are lazy-loaded via `React.lazy`.
- **Streaming Protocol**: AI plan and expansion endpoints stream **newline-delimited JSON (NDJSON)** with incremental JSON item parsing ([`server/json-stream.ts`](server/json-stream.ts)) and periodic keep-alive pings to avoid serverless idle timeouts.
- **Zero-Config KV Layer**: [`server/kv.ts`](server/kv.ts) automatically selects **Upstash Redis** when configured, **Netlify Blobs** when running on Netlify (using conditional ETags for atomic counter increments), or in-process **MemoryKv** for single-node/local runs.
- **Cost & Usage Tracking**: [`server/pricing.ts`](server/pricing.ts) models DeepSeek peak/off-peak UTC pricing per million tokens (cache hit, cache miss, and output tokens), with runtime override support via `TOPICAL_MAP_PRICES`.

---

## Core Features

### 1. Five Synchronized Studio Views + Tabbed Inspector
- **Obsidian Studio UI**: Monochrome dark studio design system (`#000000` canvas, `#08080a` frosted panels, `#0d0d10` inputs, `Inter` & `JetBrains Mono` typography, pill segmented view switcher, thin custom scrollbars, and inline SVG favicon).
- **Outline View**: Three-level hierarchy (`pillar` depth 0 → `cluster` depth 1 → `supporting` depth 2) with drag-and-drop reordering (`@dnd-kit`), inline editing, keyboard navigation, intent/status/section filtering, and collapse/expand controls.
- **Metrics Table**: Sortable/filterable view displaying target keyword, search volume, total cluster volume, keyword difficulty (KD), CPC, data-derived intent, priority score, owner, publish date, and GSC performance metrics.
- **Kanban Board**: Workflow board grouped by production status (`idea`, `planned`, `briefed`, `writing`, `published`, `refresh`).
- **Interactive Knowledge Graph (`MapView`)**: Full-viewport draggable node graph (`d3-hierarchy`, `d3-zoom`) on a dot-grid canvas with glowing orbs, horizontal pill labels (single-pillar 360° centering, zero center overlap), live curved Bezier edges, hover focus highlighting, dashed internal-link arcs, color-coding by intent/status/section, `Reset` layout button, and SVG/PNG exports.
- **Audit View**: Sitemap and Google Search Console (GSC) CSV auditing to map live URLs to topical nodes, track coverage progress, and identify content gaps.
- **Compact Tabbed Inspector (`DetailPanel`)**: Viewport-bounded right-hand panel organized into **Details**, **SEO**, **Brief**, and **Links** tabs with subtle count/dot badges, compact level/breadcrumb header, and a sticky action footer (`+ Subtopic`, AI expand, `Delete all`).

### 2. AI Generation & Expansion Pipeline
- **Map Size Presets**: `small` (~30 topics, 3 clusters/pillar), `medium` (~80 topics, 4 clusters/pillar), and `large` (~190 topics, 5 clusters/pillar).
- **Business Context Modeling**: Tailors prompts to `local`, `saas`, `ecommerce`, `affiliate`, `publisher`, or `other` sites with source context, audience, location, and locale (`country` / `language`).
- **Two-Stage Streaming Flow**:
  1. `/plan` streams the pillar and cluster skeleton and issues a short-lived HMAC-signed session token.
  2. `/expand` fills supporting topics per pillar/cluster (`mode: 'fill'`) or adds more children to a specific node (`mode: 'more'`).
- **Deduplication**: Server-side normalization and Unicode-aware `dedupe()` prevent duplicate titles from consuming level slots.

### 3. Keyword Data, SERP Overlap & Content Briefs
- **Keyword Metrics**: Fetches search volume, KD, CPC, and intent via DataForSEO with per-keyword caching (30 days found, 7 days unknown).
- **SERP Top 10 & Overlap Detection**: Queries live SERP results in parallel batches (cached 14 days) to flag keyword cannibalization / overlapping intent across nodes.
- **Content Briefs & Internal Linking**: Generates structured Markdown briefs (optionally enriched with the live top 10 SERP) and automated internal link matrix plans.

### 4. Import, Export & Sharing
- **Exports**:
  - **JSON** (lossless full `TopicalMapDoc`)
  - **CSV** (UTF-8 with BOM, RFC 4180 compliant, formula-injection neutralized)
  - **Markdown** (structured outline and combined briefs)
  - **OPML** (compatible with mind-mapping tools)
  - **Link Matrix CSV** (internal linking plan export)
- **Imports**: Paste/upload outlines, JSON, CSV (auto-detects `,`, `;`, or `\t` delimiters), and keyword lists.
- **Shareable Links**: Compresses maps into the URL hash using `lz-string` for stateless sharing.

---

## API Reference

All endpoints are served under `/api/topical-map/*`:

| Endpoint | Method | Description | Caching / TTL |
| --- | --- | --- | --- |
| `/api/topical-map/status` | `GET` | Reports available capabilities (`ai`, `data`, `sites`), Turnstile site key, and remaining daily quota. | `no-store` |
| `/api/topical-map/plan` | `POST` | Streams NDJSON pillar/cluster plan events for a seed keyword and business context. Issues session token. | 7 days (result cache) |
| `/api/topical-map/expand` | `POST` | Streams NDJSON supporting topics (`mode: "fill"` or `"more"`) using an active session token. | 7 days (result cache) |
| `/api/topical-map/metrics` | `POST` | Returns DataForSEO volume, KD, CPC, and intent for normalized keywords. | 30 days found / 7 days miss |
| `/api/topical-map/serp` | `POST` | Fetches live top 10 organic SERP results for keyword overlap detection. | 14 days |
| `/api/topical-map/brief` | `POST` | Generates a structured content brief via DeepSeek, enriched with live SERP data when available. | 7 days |
| `/api/topical-map/sitemap` | `POST` | Parses a public site's sitemap(s) (up to 5,000 URLs / 25 files) and returns only URLs, never page HTML. | 6 hours |

---

## Security & Abuse Protection

- **SSRF-Safe Sitemap Fetcher** ([`server/site-fetch.ts`](server/site-fetch.ts)):
  - Allows only `http:` and `https:` on ports `80`/`443` with no embedded credentials.
  - Blocks raw IP literals, single-label hostnames, and internal suffixes (`.local`, `.localhost`, `.internal`, `.home.arpa`, `.lan`, `.intranet`, `.corp`).
  - Resolves DNS and rejects private, loopback, link-local, CGNAT, multicast, documentation, and IPv4-mapped IPv6 ranges.
  - Re-validates every redirect hop (max 3 hops) with streaming byte caps and timeouts.
- **Session & Bot Protection** ([`server/guard.ts`](server/guard.ts)):
  - Optional Cloudflare Turnstile verification; one verified check mints a 20-minute HMAC-SHA256 signed session token covering follow-up calls.
  - Visitor IPs are never stored in plain text — rate limiting keys use HMAC-SHA256 hashes (`visitorId`).
  - Timing-safe signature verification and 64 KB request body cap.
- **Output Safety**: CSV exports prefix leading `=`, `+`, `-`, `@`, `\t`, or `\r` cells with `'` to prevent spreadsheet formula injection.
- **Security Headers**: [`netlify.toml`](netlify.toml) sets `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin`.

---

## Getting Started

```bash
npm install
npm run dev
```

Open `http://localhost:5173`. To enable optional AI generation and live keyword/SERP metrics, copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

### Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server with local `/api/topical-map/*` streaming middleware |
| `npm run build` | Type-check (`tsc --noEmit`) and build production assets into `dist/` |
| `npm run preview` | Preview the production build with local API middleware |
| `npm start` | Run the standalone Node production server (`server.mjs`, default port `8765`) |
| `npm test` | Run the Vitest test suite (frontend + server) |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run typecheck` | Run TypeScript type checking without emitting files |

---

## Configuration & Environment Variables

All environment variables are optional.

### AI Generation (DeepSeek)

| Variable | Default | Description |
| --- | --- | --- |
| `DSEEK` | — | DeepSeek API key enabling AI planning, expansion, and briefs |
| `TOPICAL_MAP_MODEL` | `deepseek-flash` | Default model for planning and filling |
| `TOPICAL_MAP_PLAN_MODEL` | `TOPICAL_MAP_MODEL` | Model override for `/plan` |
| `TOPICAL_MAP_FILL_MODEL` | `TOPICAL_MAP_MODEL` | Model override for `/expand` |
| `TOPICAL_MAP_PLAN_EFFORT` | `low` | Reasoning effort for `/plan` (`none`, `low`, `high`, `max`) |
| `TOPICAL_MAP_FILL_EFFORT` | `none` | Reasoning effort for `/expand` (`none`, `low`, `high`, `max`) |
| `TOPICAL_MAP_DEEPSEEK_BASE_URL` | DeepSeek default | Custom OpenAI-compatible base URL |
| `TOPICAL_MAP_PRICES` | Built-in table | JSON override for per-million-token peak/off-peak cost tracking |
| `TOPICAL_MAP_TIME_LIMIT_SECONDS` | `50` | Clean streaming shutdown limit (fits inside Netlify's 60s limit) |

### Keyword & SERP Data (DataForSEO)

| Variable | Default | Description |
| --- | --- | --- |
| `DATAFORSEO_LOGIN` | — | DataForSEO API login |
| `DATAFORSEO_PASSWORD` | — | DataForSEO API password |

### Store & Security

| Variable | Default | Description |
| --- | --- | --- |
| `TOPICAL_MAP_SESSION_SECRET` | Derived from API key | Dedicated HMAC-SHA256 secret for session tokens and visitor IDs |
| `TOPICAL_MAP_STORE` | Auto-detect | Force KV backend: `upstash`, `netlify`, or `memory` |
| `UPSTASH_REDIS_REST_URL` | — | Upstash Redis REST endpoint |
| `UPSTASH_REDIS_REST_TOKEN` | — | Upstash Redis REST token |
| `TURNSTILE_SECRET_KEY` | — | Cloudflare Turnstile server secret |
| `TURNSTILE_SITE_KEY` | — | Cloudflare Turnstile public site key (also checks `PUBLIC_TURNSTILE_SITE_KEY`) |

### Daily Rate Limits

| Variable | Default |
| --- | --- |
| `TOPICAL_MAP_MAPS_PER_VISITOR_PER_DAY` / `TOPICAL_MAP_MAPS_PER_DAY` | `5` / `300` |
| `TOPICAL_MAP_EXPANDS_PER_VISITOR_PER_DAY` / `TOPICAL_MAP_EXPANDS_PER_DAY` | `40` / `1000` |
| `TOPICAL_MAP_KEYWORDS_PER_VISITOR_PER_DAY` / `TOPICAL_MAP_KEYWORDS_PER_DAY` | `1000` / `20000` |
| `TOPICAL_MAP_SERPS_PER_VISITOR_PER_DAY` / `TOPICAL_MAP_SERPS_PER_DAY` | `150` / `3000` |
| `TOPICAL_MAP_BRIEFS_PER_VISITOR_PER_DAY` / `TOPICAL_MAP_BRIEFS_PER_DAY` | `20` / `500` |
| `TOPICAL_MAP_SITEMAPS_PER_VISITOR_PER_DAY` / `TOPICAL_MAP_SITEMAPS_PER_DAY` | `20` / `500` |

---

## Deployment

### Netlify

Connect this repository to Netlify. [`netlify.toml`](netlify.toml) automatically:
1. Runs `npm run build` and publishes `dist/`.
2. Bundles [`netlify/functions/topical-map-api.mts`](netlify/functions/topical-map-api.mts) with `esbuild` at `/api/topical-map/*`.
3. Uses Netlify Blobs automatically for rate limiting and response caching unless Upstash Redis is configured.

Add any optional API keys in the Netlify site environment variables.

### Standalone Node.js

```bash
npm install
npm run build
PORT=8765 npm start
```

[`server.mjs`](server.mjs) serves static assets from `dist/` (with SPA fallback) and streams `/api/topical-map/*` responses via the shared router using `tsx/esm/api`.

---

## Project Structure

```text
├── docs/screenshots/         # README gallery screenshots
├── netlify/functions/
│   └── topical-map-api.mts   # Netlify Function entrypoint (/api/topical-map/*)
├── server/
│   ├── router.ts             # Unified Web Request/Response API router
│   ├── handlers.ts           # /status, /plan, /expand streaming handlers + guard/KV orchestration
│   ├── data-handlers.ts      # /metrics, /serp, /brief handlers
│   ├── audit-handlers.ts     # /sitemap handler
│   ├── deepseek.ts           # Streaming DeepSeek client
│   ├── dataforseo.ts         # DataForSEO keyword overview & SERP client
│   ├── site-fetch.ts         # SSRF-safe sitemap/robots.txt fetcher & gzip/XML parser
│   ├── guard.ts              # HMAC session tokens, Turnstile, visitor hashing, rate limiting
│   ├── kv.ts                 # Upstash Redis / Netlify Blobs / Memory KV adapter
│   ├── json-stream.ts        # Incremental NDJSON streaming parser
│   ├── prompts.ts            # Versioned system/user prompts & size presets
│   ├── schemas.ts            # zod/mini request validation & output deduplication
│   ├── pricing.ts            # Peak/off-peak DeepSeek cost estimator
│   ├── locations.ts          # DataForSEO location code lookup
│   └── __tests__/            # Server unit tests (audit, data, server)
├── src/app/
│   ├── TopicalMapBuilder.tsx # Top-level workspace shell, toolbar, lazy views
│   ├── store.ts              # Zustand + Zundo undo/redo stores
│   ├── model.ts              # Normalized TopicalMapDoc schema & vocabulary
│   ├── Outline.tsx           # Hierarchical drag-and-drop outline view
│   ├── TableView.tsx         # Sortable/filterable metrics table
│   ├── BoardView.tsx         # Kanban production board
│   ├── MapView.tsx           # D3 radial hierarchy visualization
│   ├── AuditView.tsx         # Sitemap & GSC CSV coverage audit
│   ├── DetailPanel.tsx       # Node editor, brief viewer, link manager
│   ├── GeneratePanel.tsx     # AI/template generation controls
│   ├── io.ts                 # JSON, CSV, Markdown, OPML, URL hash import/export
│   ├── seo.ts                # Priority scoring, URL paths, briefs, link matrix
│   ├── data.ts               # Client API calls for metrics, SERP overlaps, link plans
│   ├── audit.ts              # URL matching & coverage progress helpers
│   └── __tests__/            # Frontend unit & component tests
├── server.mjs                # Standalone Node production server
├── netlify.toml              # Netlify build, bundler & security header config
├── vite.config.ts            # Vite config with embedded API middleware
└── vitest.config.ts          # Vitest configuration
```

---

## Testing

```bash
npm test
```

The Vitest suite covers:
- **Server (`server/__tests__/`)**: SSRF protections and sitemap parsing (`audit.test.ts`), DataForSEO metrics/SERP/brief caching (`data.test.ts`), streaming generation, session tokens, Turnstile, and rate limits (`server.test.ts`).
- **Frontend (`src/app/__tests__/`)**: Core tree ops and stores (`core.test.ts`), SEO scoring and briefs (`seo.test.ts`), audit matching (`audit.test.ts`), generation flows (`generation.test.tsx`), UI views and dialogs (`ui.test.tsx`, `phase3.test.tsx`, `phase4.test.tsx`).
