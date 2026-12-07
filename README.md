# EcoVate

AI-powered circular-economy platform that turns item photos into verified reuse and recycling plans through coordinated agents.

**Live demo:** https://ecovate-insforge-x-qoder-ai-agent-hackathon-sumit-70ea.vercel.app/

Built for the **Insforge x Qoder AI Agent Hackathon**, forked from [namumali/EcoVate-Insforge-x-Qoder-AI-Agent-Hackathon](https://github.com/namumali/EcoVate-Insforge-x-Qoder-AI-Agent-Hackathon).

## Team

- Namrata Mali
- Ayush Kumar Gupta
- Ritish Upadhyayula
- Sumit K C

## My Contribution

I implemented the multi-agent coordination workflow, connecting item scanning with vision analysis, sustainability research, DIY reuse recommendations, and verification so users receive practical and trustworthy actions for each item.

## Features

- **Photo scan** — take a photo or upload one from the gallery; no sign-in needed to try it as a guest.
- **Automatic analysis** — the photo is read in stages: on-device label text (OCR), on-device packaging shape, then AI vision. The vision model stays the authority when it is specific; the on-device checks fill in where it is vague.
- **Material, recyclability, and carbon** — each scan reports the detected materials, a recyclability score, and the estimated carbon footprint of the packaging.
- **DIY upcycling ideas** — the DIY tab generates up to three feasible reuse projects on first open (scan itself never generates ideas) with a difficulty level, materials needed, step-by-step instructions, estimated CO2 saved, an estimated time in minutes, and tools needed. On the results page you can filter them by what you have: under 15 or 30 minutes, no extra supplies, or no cutting. Matching ideas are ranked quickest and simplest first; an idea with no reported time never matches a time filter. When nothing matches, "Generate ideas that fit these filters" asks the AI for a fresh batch constrained by the active filters — one idea refresh, like "Get different ideas" — and the filters still run on the new batch, since the model can miss. You can also tick off the supplies you already own — the picker lists the materials across the ideas, and ideas needing the fewest things you don't have come first, with each card saying what you still need (or that you have everything). Owned supplies sync to your account (guest picks merge into your Google account on sign-in). Supply lists are cleaned before filtering: construction materials, tools, protective gear, and items the project holds are shown separately, and only construction materials count for "no extra supplies". Each idea has a Report issue action (Missing supply, Doesn't fit my packaging, or Unclear step, with optional details) stored with the idea so concrete failures can become regression examples. Each idea also carries photo tips for verification — what must be visible in the finished-project photo. Ideas stored before photo tips existed get them filled in the first time they are opened (one short AI call, counted as a DIY refresh, then stored).
- **Verify and earn points** — pick a project, do it, and verify it with a photo of the finished project beside a handwritten 4-character code shown in the app (the code has no time limit — write it down when you are ready; one award per project). Verified projects earn points on the leaderboard; the points photo must also look like a real physical scene — a confident generated/screen/print verdict blocks the award. Gallery uploads are feedback-only and earn no points. A chosen DIY can be left with "Complete later" and finished from History, or ended. The dashboard Continue card opens the chosen project — materials, tools, and steps with a checklist that is saved to your account and follows you across devices (the browser copy is the instant store; it syncs in the background, and needs the one-time `project_checklists` table created in Supabase before the server copy exists) — and the verify page shows photo tips tailored to that project (for example, the wick and the water reservoir for a self-watering planter) above the generic tips.
- **18+ and photo consent** — every sign-in path (Google and guest) requires confirming 18 or older, and guests confirm again before each photo upload. The automatic pre-check waits for those confirmations, so no photo is uploaded before consent.

![Scan consent](docs/screenshots/scan-consent.png)

- **Failed scans can be retried** — if the AI cannot analyse a photo, the scan is saved in History as failed, with the photo kept and a Retry action that re-runs the analysis on the same photo. No generic template ideas are ever shown.
- **Dashboard and history** — past scans, impact totals, and the leaderboard, with custom display names and avatars. Deleting a scan or project updates the list at once (see [Instant History deletes](#instant-history-deletes)).
- **Guest or Google sign-in** — use it as a guest, or sign in with Google to keep history across devices. A guest account is deleted when it signs out, and inactive guests are swept after 7 days. When the shared guest pool is exhausted, the app shows when it resets and offers Google sign-in that returns you to the same scan with your work intact.
- **Scan source tags** — Results and History label each scan Manual entry, AI vision, or On-device reading. If both vision providers fail, a one-tap "Continue with these details" confirms the form details manually. Rescanning the same photo dedupes for free unless you corrected the details, which runs a fresh analysis.

## How it works

1. A photo is uploaded from the scan page.
2. Once the 18+ and photo-consent confirmations are given, a pre-check runs: label text is read on-device with OCR, the packaging shape is detected on-device, and the server guesses the material — the shape guess rides along in that first guess call for the vision model to confirm or correct.
3. AI vision identifies the product, materials, and packaging type — Gemini first, Groq as the fallback. the live demo sets `GEMINI_MODEL=gemini-3.5-flash-lite` for its larger free quota, with Groq fallback and quota backoff (see [Gemini quota backoff](#gemini-quota-backoff)).
4. The results page shows the material breakdown (or "Recyclability unknown" when the material cannot be determined), recyclability score, and carbon footprint; DIY ideas generate when the DIY tab is first opened, served from a shared cache for common packaging + materials when available.
5. The user picks a project, completes it, and verifies it with a photo of the finished project beside the handwritten challenge code to score points.

![Verify with the challenge code](docs/screenshots/verify-challenge.png)

The agents live in `src/lib/agents`: the coordinator runs the scan, the vision agent reads the photo, the research agent looks up sustainability facts, and the DIY agent writes the reuse projects. If the AI cannot analyse a photo, the scan is saved in History as a failed scan — the photo is kept, the error is shown, and Retry re-runs the analysis on the same photo. There are deliberately no fallback template ideas: a scan with no AI-made ideas is not a scan at all.

## Gemini quota backoff

When Gemini's free-tier quota runs out, every scan, guess, and verification would otherwise try Gemini first and burn seconds on the dead attempt before the Groq fallback answered. After a quota rejection (HTTP 429), EcoVate now skips Gemini for 30 minutes and goes straight to Groq. A successful Gemini answer clears the backoff at once, so a recovered quota is picked back up without waiting out the window. Only a 429 arms it — a 5xx, a timeout, or a bad reply never does. The state lives per server instance (a cold start spends one wasted attempt re-learning it), and when Gemini is skipped, Groq gets the full first-attempt timeout instead of the shorter second-opinion one. Implemented in `src/lib/vision/gemini-backoff.ts`, wired into all five Gemini-first call sites: vision, DIY ideas, detail recheck, material guess, and verification.

## Instant History deletes

Deleting a scan or project from History used to wait on a full refetch of the list (auth plus three Supabase queries, about 1.3 seconds even with no history), so the deleted card sat there with a spinner long after the delete had landed. Now the card drops from the list as soon as the delete succeeds, and the totals adjust from the delete response. A silent background refetch still runs to resync the project and pending counts, which are computed from the full actions list and cannot be derived from one page. Implemented in `src/app/history/page.tsx` (`applyLocalDelete`).

![End a project from History](docs/screenshots/history-delete.png)

Confirming drops the card from the list at once — no waiting spinner.

## Backups

The database and the stored photos are backed up weekly, encrypted with age. Two token-only endpoints serve them: `GET /api/backup` dumps all four tables as JSON, and `GET /api/backup/photos` streams every file in the private bucket as one ZIP. Both require the `X-Backup-Token` header to match the `BACKUP_TOKEN` env var (see `src/lib/backup/backup-auth.ts`). Photo files themselves are not in the JSON — rows and storage keys only.

## Privacy and legal

- [Privacy Policy](https://ecovate-insforge-x-qoder-ai-agent-hackathon-sumit-70ea.vercel.app/privacy) — what is collected, per-item reasons, and the 18+ rule.
- [Terms of Service](https://ecovate-insforge-x-qoder-ai-agent-hackathon-sumit-70ea.vercel.app/terms)
- [Cookie Policy](https://ecovate-insforge-x-qoder-ai-agent-hackathon-sumit-70ea.vercel.app/cookie) — the real cookies only; no advertising or analytics cookies.
- Third-party terms: see [docs/third-party-review.md](docs/third-party-review.md).

## Screenshots

Captured from the live demo on 29 November 2026. The scan screen shows the 18+ and photo-consent checkboxes (see `docs/screenshots/scan-consent.png` above).

**Welcome**

![Welcome screen](docs/screenshots/home.jpg)

**Scan packaging**

![Scan packaging](docs/screenshots/scan.jpg)

**Analyzing your photo**

![Analyzing your photo](docs/screenshots/analyzing.jpg)

**Scan results**

![Scan results](docs/screenshots/results.jpg)

**DIY project**

![DIY project](docs/screenshots/diy-project.jpg)

**Dashboard and leaderboard**

![Dashboard and leaderboard](docs/screenshots/dashboard.jpg)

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
```

Keep `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, and `GROQ_API_KEY` server-side and do not expose or commit them.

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

`npm run test:staging` runs photo-lifecycle checks against a staging deployment when `ECOVATE_STAGING_URL`, `ECOVATE_TOKEN_A`, and `ECOVATE_TOKEN_B` are set; otherwise it skips.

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
