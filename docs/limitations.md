# Limitations

What EcoVate does not do, stated plainly so nobody has to
guess from the UI.

## Identification and scores

- Material identification is an AI estimate from one photo.
  Look-alike materials (e.g. some plastics, coated paper) can
  be misread, and the app says so when confidence is low.
- The recyclability score is a 0–100% guide: a share-weighted
  average of how recyclable each detected material usually is.
  It is not a promise that any local program accepts the item.
  When there is not enough evidence, no score is shown.
- Carbon figures are estimates from published emission factors
  and an estimated weight, shown as ranges. They are potential
  savings, not measurements, and count only if the item is
  actually recycled or the project is verified.

## Recycling rules

- Curbside rules are local. Built-in panels cover Seattle,
  King County, and Portland only, curated from official guides
  with the source and checked date shown. Everywhere else, the
  app gives general guidance and links out — it does not state
  your city's rules.
- Rules change. A panel is only as current as its checked
  date; your hauler's current list wins.

## DIY projects

- Ideas are AI-generated and feasibility-filtered, but not
  professionally reviewed. Safety warnings are keyword-based
  text, not a substitute for judgement: skip any step that
  feels unsafe, and never reuse chemical/fuel/medicine
  packaging for food, drink, or growing food.
- Verification compares photos; it can be inconclusive, and an
  inconclusive result earns no points rather than guessing.

## Accounts and data

- Guest accounts live in one browser: clearing site data or
  switching browsers loses the guest history. Google sign-in
  is the durable option.
- Daily caps (guests lower than signed-in) exist because AI
  calls cost quota; when a provider is down or capped, scans
  degrade to plainer results or a retry message instead of
  failing silently.
- Photos and history are stored in Supabase; backups are
  weekly, so a restore can lose up to a week of activity.

## Evaluation

- Accuracy numbers come from the evaluation scaffold in
  `eval/`; until a labelled benchmark run is published there,
  no accuracy percentage should be quoted for EcoVate.
