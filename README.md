# EcoVate

AI-powered circular-economy platform that turns item photos into verified reuse and recycling plans through a staged scan pipeline.

**Live demo:** https://ecovate.sumitkc74.com.np/

![EcoVate screenshot slideshow](docs/demo.gif)

_Slideshow of the 29 Nov 2026 screenshots, not a screen recording.
A 60–90 second demo video has been recorded following
[docs/demo-video-script.md](docs/demo-video-script.md); its public
link will be added here once uploaded (the raw file stays out of git)._

Built for the **Insforge x Qoder AI Agent Hackathon**, forked from [namumali/EcoVate-Insforge-x-Qoder-AI-Agent-Hackathon](https://github.com/namumali/EcoVate-Insforge-x-Qoder-AI-Agent-Hackathon).

## Team

- Namrata Mali
- Ayush Kumar Gupta
- Ritish Upadhyayula
- Sumit K C

## My Contribution

I implemented the scan pipeline, connecting item scanning with one vision-model call, a local sustainability calculation from published factors, DIY reuse recommendations, and verification so users receive practical and trustworthy actions for each item. The modules under `src/lib/agents` are pipeline stages, not autonomous agents: a scan is one vision call followed by deterministic local calculation, and DIY ideas are a separate model call when the DIY tab opens.

Beyond the hackathon core, I hardened the app for real public use on free tiers:

- **Concurrency** — identical simultaneous requests (scan, DIY generation, material guess, verification) share or serialize instead of double-spending AI quota: in-process in-flight locks (`src/lib/inflight-lock.ts`, `src/lib/diy-inflight.ts`) plus cross-instance database unique indexes (`docs/concurrency-constraints.sql`), because serverless instances cannot see each other's memory. Leaderboard ranking moved into a database RPC (top 20, deterministic microsecond tie-breaking) with a logged fallback to the query path.
- **Caching** — DIY ideas are generated lazily on first open of the DIY tab (never during the scan, so idea failures cannot fail a scan), stored on the scan row, and shared across users through `diy_idea_cache` keyed by packaging + materials, so common items cost zero AI calls after the first generation.
- **Quotas** — every AI attempt is counted in `usage_attempts` before it runs and fails closed on database errors: per-user daily caps (guests 2 scans/day, signed-in 30), a shared 40/day guest pool, a 6/minute per-account limit, a 600/day global AI budget, per-IP guest-account limits, and refunds for failed attempts up to a daily ceiling.
- **Provider fallback** — Gemini first, Groq as fallback at all five AI call sites, with quota backoff: a Gemini 429 arms a 30-minute skip so scans stop burning seconds on a dead quota, and a successful Gemini answer clears it immediately (see [Gemini quota backoff](#gemini-quota-backoff)). On-device OCR (Tesseract.js) and shape detection (TensorFlow.js COCO-SSD) run before the vision call; the vision model stays the authority when specific, on-device checks fill in where it is vague. If both providers fail there are no template ideas — the scan is saved as failed with the photo kept and a one-tap Retry.
- **Verification** — points require a photo of the finished project beside a handwritten one-time 4-character challenge code (the UI asks for a camera photo; the server cannot tell camera from gallery, so the code in the photo is the fresh-evidence check); a confident generated/screen/print verdict blocks the award, gallery uploads in the UI are feedback-only, and one award per project is enforced server-side.
- **Tests and operations** — a regression suite (`npm test`, `tests/regression.test.mjs`) plus staging photo-lifecycle checks, sustained-failure alerting (`alert_events`, webhook/email), and weekly age-encrypted backups of the database and photos through token-only endpoints.

## Features

- **Photo scan** — take a photo or upload one from the gallery; no sign-in needed to try it as a guest.
- **Automatic analysis** — the photo is read in stages: on-device label text (OCR), on-device packaging shape, then AI vision. The vision model stays the authority when it is specific; the on-device checks fill in where it is vague.
- **Material, recyclability, and carbon** — each scan reports the detected materials, a recyclability score, and the estimated carbon footprint of the packaging.
- **DIY upcycling ideas** — the DIY tab generates up to three feasible reuse projects on first open (scan itself never generates ideas) with a difficulty level, materials needed, step-by-step instructions, estimated CO2 saved, an estimated time in minutes, and tools needed. On the results page you can filter them by what you have: under 15 or 30 minutes, no extra supplies, or no cutting. Matching ideas are ranked quickest and simplest first; an idea with no reported time never matches a time filter. When nothing matches, "Generate ideas that fit these filters" asks the AI for a fresh batch constrained by the active filters — one idea refresh, like "Get different ideas" — and the filters still run on the new batch, since the model can miss. You can also tick off the supplies you already own — the picker lists the materials across the ideas, and ideas needing the fewest things you don't have come first, with each card saying what you still need (or that you have everything). Owned supplies sync to your account (guest picks merge into your Google account on sign-in). Supply lists are cleaned before filtering: construction materials, tools, protective gear, and items the project holds are shown separately, and only construction materials count for "no extra supplies". Each idea has a Report issue action (Missing supply, Doesn't fit my packaging, or Unclear step, with optional details) stored with the idea so concrete failures can become regression examples. Each idea also carries photo tips for verification — what must be visible in the finished-project photo. Ideas stored before photo tips existed get them filled in the first time they are opened (one short AI call, counted as a DIY refresh, then stored).
- **Verify and earn points** — pick a project, do it, and verify it with a photo of the finished project beside a handwritten 4-character code shown in the app (the code has no time limit — write it down when you are ready; one award per project). Verified projects earn points on the leaderboard; the points photo must also look like a real physical scene — a confident generated/screen/print verdict blocks the award. Gallery uploads are feedback-only and earn no points. A chosen DIY can be left with "Complete later" and finished from History, or ended. The dashboard Continue card opens the chosen project — materials, tools, and steps with a checklist that is saved to your account and follows you across devices (the browser copy is the instant store; it syncs in the background, and needs the one-time `project_checklists` table created in Supabase before the server copy exists) — and the verify page shows photo tips tailored to that project (for example, the wick and the water reservoir for a self-watering planter) above the generic tips.
- **18+ and photo consent** — every sign-in path (Google and guest) requires confirming 18 or older, and guests confirm again before each photo upload. The automatic pre-check waits for those confirmations, so no photo is uploaded before consent.

![Scan consent](docs/screenshots/scan-consent.png)

_Scan screen showing the 18+ and photo-consent checkboxes before any upload (29 Nov 2026)._

- **Failed scans can be retried** — if the AI cannot analyse a photo, the scan is saved in History as failed, with the photo kept and a Retry action that re-runs the analysis on the same photo. No generic template ideas are ever shown.
- **Dashboard and history** — past scans, impact totals, and the leaderboard, with custom display names and avatars. Leaderboard opt-out is stored server-side (`users.leaderboard_opt_out`, set via `PATCH /api/profile`) and removes you from every leaderboard path, not just your own browser. Deleting a scan or project updates the list at once (see [Instant History deletes](#instant-history-deletes)).
- **Guest or Google sign-in** — use it as a guest, or sign in with Google to keep history across devices. A guest account is deleted when it signs out, and inactive guests are swept after 7 days. When the shared guest pool is exhausted, the app shows when it resets and offers Google sign-in that returns you to the same scan with your work intact.
- **Scan source tags** — Results and History label each scan Manual entry, AI vision, or On-device reading. If both vision providers fail, a one-tap "Continue with these details" confirms the form details manually. Rescanning the same photo dedupes for free unless you corrected the details, which runs a fresh analysis.

## How it works

1. A photo is uploaded from the scan page.
2. Once the 18+ and photo-consent confirmations are given, a pre-check runs: label text is read on-device with OCR, the packaging shape is detected on-device, and the server guesses the material — the shape guess rides along in that first guess call for the vision model to confirm or correct.
3. AI vision identifies the product, materials, and packaging type — Gemini first, Groq as the fallback. the live demo sets `GEMINI_MODEL=gemini-3.5-flash-lite` for its larger free quota, with Groq fallback and quota backoff (see [Gemini quota backoff](#gemini-quota-backoff)).
4. The results page shows the material breakdown (or "Recyclability unknown" when the material cannot be determined), recyclability score, and carbon footprint; DIY ideas generate when the DIY tab is first opened, served from a shared cache for common packaging + materials when available.
5. The user picks a project, completes it, and verifies it with a photo of the finished project beside the handwritten challenge code to score points.

![Verify with the challenge code](docs/screenshots/verify-challenge.png)

_Verification: finished project beside the handwritten 4-character challenge code (29 Nov 2026)._

The pipeline stages live in `src/lib/agents`: the coordinator runs the scan, the vision stage makes the one vision-model call that reads the photo, the research stage is a local calculation over the published factor table in `src/lib/emission-factors.ts` (no lookup, no model call), and the DIY stage writes the reuse projects in a separate model call. If the AI cannot analyse a photo, the scan is saved in History as a failed scan — the photo is kept, the error is shown, and Retry re-runs the analysis on the same photo. There are deliberately no fallback template ideas: a scan with no AI-made ideas is not a scan at all.

## Architecture

```mermaid
flowchart TD
    subgraph Client["Browser (Next.js client)"]
        UI["Pages: landing, login, scan,<br/>results, dashboard, history, verify"]
        OCR["On-device OCR<br/>Tesseract.js"]
        SHAPE["On-device shape detection<br/>TensorFlow.js COCO-SSD"]
        UI --> OCR
        UI --> SHAPE
    end

    subgraph Server["Next.js API routes (server)"]
        API["API routes<br/>src/app/api/*"]
        AGENTS["Agents: coordinator, vision,<br/>research, DIY (src/lib/agents)"]
        QUOTA["Quota + concurrency guard<br/>usage_attempts, in-flight locks"]
        API --> QUOTA
        API --> AGENTS
    end

    subgraph External["External services"]
        GEMINI["Gemini vision<br/>(primary)"]
        GROQ["Groq vision<br/>(fallback, quota backoff)"]
        GOOGLE["Google OAuth"]
    end

    subgraph Supabase["Supabase"]
        DB[("Postgres<br/>users, scans, user_actions,<br/>usage_attempts, diy_idea_cache,<br/>alert_events, …")]
        STORAGE[("Private storage<br/>user-uploads bucket")]
        AUTH["Auth"]
    end

    UI -->|"HTTPS, session or guest token"| API
    OCR -->|"label text"| API
    SHAPE -->|"shape guess"| API
    AGENTS --> GEMINI
    AGENTS -.->|"on failure / 429 backoff"| GROQ
    API --> DB
    API --> STORAGE
    UI --> GOOGLE
    GOOGLE --> AUTH
    AUTH --> DB
```

Photos live in a private bucket with no permanent public URLs — every render goes through `GET /api/image`. The scan path is Vision → Research only; DIY ideas load separately via `GET /api/diy-ideas` so idea generation can never fail a scan.

### API summary

All routes are under `src/app/api`. Unless noted, callers authenticate with a Supabase session (Google) or a server-signed guest token; the user id always comes from the validated token, never the request body.

| Route | Methods | Purpose |
| --- | --- | --- |
| `/api/scan` | GET, POST | Coordinator endpoint: analyse an uploaded photo (Vision → Research) and save the scan |
| `/api/scan/retry` | POST | Re-run analysis on a failed scan's stored photo, no re-upload |
| `/api/material-guess` | GET, POST | Fast material guess during the scan pre-check (shape guess rides along) |
| `/api/diy-ideas` | GET | DIY ideas for a scan; generates and caches on first open, `?refresh=1` for a new batch |
| `/api/diy-idea-report` | POST | Report a problem with a generated idea (stored on the idea for regression examples) |
| `/api/verify/challenge` | POST | Issue the one-time handwritten code for a verification attempt |
| `/api/verify` | POST | Verify a finished project photo (points mode with code, or feedback-only) |
| `/api/actions` | POST | Log a chosen DIY idea so it can be resumed from dashboard/History |
| `/api/dashboard` | GET, POST | Profile, analytics (RPC with row-paging fallback), server allowances, recent activity |
| `/api/scan-corrections` | POST | Persist validated corrected weight/material split; recalculates footprint + points basis (preview-only until docs/analytics.sql runs) |
| `/api/history` | GET, DELETE | Paged scans and actions; delete a scan or project |
| `/api/leaderboard` | GET | Top 20 by score; `?period=week\|month` for rolling 7/30-day boards from user_actions dates (RPC with fallback); only scores above 0 |
| `/api/profile` | GET, PATCH | Own leaderboard display name and avatar |
| `/api/supplies` | GET, POST | Supplies the user already owns, for idea filtering |
| `/api/project-checklist` | GET, POST | Step checklist for a chosen project, synced across devices |
| `/api/anon-session` | GET, POST | Create a guest identity (server-signed token, 2 scans/day) |
| `/api/migrate-guest` | POST | Move a guest's scans and verifications onto their Google account |
| `/api/adopt-legacy-account` | POST | One-time adoption of history imported from the original hackathon backend |
| `/api/guest` | DELETE | Delete the guest account (on guest sign-out) |
| `/api/account` | DELETE | Delete a Google user's account and all their data |
| `/api/image` | GET | Serve a photo from the private bucket (signed/expiring where required) |
| `/api/backup` | GET | Owner-only full-database JSON export (`X-Backup-Token`) |
| `/api/backup/photos` | GET | Owner-only streamed ZIP of every stored photo (`X-Backup-Token`) |
| `/api/alerts/test` | POST | Owner-only test alert (`X-Backup-Token`) |

### Data model

```mermaid
erDiagram
    users ||--o{ scans : "owns"
    users ||--o{ user_actions : "performs"
    users ||--o{ usage_attempts : "consumes quota"
    scans ||--o{ user_actions : "project chosen / verified"
    diy_idea_cache }o--o{ scans : "ideas reused by packaging + materials"

    users {
        uuid id PK
        text email "Google accounts; null for guests"
        text name "leaderboard display name"
        text avatar_url
        int score "leaderboard points"
        timestamptz created_at
    }
    scans {
        uuid id PK
        uuid user_id FK
        text image_url "private-bucket storage key"
        jsonb materials
        int recyclability_score
        numeric carbon_footprint
        jsonb diy_ideas "generated lazily, stored on the row"
        text scan_error "set when analysis failed; enables Retry"
        timestamptz created_at
    }
    user_actions {
        uuid id PK
        uuid user_id FK
        uuid scan_id FK
        text action_type "e.g. diy_selected, verified"
        int points
        timestamptz created_at
    }
    usage_attempts {
        uuid id PK
        uuid user_id FK
        text kind "scan, verify, material guess, DIY refresh"
        date day "daily quota bucket"
        timestamptz created_at
    }
    diy_idea_cache {
        text cache_key PK "packaging + materials"
        jsonb ideas
        timestamptz created_at
    }
    alert_events {
        uuid id PK
        text route
        text kind "sustained AI failure alerting"
        timestamptz created_at
    }
```

`user_supplies` and `project_checklists` (one row per user / per chosen project) support the supplies picker and cross-device checklists.

### Trade-offs

- **Free tiers first** — the demo runs on Vercel/Supabase/Gemini/Groq free tiers, so quotas, the shared guest pool, provider fallback, and quota backoff are core design, not afterthoughts. The cost: hard daily caps, a Supabase project that pauses after ~7 days of low activity, and per-instance state (Gemini backoff, in-flight locks) that a cold start must re-learn — cross-instance correctness is pushed into database constraints where it matters.
- **No fake results** — when both vision providers fail, the scan is saved as failed with Retry instead of showing template ideas. Honest failure over plausible-looking output, at the cost of an occasionally empty result.
- **Lazy DIY generation** — ideas generate on first opening the DIY tab, not during the scan: scans stay fast and cannot fail on idea generation, at the cost of a short wait on first open (hidden by the shared cache for common packaging).
- **On-device pre-checks** — OCR and shape detection run in the browser before any upload (after consent), improving the vision prompt and filling gaps where the model is vague; the trade-off is client bundle weight and device-dependent speed, so they assist rather than decide.
- **Guest-first access** — no account needed to try it, with a signed token instead of a password; guests get lower caps, are deleted on sign-out, and inactive guests are swept after 7 days. History only becomes durable with Google sign-in (guest work migrates over).
- **Verification friction** — points require a photo beside a handwritten one-time code (the UI asks for a camera photo; the server cannot verify the capture source, so the code is the evidence), and generated/screen/print-looking photos are blocked. More friction than trusting uploads, but the leaderboard stays meaningful.
- **Private photos** — no permanent public URLs; every image render goes through `/api/image`. Slightly more server work per render in exchange for revocable, expiring access.

## Gemini quota backoff

When Gemini's free-tier quota runs out, every scan, guess, and verification would otherwise try Gemini first and burn seconds on the dead attempt before the Groq fallback answered. After a quota rejection (HTTP 429), EcoVate now skips Gemini for 30 minutes and goes straight to Groq. A successful Gemini answer clears the backoff at once, so a recovered quota is picked back up without waiting out the window. Only a 429 arms it — a 5xx, a timeout, or a bad reply never does. The state lives per server instance (a cold start spends one wasted attempt re-learning it), and when Gemini is skipped, Groq gets the full first-attempt timeout instead of the shorter second-opinion one. Implemented in `src/lib/vision/gemini-backoff.ts`, wired into all five Gemini-first call sites: vision, DIY ideas, detail recheck, material guess, and verification.

## Instant History deletes

Deleting a scan or project from History used to wait on a full refetch of the list (auth plus three Supabase queries, about 1.3 seconds even with no history), so the deleted card sat there with a spinner long after the delete had landed. Now the card drops from the list as soon as the delete succeeds, and the totals adjust from the delete response. A silent background refetch still runs to resync the project and pending counts, which are computed from the full actions list and cannot be derived from one page. Implemented in `src/app/history/page.tsx` (`applyLocalDelete`).

![End a project from History](docs/screenshots/history-delete.png)

_Ending a project from History (29 Nov 2026)._

Confirming drops the card from the list at once — no waiting spinner.

## Backups

The database and the stored photos are backed up weekly, encrypted with age. Two token-only endpoints serve them: `GET /api/backup` dumps all four tables as JSON, and `GET /api/backup/photos` streams every file in the private bucket as one ZIP. Both require the `X-Backup-Token` header to match the `BACKUP_TOKEN` env var (see `src/lib/backup/backup-auth.ts`). Photo files themselves are not in the JSON — rows and storage keys only.

## Privacy and legal

- [Privacy Policy](https://ecovate.sumitkc74.com.np/privacy) — what is collected, per-item reasons, and the 18+ rule.
- [Terms of Service](https://ecovate.sumitkc74.com.np/terms)
- [Cookie Policy](https://ecovate.sumitkc74.com.np/cookie) — the real cookies only; no advertising or analytics cookies.
- Third-party terms: see [docs/third-party-review.md](docs/third-party-review.md).

## Screenshots

Captured from the live demo on 29 November 2026. The scan screen shows the 18+ and photo-consent checkboxes (see `docs/screenshots/scan-consent.png` above).

> Note: these screenshots predate the latest interface changes (landing-page sample tabs, dashboard activity/badges/export, results weight correction, extra verify photos) and should be retaken from the live demo before they are relied on as current.

**Welcome**

![Welcome screen](docs/screenshots/home.jpg)

_Signed-out welcome screen with guest and Google sign-in options (29 Nov 2026)._

**Scan packaging**

![Scan packaging](docs/screenshots/scan.jpg)

_Scan page: take or upload a photo of packaging to analyse (29 Nov 2026)._

**Analyzing your photo**

![Analyzing your photo](docs/screenshots/analyzing.jpg)

_Analysis in progress while the photo is read on-device and by AI vision (29 Nov 2026)._

**Scan results**

![Scan results](docs/screenshots/results.jpg)

_Results: detected materials, recyclability score, and estimated carbon footprint (29 Nov 2026)._

**DIY project**

![DIY project](docs/screenshots/diy-project.jpg)

_A chosen DIY upcycling project with materials and steps (29 Nov 2026)._

**Dashboard and leaderboard**

![Dashboard and leaderboard](docs/screenshots/dashboard.jpg)

_Dashboard with impact totals, score, and the leaderboard (29 Nov 2026; predates the server-side opt-out toggle)._

## Tech stack

- Next.js 16.2.1, React 19, TypeScript, Tailwind CSS 4
- Supabase (Postgres database, auth, and storage) as the backend
- Gemini API for vision, with Groq as the free-tier fallback
- Tesseract.js for on-device label reading, TensorFlow.js + COCO-SSD for on-device shape detection

## Getting started

### Prerequisites

- Node.js 20 or later
- npm
- A Supabase project, plus Gemini and Groq API keys (both have free tiers)

### Installation

Clone the repository and install the dependencies:

```bash
git clone https://github.com/Sumitkc74/EcoVate-Insforge-x-Qoder-AI-Agent-Hackathon.git
cd EcoVate-Insforge-x-Qoder-AI-Agent-Hackathon
npm install
```

Create a `.env.local` file in the project root:

```env
NEXT_PUBLIC_SUPABASE_URL=your_supabase_url
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key
SUPABASE_SERVICE_ROLE_KEY=your_supabase_service_role_key
# Dedicated signing secret for guest tokens, image URLs and
# challenge codes (any long random string; different value per
# environment). Until set, signing falls back to the service key.
ECOVATE_SIGNING_SECRET=your_long_random_signing_secret
GEMINI_API_KEY=your_gemini_api_key
GROQ_API_KEY=your_groq_api_key
# Optional: override the Groq vision model (default is qwen/qwen3.8-27b)
GROQ_VISION_MODEL=qwen/qwen3.8-27b
# Optional: override the Gemini model (default is gemini-3.8-flash)
GEMINI_MODEL=gemini-3.8-flash
# Optional: needed only for the backup endpoints (GET /api/backup,
# GET /api/backup/photos)
BACKUP_TOKEN=a-long-random-value
# Optional: webhook for sustained AI failure alerts
ALERT_WEBHOOK_URL=https://example.com/webhook
# Or email alerts via Resend instead:
ALERT_EMAIL=you@example.com
RESEND_API_KEY=your_resend_key
# Optional alert thresholds (defaults in src/lib/alert-rules.ts):
# route/provider failures and slow calls per 10 minutes, the
# slow-call latency bar, and an hourly estimated-cost budget
# (cost alerting stays off until the budget is set)
# ALERT_ROUTE_FAILURES=5
# ALERT_PROVIDER_FAILURES=5
# ALERT_LATENCY_MS=20000
# ALERT_LATENCY_COUNT=5
# ALERT_COST_USD_PER_HOUR=2.50
# ALERT_RATE_LIMIT_FALLBACKS=10
# ALERT_DB_FAILURES=5
# ALERT_DELETION_FAILURES=3
```

Keep `SUPABASE_SERVICE_ROLE_KEY`, `ECOVATE_SIGNING_SECRET`, `GEMINI_API_KEY`, and `GROQ_API_KEY` server-side and do not expose or commit them.

### Run the development server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Other commands

Run the linter and regression tests:

```bash
npm run lint
npm test
```

`npm run test:db` runs DB integration checks in mock mode (no network, no env). Its `--live` mode is read-only and refused for any host but the staging Supabase project `ppdtwqmpnrvstnksmdkb`, which is separate from production; see `tests/db-integration.mjs` and [docs/staging-isolation.md](docs/staging-isolation.md).

`npm run test:staging` is a dry-run plan by default (no network). `node tests/staging-regression.mjs --live` runs the photo-lifecycle checks against a staging deployment (fixtures in the file header; production refused, seeded scan fixture is consumed).

Build and run the production version:

```bash
npm run build
npm run start
```

## Usage and limits

Daily caps (counted attempts, fail-closed on database errors):

| | Guests | Signed in |
| --- | --- | --- |
| Scans | 2 | 30 |
| Verifications | 2 | 30 |
| Material guesses | 10 | 30 |
| DIY refreshes ("Get different ideas") | 3 | 10 (max 5 per project) |

All guests together also share a pool of 40 attempts per day across scans, verifications, material guesses, and DIY refreshes. Failed attempts are refunded up to a daily ceiling. Extra protections: at most 6 AI attempts per account per minute, a 600/day global AI budget (`GLOBAL_AI_DAILY_CAP`), and at most 10 guest accounts per hour per IP. Identical simultaneous requests (scan, DIY generation, material guess, verification) share or serialize instead of double-spending; see `docs/concurrency-constraints.sql` for the cross-instance database indexes.

- Photo uploads: the picker accepts images; photos are downscaled to 1024px on the device before upload, and the server rejects oversized uploads (base64 over 3,000,000 characters, about 2.25 MB).
- The leaderboard lists only scores above 0.
- The live demo runs on free tiers: the Supabase project pauses after ~7 days of low database activity, and if the Gemini quota runs out, scans fall back to Groq — after a quota rejection Gemini is skipped for 30 minutes (see [Gemini quota backoff](#gemini-quota-backoff)).

## Project structure

```
src/
  app/            Pages and API routes
    api/          account, actions, anon-session, backup, dashboard,
                  diy-idea-report, diy-ideas, guest, history, image,
                  leaderboard, material-guess, migrate-guest, profile,
                  project-checklist, scan (+ retry), supplies,
                  verify (+ challenge)
    scan/         Scan page
    results/      Scan results page
    verify/       Project verification page
    dashboard/    Dashboard and leaderboard
    history/      Scan history
    auth/         Auth callback
    login/        Sign-in page
    privacy/ terms/ cookie/   Legal pages
  components/     CameraCapture, ConfirmModal, LeafLogo, UserMenu,
                  action-buttons
  lib/
    agents/       coordinator-agent, vision-agent, research-agent, diy-agent
    auth/         auth, server-auth, client-auth
    vision/       free-vision, groq-vision, gemini-backoff, vision-merge,
                  detail-check, pick-product-name, image-resize
    verify/       verify-challenge, verify-prompts
    backup/       backup-auth, zip-stream
    data/         supabase, storage
    diy-continue.ts, diy-feasibility.ts, diy-filters.ts,
    diy-idea-reports.ts, diy-inflight.ts, gemini-model.ts,
    inflight-lock.ts, recycling-guidance.ts, scan-details.ts,
    scan-source.ts, use-modal-focus.ts
docs/
  third-party-review.md   Terms check for Supabase, Gemini, Groq, Google Sign-In
  concurrency-constraints.sql  Cross-instance unique/index SQL
  screenshots/            Screenshots from the live demo
tests/                    Regression suite (npm test) + staging checks
```

## License

MIT — see [LICENSE](LICENSE). Third-party notices are in [NOTICE](NOTICE).
