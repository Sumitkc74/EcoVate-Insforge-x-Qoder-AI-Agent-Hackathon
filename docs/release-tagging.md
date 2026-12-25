# Release and tagging — 0.2.0 (2026-12-24)

Version: `package.json` is `0.2.0`. Rationale: pre-1.0 minor
bump from `0.1.0` — a large feature/hardening batch (landing
samples, dashboard activity/badges/export, server-side
leaderboard opt-out, recycle guidance, e2e/coverage/migrations,
staging isolation, DB integration checks) with no breaking API
or data changes. Not a patch (new capabilities), not 1.0 yet
(staging isolation live proof, labelled evaluation, and a real
restore drill are still open). The release section is in
`CHANGELOG.md` under `0.2.0 — 2026-12-24`.

Nothing here has been tagged or pushed. Tagging is an owner
step, after the release commit is on `main` and CI is green:

```powershell
# Windows PowerShell, in the repo, on the release commit:
git status            # clean, and eng.traineddata NOT staged
git log --oneline -3  # confirm the release commit is HEAD
npm test
npm run test:db       # mock mode; live staging run is separate
git tag -a v0.2.0 -m "EcoVate 0.2.0 (2026-12-24)"
git push origin v0.2.0
```

Then, optionally, create the GitHub release from the tag and
paste the `0.2.0` CHANGELOG section as the notes; attach the
demo video there if that is where it will live, and link it
from the README.

Before tagging, confirm:

1. CI green on the release commit (typecheck, tests, build, e2e).
2. Any new SQL (`supabase/migrations/`) has been run on
   production and on the staging project
   `ppdtwqmpnrvstnksmdkb`, or the code's fallback for it is
   understood and logged.
3. `docs/release-rollback.md` checks still hold (additive
   schema, app rollback possible).
4. The tag name matches `package.json` (`v` + version) and the
   CHANGELOG heading.

If a release must be withdrawn: delete the GitHub release,
`git push origin :refs/tags/v0.2.0`, `git tag -d v0.2.0`, and
note the withdrawal in the CHANGELOG — do not reuse the version
number for different code.
