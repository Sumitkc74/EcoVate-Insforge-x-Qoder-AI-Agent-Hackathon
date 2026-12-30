// Disposal-route reliability checker (proposed gates, item 15).
//
//   node eval/check-disposal-thresholds.mjs <labels.jsonl> <predictions.jsonl>
//     [--dataset-kind oracle|independent] [--enforce]
//
// Gates live in eval/thresholds.mjs (PROPOSED_ACCEPTANCE_GATES
// .disposal) and docs/eval/acceptance-thresholds.md. They are
// proposed, not owner-approved: without --enforce this reports
// "proposed gate: met / not met" and exits 0; --enforce exits 1
// on any failed gate (use only after owner adoption is recorded
// in the doc with a date).
//
// Dataset kind matters and is never inferred from a score:
//  - oracle (default for eval/disposal/labels.jsonl): rule-derived
//    labels; the bar is 100% route/recyclable exact and 0 false
//    recyclable — a regression check that the production rules
//    still encode the sourced guides, NOT independent accuracy.
//  - independent: human-labelled items/photos, jurisdiction
//    stated, labelled without seeing EcoVate output. Reporting
//    floor first (n, per-route support, jurisdictions); below it
//    the checker prints counts/intervals and no gate verdict.
//
// Malformed input is rejected (exit 2, no verdict): duplicate or
// unknown ids, missing predictions, route values outside the
// taxonomy (compost / general_waste / retail_drop_off are
// distinct; the retired combined value is rejected by
// eval/disposal-schema.mjs), recyclable not boolean|null.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { PROPOSED_ACCEPTANCE_GATES as G, wilson95Lower, wilson95Upper } from "./thresholds.mjs";
import { DISPOSAL_ROUTES, disposalRowProblems } from "./disposal-schema.mjs";
import { falseRecyclableMetrics } from "./disposal-metrics.mjs";
import { independentSetProblems } from "./disposal-provenance.mjs";

const DEFINITIVE_ROUTES = [
  "recycle", "compost", "general_waste", "retail_drop_off", "specialist_collection",
];

/**
 * Pure evaluation: labels/predictions as parsed row arrays.
 * Returns {problems, metrics, checks, verdict} where verdict is
 * 'met' | 'not_met' | 'reporting_only' | 'rejected'.
 */
export function evaluateDisposalThresholds(labels, predRows, datasetKind) {
  const problems = [];
  if (datasetKind !== "oracle" && datasetKind !== "independent") {
    problems.push(`dataset-kind must be oracle or independent, got ${JSON.stringify(datasetKind)}`);
  }
  const labelIds = new Set();
  for (const l of labels) {
    if (!l || typeof l.id !== "string" || !l.id) {
      problems.push("label row without a string id");
      continue;
    }
    if (labelIds.has(l.id)) problems.push(`duplicate label id: ${l.id}`);
    labelIds.add(l.id);
    if (!l.labeller || !l.labelled_at) {
      problems.push(`label ${l.id} missing labeller/labelled_at`);
    }
    problems.push(...disposalRowProblems(l, "gold_route", "gold_recyclable")
      .map((p) => `label ${l.id}: ${p}`));
  }
  if (datasetKind === "independent") {
    // Provenance is part of the claim: a set without blind,
    // jurisdiction-sourced, human labels is rejected outright,
    // never scored as "independent" on labeller/date alone.
    problems.push(...independentSetProblems(labels));
  }
  const preds = new Map();
  for (const r of predRows) {
    if (!r || typeof r.id !== "string" || !r.id) {
      problems.push("prediction row without a string id");
      continue;
    }
    if (preds.has(r.id)) problems.push(`duplicate prediction id: ${r.id}`);
    preds.set(r.id, r);
    if (!labelIds.has(r.id)) problems.push(`prediction with no label: ${r.id}`);
    problems.push(...disposalRowProblems(r, "disposal_recommendation", "recyclable")
      .map((p) => `prediction ${r.id}: ${p}`));
  }
  const missing = [...labelIds].filter((id) => !preds.has(id));
  if (missing.length) {
    problems.push(`${missing.length} label(s) missing a prediction: ${missing.slice(0, 10).join(", ")}`);
  }
  if (problems.length) return { problems, metrics: null, checks: [], verdict: "rejected" };

  let routeOk = 0, recOk = 0, falseRecyclable = 0, abstentions = 0, definitive = 0;
  let goldNonRecyclable = 0;
  const perRoute = Object.fromEntries(
    DISPOSAL_ROUTES.map((r) => [r, { support: 0, correct: 0, recall: null }]),
  );
  const confusion = {};
  const jurisdictions = new Set();
  for (const l of labels) {
    const p = preds.get(l.id);
    if (l.jurisdiction) jurisdictions.add(l.jurisdiction);
    if (p.disposal_recommendation === l.gold_route) routeOk++;
    if (p.recyclable === l.gold_recyclable) recOk++;
    if (l.gold_recyclable === false) goldNonRecyclable++;
    if (p.recyclable === true && l.gold_recyclable === false) falseRecyclable++;
    perRoute[l.gold_route].support++;
    if (p.disposal_recommendation === l.gold_route) perRoute[l.gold_route].correct++;
    else {
      const key = `${l.gold_route}->${p.disposal_recommendation}`;
      confusion[key] = (confusion[key] ?? 0) + 1;
    }
    if (DEFINITIVE_ROUTES.includes(l.gold_route)) {
      definitive++;
      if (p.disposal_recommendation === "check_local_rules"
        || p.disposal_recommendation === "unknown") abstentions++;
    }
  }
  for (const r of Object.values(perRoute)) {
    r.recall = r.support ? r.correct / r.support : null;
  }
  const n = labels.length;
  const metrics = {
    datasetKind,
    n,
    jurisdictions: [...jurisdictions].sort(),
    routeExact: n ? routeOk / n : null,
    routeExactCount: `${routeOk}/${n}`,
    routeExactWilson95Lower: n ? wilson95Lower(routeOk, n) : null,
    recyclableExact: n ? recOk / n : null,
    recyclableExactCount: `${recOk}/${n}`,
    // Count plus BOTH denominators. The legacy
    // falseRecyclableWilson95Upper below is the ALL-items bound;
    // falseRecyclableGoldNonRecyclableCompleted.wilson95Upper
    // is the bound over truly non-recyclable items only, which
    // is the safety-relevant one and is much wider when few
    // gold negatives exist. Both are reported; neither may be
    // quoted without naming its denominator.
    ...falseRecyclableMetrics({
      falseRecyclable, completed: n, expected: n,
      goldNonRecyclableCompleted: goldNonRecyclable,
      goldNonRecyclableExpected: goldNonRecyclable,
    }),
    falseRecyclableWilson95Upper: n ? wilson95Upper(falseRecyclable, n) : null,
    abstentionRateOnDefinitiveGold: definitive ? abstentions / definitive : null,
    abstentionCount: `${abstentions}/${definitive}`,
    perRoute,
    confusion,
  };

  const checks = [];
  const add = (name, value, op, threshold) => {
    const ok = typeof value === "number"
      && (op === ">=" ? value >= threshold : value <= threshold);
    checks.push({ name, value, op, threshold, ok });
    return ok;
  };

  if (datasetKind === "oracle") {
    const g = G.disposal.oracle;
    add("routeExact", metrics.routeExact, ">=", g.minRouteExact);
    add("recyclableExact", metrics.recyclableExact, ">=", g.minRecyclableExact);
    add("falseRecyclable", metrics.falseRecyclable, "<=", g.maxFalseRecyclable);
    return {
      problems, metrics, checks,
      verdict: checks.every((c) => c.ok) ? "met" : "not_met",
      note: "oracle = consistency/regression only, not independent disposal accuracy",
    };
  }

  const g = G.disposal.independent;
  const reportingFloorMet = n >= g.minLabelled
    && jurisdictions.size >= g.minJurisdictions
    && DEFINITIVE_ROUTES.every((r) => perRoute[r].support >= g.minSupportPerRoute);
  if (!reportingFloorMet) {
    return {
      problems, metrics, checks,
      verdict: "reporting_only",
      note: `below reporting floor (n>=${g.minLabelled}, >=${g.minSupportPerRoute} support per definitive route, >=${g.minJurisdictions} jurisdictions): counts/intervals only, no gate verdict`,
    };
  }
  add("routeExact", metrics.routeExact, ">=", g.minRouteExact);
  add("routeExactWilson95Lower", metrics.routeExactWilson95Lower, ">=", g.minRouteExactWilson95Lower);
  add("recyclableExact", metrics.recyclableExact, ">=", g.minRecyclableExact);
  add("falseRecyclable", metrics.falseRecyclable, "<=", g.maxFalseRecyclable);
  add("falseRecyclableWilson95Upper", metrics.falseRecyclableWilson95Upper, "<=", g.maxFalseRecyclableWilson95Upper);
  // NOT gated here: the gold-non-recyclable Wilson upper
  // (metrics.falseRecyclableGoldNonRecyclableCompleted) is
  // reported alongside, but the adopted 0.02 bound was written
  // against the all-items denominator. Applying 0.02 to gold
  // negatives would need ~188 gold non-recyclable items at 0
  // false-recyclable — a gate change for the owner to adopt
  // explicitly, not a silent tightening in this checker. Until
  // then, quote both bounds with denominators named.
  add("specialistRecall", perRoute.specialist_collection.recall, ">=", g.minSpecialistRecall);
  for (const r of DEFINITIVE_ROUTES) {
    if (perRoute[r].support >= g.minSupportPerRoute) {
      add(`recall:${r}`, perRoute[r].recall, ">=", g.minRouteRecallWhereSupportAtLeast20);
    }
  }
  add("abstentionRateOnDefinitiveGold", metrics.abstentionRateOnDefinitiveGold, "<=", g.maxAbstentionRateOnDefinitiveGold);
  return {
    problems, metrics, checks,
    verdict: checks.every((c) => c.ok) ? "met" : "not_met",
    note: "independent human-labelled set; proposed gates, not owner-approved",
  };
}

function readJsonl(path) {
  return readFileSync(path, "utf8").split("\n")
    .map((l, i) => [l, i + 1]).filter(([l]) => l.trim())
    .map(([l, line]) => {
      try { return JSON.parse(l); } catch {
        console.error(`REJECTED: ${path}:${line} is not valid JSON`);
        process.exit(2);
      }
    });
}

const isMain = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  // Parse flags explicitly: --dataset-kind consumes the next
  // argument as its value, --enforce is boolean, everything
  // else is a positional path. (Index arithmetic on a missing
  // --dataset-kind used to drop the first positional path, so
  // the documented default invocation exited with usage.)
  let enforce = false;
  let datasetKind = "oracle";
  const paths = [];
  let usageError = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--enforce") {
      enforce = true;
    } else if (a === "--dataset-kind") {
      if (i + 1 >= args.length) usageError = true;
      else datasetKind = args[++i];
    } else if (a.startsWith("--dataset-kind=")) {
      datasetKind = a.slice("--dataset-kind=".length);
    } else if (a.startsWith("--")) {
      usageError = true;
    } else {
      paths.push(a);
    }
  }
  const [labelsPath, predsPath] = paths;
  if (usageError || paths.length !== 2) {
    console.error("usage: node eval/check-disposal-thresholds.mjs <labels.jsonl> <predictions.jsonl> [--dataset-kind oracle|independent] [--enforce]");
    process.exit(2);
  }
  const result = evaluateDisposalThresholds(
    readJsonl(labelsPath), readJsonl(predsPath), datasetKind,
  );
  if (result.verdict === "rejected") {
    console.error("REJECTED: not a complete, schema-valid disposal set:");
    for (const p of result.problems.slice(0, 20)) console.error(`  - ${p}`);
    if (result.problems.length > 20) console.error(`  - … and ${result.problems.length - 20} more problem(s)`);
    process.exit(2);
  }
  console.log(JSON.stringify(result.metrics, null, 2));
  for (const c of result.checks) {
    console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name} ${c.value} ${c.op} ${c.threshold}`);
  }
  console.log(`proposed disposal gates (${datasetKind}): ${result.verdict} — ${result.note}`);
  if (enforce && result.verdict !== "met") process.exit(1);
}
