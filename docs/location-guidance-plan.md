# Location recycling guidance: coverage and expansion plan

Status: **no new city added in this slice.** The only
official sources available offline in this repository are
the three already curated below. Adding another city's
rules needs its official guide fetched and read first;
stating rules from memory or from a non-official summary
would break the rule the existing panels follow — every
rule stated is stated by its source.

## Current coverage (checked in code 2026-12-25)

| Panel | Module | Official source | Checked |
| --- | --- | --- | --- |
| Seattle | `src/lib/seattle-recycling.ts` | Seattle Public Utilities, "How to Sort at Home" (seattle.gov) | 2026-12-23 |
| King County | `src/lib/municipal-recycling.ts` | King County Solid Waste Division, Recycling & Compost Guide (kingcounty.gov PDF) | 2026-12-24 |
| Portland | `src/lib/municipal-recycling.ts` | City of Portland, 2026-27 Quick Reference Guide (portland.gov) | 2026-12-24 |

Matching rules, deliberately conservative:

- Seattle matches the word "Seattle" or a ZIP in an explicit
  city-of-Seattle ZIP set. A bare `981` prefix is not
  enough — nearby Tukwila/SeaTac ZIPs are excluded because
  their rules are not Seattle's.
- King County and Portland match by name only. Their ZIP
  ranges overlap other haulers' areas, so ZIP matching
  would state the wrong city's rules for some users.
- Seattle is checked before King County (Seattle is inside
  the county but runs its own collection); at most one
  municipal panel shows.
- Materials a source does not cover get no local rule. The
  known example: Seattle's page does not mention lined
  cartons, so EcoVate states no Seattle carton rule and the
  generic guidance shows instead.
- Everywhere else: generic material guidance plus an
  Earth911 search link (`src/lib/local-recycling.ts`). The
  app does not state rules for a city it has not curated.

Each panel shows its publisher, source link and checked
date, and tells the user their hauler's current list wins.

## Expansion protocol (per new city)

1. **Official source only.** The city's or county's own
   recycling guide (municipal domain or the hauler page the
   municipality itself links as its rules). No blogs, news
   summaries, AI answers, or another app's database.
   Record publisher, title, URL and the date fetched.
2. **Curate, don't paraphrase loosely.** Each rule in code
   must be traceable to a statement in the guide. Anything
   the guide is silent on gets no entry — silence is not a
   "no", and it is not a "yes" either.
3. **Scope note.** State whose collection it is
   (residential curbside vs apartments/businesses), and the
   boundary traps: same-name cities in other states
   (Portland, Maine vs Oregon), suburbs with their own
   haulers, county-vs-city overlap. The matching rule must
   be at least as conservative as the current ones: name
   match only unless a ZIP set can be verified as wholly
   inside that collection area from an official source.
4. **Conflicts with generic guidance** are expected (e.g.
   caps on vs caps off differs between Seattle and King
   County). The local panel wins in the UI; do not "fix"
   the generic text to match one city.
5. **Freshness.** Panels carry `checked_date`. Re-check
   each source at least when its guide edition changes
   (Portland's is an annual guide) and update or retire the
   panel if the source moves. A stale panel with an honest
   checked date is acceptable; a silently stale one is not.
6. **Tests.** Add matching tests (name variants, ZIP
   boundary cases, same-name-city guard) and a test that
   every curated material key is one the guidance layer
   actually emits, following the existing Seattle/municipal
   test patterns.

## Candidate order (criteria, not commitments)

Pick by likely user location first (Seattle metro suburbs
with their own official guides, then other Pacific
Northwest cities), one city at a time, each through the
protocol above. Do not bulk-import a national rules
database: licence, freshness and per-city accuracy cannot
be verified that way, and a wrong local rule is worse than
the honest generic guidance plus Earth911 link users get
today.
