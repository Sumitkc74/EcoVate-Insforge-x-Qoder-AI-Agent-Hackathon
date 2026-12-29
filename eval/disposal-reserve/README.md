# Independent disposal photo dataset — search record and reserve set

Date: 2026-12-28 (America/Los_Angeles). Status: **no truly
independent online disposal photo dataset was found** that meets
the criteria below, so the mandatory independent disposal gate
(`docs/eval/acceptance-thresholds.md`) remains **unmet**. What
exists after this search is a *specified, not yet frozen* proxy
reserve set (below) plus this search record. Nothing here is
independent disposal accuracy, and nothing here has been
evaluated.

## Criteria for "truly independent"

A candidate had to meet all of these to count as the independent
set (not just be interesting):

1. Photos with a clear licence allowing this use, downloadable
   as a dataset (not only a model card describing one).
2. Per-photo disposal-route labels (EcoVate route vocabulary or
   a mappable equivalent), not only material/item class.
3. A stated jurisdiction whose official guidance the route
   labels rest on, with the item's condition/form as
   photographed taken into account.
4. Labelling independent of EcoVate: not EcoVate output, not
   derived from EcoVate's rules, and not a set EcoVate's prompt
   was tuned or measured on.
5. Route coverage beyond recycle/general-waste (compost,
   retail drop-off, specialist), or an explicit statement of
   which routes it cannot support.
6. Provenance enough to audit: source of images, who labelled,
   and overlap with datasets already used here (TrashNet,
   Garbage Dataset v2, RealWaste).

## Candidates checked

| Candidate | Licence / access | Labels | Jurisdiction route? | Verdict |
| --- | --- | --- | --- | --- |
| Waste Identifier Classification (Amanda Sim, Hugging Face model card) — https://huggingface.co/cvtechniques/Waste-Identifier-Classification | No licence stated on the card; the page is a model, and the underlying merged Roboflow datasets' licences/provenance are not given | Recycle / trash / compost / specialized disposal, assigned by remapping source classes (5,470 images after deletions) | Closest match: class decisions stated to be based on Seattle disposal guidelines (Seattle Public Utilities: https://seattle.gov/utilities/your-services/collection-and-disposal/how-to-sort-at-home) | **Not usable as independent gold.** Dataset itself not published with a licence; class-level remapping, not per-photo condition; no retail-drop-off or check-local route; internal tensions (non-compostable food moved to trash, although Seattle composts all food scraps; metal bottle cap appears under both trash and specialized); source classes look partly TACO-derived, so overlap with already-used material cannot be ruled out; single labeller, no per-row evidence |
| Household Trash Recycling Dataset (Kaggle, Open Images V7 derived) — https://www.kaggle.com/datasets/youssefelebiary/household-trash-recycling-dataset | Listed MIT, but derived from Open Images V7 (CC BY 4.0 annotations; per-image licences vary) — licence statement does not cleanly cover the images | 30 object types mapped to 6 recycling types, YOLO boxes | No jurisdiction; mapping is the author's | Material/item proxy only, licence ambiguity |
| Waste Classification (Kaggle, phenomsg) — https://www.kaggle.com/datasets/phenomsg/waste-classification | Licence not established in the listing checked | Hazardous / non-recyclable / organic / recyclable with subcategories | No jurisdiction | Route-like classes but no jurisdiction, condition, or auditable provenance |
| Waste Classification data (techsash, organic vs recyclable) and Recyclable and Household Waste Classification (Alistair King) — https://www.kaggle.com/datasets/alistairking/recyclable-and-household-waste-classification | CC BY-SA 4.0 (techsash; image rights not established, scraped) / educational, research, non-commercial (King) | Organic/recyclable, or 30 item categories | No jurisdiction | Material/item only; King `real_world` set already inspected and rejected for the RealWaste run (catalogue/studio/multi-item images, mislabels — `eval/RESULTS.md`) |
| MMoRWaD (Zenodo) — https://zenodo.org/records/22226868 | Licence not established from the record summary checked | Material, colour, cap/label presence, contamination, deformation; 3,300 samples / 721 items, Thessaloniki, Greece | Collection place stated, but no disposal-route labels; recyclable items only | Good future *photo source* for blind human labelling (contamination is annotated), not route gold as published |
| TACO / TACO bboxes (waste-datasets review) — https://github.com/agamiko/waste-datasets-review/blob/HEAD/README.md | Annotations MIT/CC BY 4.0 depending on source; images are Flickr photos with per-image licences | 60 litter categories / 28 super-categories; the bboxes variant uses 7 sorting categories (bio, glass, metals and plastic, non-recyclable, other, paper, unknown) based on a Gdańsk (Poland) segregation system | Partial: a named city's system for the 7-category variant, but that variant is work-in-progress with licence unstated in the review | Litter in the wild, multi-object, no condition-as-presented route per photo; not EcoVate's route taxonomy |
| OpenLitterMap — https://OpenLitterMap.com/terms | Geographic data ODbL; photo rights not the same as the data licence | 150+ litter tags, brands, geotagged | Location is recorded, but labels are litter types, not disposal routes | Could be labelled blind later; as published, no route gold, multi-item litter scenes |
| RealWaste (UCI 908) — https://archive.ics.uci.edu/dataset/908/realwaste | CC BY-NC-SA 4.0 recorded here as the stricter reading (`eval/RESULTS.md`) | 9 material types, landfill reception, Wollongong | No | Already used (60-image run); material only |
| TrashNet; Garbage Dataset v2; TrashBusters/combined harmonized set — https://huggingface.co/datasets/TrashBusters/combined | MIT (TrashNet); MIT per Kaggle listing for Garbage v2 with web-sourced-image uncertainty; combined set claims MIT over mixed sources | 6 coarse material classes (combined set harmonizes TrashNet + household + Garbage v2 + others) | No | Already used / overlapping sources; material only. The combined card itself warns local rules differ by region and it does not distinguish organic, battery, e-waste, or hazardous |
| ZeroWaste (MRF conveyor) — https://openaccess.thecvf.com/content/CVPR2022/papers/Bashkirova_ZeroWaste_Dataset_Towards_Deformable_Object_Segmentation_in_Cluttered_Scenes_CVPR_2022_paper.pdf | CC BY 4.0 vs CC BY-NC 4.0 conflict across sources | Cardboard / soft plastic / rigid plastic / metal segmentation | Facility sorting, not household jurisdiction routes | Industrial material segmentation, licence conflict |
| WaDaBa (plastic resin codes); Portland State Recycling (5 recyclable item types) — http://web.cecs.pdx.edu/~singh/rcyc-web/index.html ; MJU-Waste (single `waste` class) — https://datasetninja.com/mju-waste ; CompostNet (TrashNet + compost class) | Signed licence (WaDaBa annotations) / licence not stated (Portland State) / MIT (MJU-Waste) / licence not established (CompostNet) | Resin code / recyclable item type / waste-vs-background / material + compost | No | None carries jurisdiction route labels; CompostNet overlaps TrashNet already used |

Searches run 2026-12-28 covered disposal-route/jurisdiction
phrasings, Seattle-specific sets, specialized-disposal classes,
and the named datasets above. Absence here means "none found
meeting all six criteria in this search", not a proof that none
exists anywhere.

## What would make a set independent (unchanged)

Blind human labelling of photos against a named jurisdiction's
official guide, per `docs/eval/disposal-photo-protocol.md`:
`{id, gold_route, gold_recyclable, labeller, labelled_at,
jurisdiction, source_url, source_evidence}`, all routes
represented, labeller has not seen EcoVate output. An online
photo source such as MMoRWaD or OpenLitterMap could supply
photos for that labelling if its licence is verified first;
the labels would still have to be created blind, and the
result would be an online-photo set, never household
performance.

## Reserve set — labelled proxy, fresh and untouched (specified, not frozen)

Purpose: one fresh measurement of the shipped prompt on
TrashNet images EcoVate has never evaluated, scored against
the existing coarse-label proxy only. It is a regression/
generalization check for material + proxy route. It is **not**
independent disposal accuracy, has no jurisdiction, and cannot
meet the independent gate.

- Source: TrashNet resized images already on disk
  (`eval/data/`, gitignored, never committed), licence MIT,
  folder-class labels (Thung & Yang) — see
  `eval/trashnet-manifest.json`.
- Exclusions: every id in `eval/fixtures-trashnet.jsonl`
  (seed-42 development 300) and
  `eval/fixtures-trashnet-heldout.jsonl` (held-out 300). The
  smoke, Groq, disposal, and paired-96 runs are subsets of
  those two files, so the union covers every TrashNet image
  evaluated so far. Garbage v2 and RealWaste fixtures were
  verified to have zero exact-hash overlap with TrashNet
  (`eval/RESULTS.md`), so they add no TrashNet exclusions.
- Unused pool by class (dataset total − 100 used per class):
  glass 401, paper 494, cardboard 303, plastic 382, metal 310,
  trash 37; 1,927 total. Trash is the binding constraint.
- Selection (frozen by this specification, before any
  evaluation): within each class, order unused ids by
  SHA-256 hex of `ecovate-disposal-reserve-v1|20261228|<id>`
  ascending and take the first 25 per class — 150 images,
  leaving 12 unused trash images unreserved for a possible
  second reserve. At freeze time, an image that is unreadable
  or a near-duplicate (dHash distance ≤ 5) of any
  development/held-out image is skipped for the next id in
  the same hash order, and every skip is recorded in the
  manifest with its reason. No other substitutions.
- Proxy labels (same rule as the existing disposal photo
  e2e): coarse class `trash` → `general_waste`,
  `gold_recyclable=false`; every other class → `recycle`,
  `gold_recyclable=true`. `jurisdiction: null`,
  `label_kind: "coarse_proxy"`, `independent: false` on every
  row. Only 2 of the 7 routes are represented (125 recycle /
  25 general waste); compost, retail drop-off, specialist,
  check-local, and unknown cannot be measured on this set,
  and the engine's fail-safe `check_local_rules` counts as a
  proxy miss by construction.
- Freeze manifest (required before any evaluation; see
  `reserve-spec.json` beside this file): per-image SHA-256 of
  the image bytes, the generated fixtures file and its
  SHA-256, exclusion/overlap counts (must be 0), skip log,
  class counts, selection seed/algorithm string, freeze date,
  and `never_evaluated: true` with an empty evaluation log.
  Images and fixtures stay gitignored; only the manifest is
  committed.
- Use rule: evaluate once, on the shipped prompt, recording
  prompt version and deployed commit; append the run to the
  manifest's evaluation log and never re-tune on it. A second
  measurement makes it tuning-adjacent like the held-out set,
  and it must be described that way thereafter.

### Freeze status — blocked, honestly

The manifest has **not** been generated yet: generating it
requires processing the local dataset archive and fixture
files, which was stopped by an execution-risk check on the
repository contents during this task, pending the owner's
approval to process those files. Until the manifest exists
with per-image hashes and a verified zero overlap, this
reserve is *specified* (selection rule fixed above, so it
cannot be cherry-picked later) but not *frozen*, and it must
not be evaluated or quoted. No image in the unused pool was
viewed, scored, or sent to any model during this task.
