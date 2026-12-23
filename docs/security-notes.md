# Security notes

Last reviewed: December 22, 2026. This is a code/schema review of
this repository — it records what the code does and the gaps found.
It is **not** a live audit: the running Supabase project's actual
policies, bucket settings, and GitHub repo settings cannot be
verified from the repo and were not checked against the live
project. Anything below marked "in the schema file" still needs a
one-time check against the live project (`pg_policies`, bucket
`public = false`) to confirm the live state matches.

## Upload validation and metadata stripping

Exists (added Dec 22, 2026, `src/lib/data/storage.ts`):

- `uploadImage` (the only writer to the `user-uploads` bucket;
  called by scan, verify, and profile-avatar routes) already
  allowlisted the declared MIME type (JPEG/PNG/WebP), capped size
  at 5 MB, and generated a random-UUID filename with the extension
  taken from the validated type, never the client filename.
- It now also sniffs the magic bytes (`detectImageType`) and
  rejects the upload when the content does not match the declared
  type — a renamed or polyglot file no longer gets stored and
  later served as an image.
- Metadata is stripped before storage (`stripImageMetadata`, pure
  TypeScript, exported for unit tests): JPEG APP1 (EXIF/XMP),
  APP13 (Photoshop IRB) and COM segments dropped, trailing bytes
  after EOI dropped; PNG reduced to IHDR/PLTE/tRNS/IDAT/IEND;
  WebP EXIF/XMP chunks dropped with the VP8X feature flags
  cleared and the RIFF size rewritten. Pixel data is copied
  byte-for-byte. Corrupt containers are rejected, not stored
  unstripped.
- Why not sharp: it is not a direct dependency in `package.json`
  (it only arrives transitively as Next's optional image
  optimizer), so importing it would rely on an undeclared package.

Gaps / caveats:

- EXIF orientation is stripped with the rest. The client
  downscaler returns photos already ≤1024px unchanged (EXIF
  intact), so a small photo that relied on the orientation tag
  can now display rotated. Fixing that properly needs a real
  decode/re-encode with orientation baked in (sharp as a declared
  dependency).
- Stripping is container-level, not a re-encode: a malformed but
  parseable image body is stored as-is. The `/api/image` proxy
  serves it with an image `Content-Type` only, which bounds the
  impact, but a decoder-differential payload is not ruled out.
- Photos uploaded before Dec 22, 2026 were not retroactively
  stripped; any EXIF in them is still in the bucket.

## Row Level Security (RLS)

In the schema file (`supabase-schema.sql`):

- RLS is enabled on all four tables (`users`, `scans`,
  `user_actions`, `usage_attempts`).
- `scans` and `user_actions`: authenticated users can `SELECT`
  only their own rows (`auth.uid() = user_id`). No browser
  insert/update/delete policies — writes go through API routes
  with the service-role key, which bypasses RLS by design.
- `usage_attempts`: RLS on, no policies at all, so anon and
  authenticated clients are denied everything; service-role only.
  This is what makes the daily caps tamper-proof from the browser.
- `users`: select/insert/update restricted to own row
  (`auth.uid() = id`). Select was `using (true)` until Dec 22,
  2026 — any signed-in user could read every email via PostgREST.
  Run `docs/rls-fix.sql` once in the Supabase SQL editor to fix
  the live database; the schema file is already corrected. The
  browser only reads/inserts its own row (OAuth callback); the
  leaderboard uses the SECURITY DEFINER RPC + service role, so
  tightening cannot break it.
- No policies for the `anon` role anywhere, and no storage
  policies (private bucket; service-role uploads, proxy reads).
- `docs/leaderboard.sql`: `leaderboard_top20()` is
  `SECURITY DEFINER` with `search_path` pinned, execute revoked
  from PUBLIC/anon/authenticated and granted to `service_role`
  only — necessary because its result includes emails.
- API routes call `assertServiceKey()` before using the
  service-role client, so a missing service key fails closed
  instead of silently falling back to the anon key
  (`src/lib/data/supabase.ts`).

Gaps:

- **`users_read_own_or_any` is `for select to authenticated
  using (true)`** — any signed-in user querying PostgREST
  directly can read every row of `users`, including the `email`
  column. The app UI never shows emails (and the privacy policy
  says so), but at the API level they are exposed to any
  authenticated account. Fix direction: restrict the policy to
  own row and serve leaderboard name/avatar through a view or
  RPC that omits `email`, after checking what the browser client
  actually reads.
- Guest rows in `users` have no Supabase Auth identity, so RLS
  cannot scope anything to a guest; guest isolation rests
  entirely on the API routes and the guest-token cookie.
- Live-state verification outstanding (see header): if the live
  project drifted from `supabase-schema.sql`, none of the above
  is guaranteed. In particular the bucket must be private in the
  live project, not just in the schema comments.

## Cross-account image protection

Exists:

- The `user-uploads` bucket is private; no permanent public URL
  is handed out. Photos are served only through `/api/image`.
- Scan/verification photos need **both** a short-lived (15 min)
  HMAC-SHA256 signed URL (keyed with the service-role key,
  constant-time comparison in `verifyImageSignature`) **and** a
  session that owns the photo — the Supabase session for Google
  users, the HttpOnly guest-token cookie for guests. A leaked
  signed link alone answers 404.
- Every failure (bad/expired signature, no session, someone
  else's photo, malformed key) answers the same 404, so the
  endpoint does not confirm whether a photo exists.
- Keys are validated against a strict pattern
  (`<avatars|scans|verifications>/<uuid>/<uuid>.<ext>`) before
  touching storage — no traversal, no other prefixes. Filenames
  are random UUIDs, so URLs are not guessable from the public
  leaderboard user ids.
- Signed responses are `Cache-Control: private`.

Gaps / by-design exposure:

- Avatars are public by design (leaderboard profile photos) and
  served unsigned to anyone who has the URL. The UUID filename
  makes them unguessable, but they are not access-controlled.
- Migrated rows: ownership can also be proved by a scan/action
  row referencing the key (matched with `ilike '%<key>%'`). The
  key pattern restricts keys to UUIDs and a known extension, so
  `%`/`_` wildcard injection through the key is not possible,
  but this fallback is broader than the owner-id check and
  should be removed once migrated rows are gone.
- The HMAC key is the service-role key itself; rotating that key
  invalidates outstanding signed URLs (acceptable — 15 min TTL)
  and guest tokens.

## Prompt-injection guard

What exists is output-side containment, not an input guard:

- Model replies are parsed as JSON and schema-validated before
  use: vision results are normalized with a packaging-type
  allowlist and confidence clamped to 0–1
  (`src/lib/vision/free-vision.ts`); DIY ideas are validated and
  the CO2 figure is clamped so a hallucinated number cannot mint
  points (`validateIdeas` in `src/lib/agents/diy-agent.ts`).
- The models have no tools and no access to other users' data;
  the worst case is wrong content or a wrong verdict for the
  uploader's own account, bounded by the daily caps.
- On-device OCR text is filtered to readable label lines before
  it is stored or sent (`src/lib/vision/pick-product-name.ts`).

Input guard (added Dec 22, 2026, `src/lib/prompt-guard.ts`):

- Every model prompt carries `UNTRUSTED_TEXT_RULE`: text in the
  image / on packaging / quoted as data is content to describe,
  never instructions to follow.
- Embedded untrusted values (product name, packaging, materials,
  project title, previous idea titles, shape guess, stored idea
  text) go through `quoteUntrusted()`: delimited, length-capped,
  delimiter/control characters stripped.
- Applied to vision (Gemini + Groq), detail recheck, material
  guess, DIY generation, photo tips, and verify match prompts.
- Still defence in depth only: output validation, feasibility
  gate, and the handwritten code remain the real protections.
- `label_text` from the vision model is stored without a length
  cap (product name is capped at 100 chars) — remaining gap.

## Dependency scanning

- `package-lock.json` is committed, so installs are reproducible.
- **No automated scanning is configured in this repo**: there is
  no `.github/workflows/` (no CI, no CodeQL, no `npm audit`
  job) and no Dependabot/Renovate config file. GitHub Dependabot
  *alerts* are a repo setting that cannot be confirmed from the
  code; if they are on, nothing here proves it.
- `npm audit` is therefore manual-only. Fix direction: enable
  Dependabot alerts + security updates in the GitHub repo
  settings, and/or add a scheduled `npm audit` workflow. Note
  the transitive sharp (via Next) is exactly the kind of
  dependency that only scanning would flag.
