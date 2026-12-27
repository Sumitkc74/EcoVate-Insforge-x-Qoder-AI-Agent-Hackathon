# Location recycling guidance: coverage and expansion plan

Status: **Bellevue, WA added 2026-12-26** from the City of
Bellevue's own official page (below), fetched and read that
day. Every panel follows the same rule: rules are stated
only where its official source states them; nothing is
curated from memory or a non-official summary.

## Current coverage (checked in code 2026-12-26)

| Panel | Module | Official source | Checked |
| --- | --- | --- | --- |
| Seattle | `src/lib/seattle-recycling.ts` | Seattle Public Utilities, "How to Sort at Home" (seattle.gov) | 2026-12-23 |
| King County | `src/lib/municipal-recycling.ts` | King County Solid Waste Division, Recycling & Compost Guide (kingcounty.gov PDF) | 2026-12-24 |
| Portland | `src/lib/municipal-recycling.ts` | City of Portland, 2026-27 Quick Reference Guide (portland.gov) | 2026-12-24 |
| Bellevue | `src/lib/municipal-recycling.ts` | City of Bellevue, "Solid Waste For Residents" (bellevuewa.gov) — https://bellevuewa.gov/city-government/departments/utilities/manage-your-utility-services/solid-waste/for-residents | 2026-12-26 |

Matching rules, deliberately conservative:

- Seattle matches the word "Seattle" or a ZIP in an explicit
  city-of-Seattle ZIP set. A bare `981` prefix is not
  enough — nearby Tukwila/SeaTac ZIPs are excluded because
  their rules are not Seattle's.
- King County, Portland and Bellevue match by name only.
  Their ZIP ranges overlap other haulers' areas, so ZIP
  matching would state the wrong city's rules for some
  users. "Bellevue, Nebraska" / "Bellevue, NE" are excluded
  (same-name-city guard, like Portland, Maine).
- Seattle is checked before King County, and Bellevue
  before King County (both are inside the county but run /
  contract their own collection — Bellevue contracts
  Republic Services, per its official page); at most one
  municipal panel shows.
- Materials a source does not cover get no local rule. The
  known example: Seattle's page does not mention lined
  cartons, so EcoVate states no Seattle carton rule and the
  generic guidance shows instead. Bellevue's page does list
  paper containers and poly-coated cartons/boxes, so its
  panel states that rule; the same page is silent on plastic
  bags/film, so the Bellevue panel states no bag rule.
- Everywhere else: generic material guidance plus an
  Earth911 search link (`src/lib/local-recycling.ts`). The
  app does not state rules for a city it has not curated.

Each panel shows its publisher, source link and checked
date, and tells the user their hauler's current list wins.

## Labelling audit (checked in code/UI 2026-12-26)

Every guidance surface on the Recycle tab, and how it is
labelled. "Verified" here means curated from the named
official source on the checked date — not that the rule is
still current today.

| Surface | Source shown | Date shown | Labelled general/unverified for the user's city? |
| --- | --- | --- | --- |
| Seattle panel | Yes — Seattle Public Utilities, linked | Yes — 2026-12-23 | n/a (city-specific; scope note says Seattle only) |
| King County panel | Yes — King County Solid Waste Division, linked | Yes — 2026-12-24 | n/a (scope note: haulers elsewhere in the county can differ) |
| Portland panel | Yes — City of Portland, linked | Yes — 2026-12-24 | n/a (scope note: residential guide only) |
| Bellevue panel | Yes — City of Bellevue, linked | Yes — 2026-12-26 | n/a (scope note: Bellevue residential guide, Republic Services collection, check hauler) |
| Per-material guidance (`src/lib/recycling-guidance.ts`) | No — static general table, no publisher | No | Yes — "General guidance" heading plus "not checked against your city's rules" note (added 2026-12-25; before that only the top local-rules note covered it) |
| Contamination / mixed-material lists | No — general wording | No | Yes — heading marked "(general guidance)" (2026-12-25) |
| Earth911 link | External search, labelled as such (2026-12-25) | No | Yes — it is a search link, not stated rules; EcoVate does not verify Earth911 results |
| City-search fallback | Google search for the typed place + "recycling guide" | No | Yes — a search, not stated rules |
| Recyclability score | No (heuristic ratings, `docs/environmental-methodology.md`) | No | Yes — explanation text says guide only, local program decides |

Gaps this audit found and fixed in the same slice:
"Portland, Maine" / "Portland, ME" previously matched the
Portland, Oregon panel by name; matching now excludes
Maine/ME (tests in `tests/slice-c.test.mjs`). Remaining
known limits: a bare "Portland" still matches Oregon (the
scope note is the mitigation), Seattle name-matching cannot
distinguish a user merely typing the word, and no panel
re-checks its source automatically — freshness is the
checked date plus the re-check rule in the protocol below.

## Registry framework (machine-checked, curated panels only)

It formalises what every panel must carry so
`tests/review17-ops.test.mjs` can fail a panel that drifts
from the official-source rule — the test imports the real
modules and asserts, for exactly the four curated panels
(Seattle, King County, Portland, Bellevue) and no others:

| Field | Requirement |
| --- | --- |
| `publisher` | The municipality/county itself, named |
| `title` | The official guide's title (module field for King County/Portland/Bellevue; Seattle's is shown in the UI and coverage table above) |
| `source_url` | `https://` on the official domain (`seattle.gov`, `kingcounty.gov`, `portland.gov`, `bellevuewa.gov`) |
| `checked_date` | ISO date the source was fetched/read; parseable, not in the future |
| `scopeNote` / scope labelling | Whose collection, and that the hauler's current list wins |
| rules | Non-empty; every rule traceable to the source (human curation, protocol below) |
| matching | Conservative: name-only (King County/Portland/Bellevue), explicit ZIP set (Seattle); same-name-city and nearby-ZIP guards tested |

A future panel joins the registry only by (1) completing
the expansion protocol below from its official guide,
(2) adding its official domain to the test's allowlist in
the same change, and (3) adding its matching-guard tests.
Until then the test asserts the panel set is exactly the
four above, so a city cannot appear by accident or from
memory. Bellevue joined on 2026-12-26 by exactly that
route: official page fetched/read, domain allowlisted,
matching guards (Nebraska/NE, ZIP, King County precedence)
tested in the same change. The test cannot verify a rule's wording against
the live guide — that stays human curation against the
fetched source, with `checked_date` as the honesty marker.

Freshness: re-check each source at least every 180 days
and whenever its guide edition changes, whichever is
sooner; update `checked_date` only after actually
re-reading the source. Current re-check due dates
(checked + 180 days): Seattle 2027-06-21, King County and
Portland 2027-06-22 (Portland's annual guide may supersede
sooner), Bellevue 2027-06-24. Past-due means re-check or retire the panel — not
silently keep stating it.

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
