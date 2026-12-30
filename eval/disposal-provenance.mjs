// Independent disposal-label provenance checks.
//
// "Independent" is a provenance claim, not a score. Before any
// set may be called independent (gate verdict, RESULTS wording,
// release notes), every label row must prove, on the row:
//
//   {id, gold_route, gold_recyclable, labeller, labelled_at,
//    jurisdiction, source_url, source_evidence,
//    independent: true, blind_to_model_output: true,
//    label_kind: "independent_human"}   // label_kind optional
//
// - labeller: a named human. Rule-derived / proxy / model
//   labellers are rejected even if every other field is present
//   (the oracle labels say "rule-derived ..." and the reserve
//   proxy rows carry independent:false — neither may ever pass
//   as independent by being renamed).
// - labelled_at: a real ISO date/datetime, not in the future.
// - jurisdiction: non-empty; route gold is meaningless without
//   the jurisdiction whose guide it came from.
// - source_url: https URL of that jurisdiction's official
//   guide. EcoVate's own site is rejected as a source.
// - source_evidence: the quoted guide text the route rests on.
// - independent / blind_to_model_output: explicit true. Missing
//   is not assumed; the attestation is the point.
// - label_kind, when present, must be "independent_human";
//   "coarse_proxy" / "oracle" / "rule_derived" are rejected.
//
// This validates attestation shape only. It cannot prove the
// labeller really was blind or the quote is accurate — that
// stays a human audit of source_url/source_evidence. What it
// does prove is that no row reaches an "independent" verdict
// without the fields an auditor needs.

const NON_INDEPENDENT_LABELLER =
  /rule[- ]derived|coarse|proxy|oracle|model output|assessdisposal|ecovate/i;

export function independentLabelProblems(row, now = new Date()) {
  const problems = [];
  if (!row || typeof row !== "object") return ["label row is not an object"];
  const id = typeof row.id === "string" && row.id ? row.id : "(no id)";
  const bad = (msg) => problems.push(`label ${id}: ${msg}`);

  if (typeof row.labeller !== "string" || !row.labeller.trim()) {
    bad("missing labeller (named human required)");
  } else if (NON_INDEPENDENT_LABELLER.test(row.labeller)) {
    bad(`labeller ${JSON.stringify(row.labeller)} is not an independent human labeller`);
  }

  if (typeof row.labelled_at !== "string" || !row.labelled_at.trim()) {
    bad("missing labelled_at");
  } else {
    const when = new Date(row.labelled_at);
    if (Number.isNaN(when.getTime())
        || !/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/
          .test(row.labelled_at.trim())) {
      bad(`labelled_at ${JSON.stringify(row.labelled_at)} is not an ISO date/datetime`);
    } else if (when.getTime() > now.getTime() + 24 * 60 * 60 * 1000) {
      bad(`labelled_at ${row.labelled_at} is in the future`);
    }
  }

  if (typeof row.jurisdiction !== "string" || !row.jurisdiction.trim()) {
    bad("missing jurisdiction (route gold needs the jurisdiction whose guide it came from)");
  }

  if (typeof row.source_url !== "string" || !row.source_url.trim()) {
    bad("missing source_url (official jurisdiction guide)");
  } else {
    let url = null;
    try { url = new URL(row.source_url); } catch { /* handled below */ }
    if (!url || url.protocol !== "https:") {
      bad(`source_url ${JSON.stringify(row.source_url)} is not an https URL`);
    } else if (/(^|\.)sumitkc74\.com\.np$/i.test(url.hostname)) {
      bad("source_url points at EcoVate itself, not an official jurisdiction guide");
    }
  }

  if (typeof row.source_evidence !== "string" || !row.source_evidence.trim()) {
    bad("missing source_evidence (quoted guide text the route rests on)");
  }

  if (row.independent !== true) {
    bad("independent must be explicitly true");
  }
  if (row.blind_to_model_output !== true) {
    bad("blind_to_model_output must be explicitly true (labeller had not seen EcoVate output)");
  }
  if ("label_kind" in row && row.label_kind !== "independent_human") {
    bad(`label_kind ${JSON.stringify(row.label_kind)} is not "independent_human"`);
  }
  return problems;
}

/** Problems for a whole label set claimed as independent. */
export function independentSetProblems(labels, now = new Date()) {
  const problems = [];
  for (const row of labels) problems.push(...independentLabelProblems(row, now));
  // One labeller labelling everything is allowed by the gate
  // wording, but then there is no inter-labeller agreement to
  // report; surface it as data, not a rejection. Callers read
  // labellers/jurisdictions from the metrics instead.
  return problems;
}
