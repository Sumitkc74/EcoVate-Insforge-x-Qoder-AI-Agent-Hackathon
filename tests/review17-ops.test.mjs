// Items 4/15/17: migration 0015 verification coverage,
// maintenance/alert config check, and the municipality
// registry framework (existing official panels only — no
// new city). Offline, no network.
// Run: npx tsx tests/review17-ops.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

// --- Item 4: 0015 in verify scripts + docs -------------------
{
  const mig = read('supabase/migrations/0015_duplicate_trigger_fail_closed.sql');
  const body = mig.replace(/--[^\n]*/g, '');
  check('0015 fails closed (serialization_failure, no RAISE WARNING in body)',
    mig.includes('duplicate-photo check unavailable, retry') &&
    mig.includes("ERRCODE = 'serialization_failure'") &&
    !/RAISE\s+WARNING/i.test(body));
  const verify = read('scripts/verify-migrations-0008-0014.mjs');
  check('verify script covers 0015 incl. warn-and-allow negative check',
    verify.includes('0015_duplicate_trigger_fail_closed.sql') &&
    verify.includes('RAISE\\s+WARNING'));
  check('verify-migrations needles include 0015 fail-closed objects',
    read('scripts/verify-migrations.mjs').includes('duplicate-photo check unavailable, retry'));
  const docs = read('docs/migration-verification.md');
  check('migration doc: 0008-0017, live 0015 prosrc + 0016 queries, order rule',
    docs.includes('# Migration verification: 0008–0017') &&
    docs.includes('warn_and_allow') &&
    docs.includes('0015 after 0013') &&
    docs.includes('material_condition') &&
    docs.includes('users_email_lower_idx') &&
    docs.includes('0001 → 0017'));
  check('maintenance doc + ops doc point at 0015, no stale 0008-0014 range',
    read('docs/maintenance.md').includes('0008–0017') &&
    read('docs/ops-monitoring.md').includes('0015') &&
    !read('docs/maintenance.md').includes('0008–0014 are safe'));
}

// --- Item 15: alert config check -----------------------------
const { alertConfigStatus, parseArgs, DRIFT_CHECKS } =
  await import('../scripts/maintenance.mjs');
{
  const none = alertConfigStatus({});
  check('alert-check: no channel configured', none.channel === 'none' && !none.partialEmailConfig);
  const partial = alertConfigStatus({ ALERT_EMAIL: 'owner@example.com' });
  check('alert-check: half-set email pair flagged, channel none',
    partial.partialEmailConfig && partial.channel === 'none' && !partial.emailConfigured);
  const both = alertConfigStatus({
    ALERT_EMAIL: 'owner@example.com', RESEND_API_KEY: 'secret-value',
    ALERT_WEBHOOK_URL: 'https://hooks.example.com/secret-path',
  });
  check('alert-check: email takes precedence over webhook', both.channel === 'email');
  check('alert-check: status never carries secret values',
    !JSON.stringify(both).includes('secret') &&
    !JSON.stringify(both).includes('owner@example.com'));
  const bad = alertConfigStatus({
    ALERT_WEBHOOK_URL: 'https://hooks.example.com/x',
    ALERT_ROUTE_FAILURES: 'abc', ALERT_LATENCY_MS: '-5',
    ALERT_GUEST_LIMIT_HITS: '10', ALERT_COST_USD_PER_HOUR: '0',
  });
  check('alert-check: invalid thresholds named, valid ones not, cost invalid',
    bad.invalidThresholds.join(',') === 'ALERT_ROUTE_FAILURES,ALERT_LATENCY_MS' &&
    bad.costAlerting === 'invalid' && bad.channel === 'webhook');
  check('alert-check: cost on/off', alertConfigStatus({ ALERT_COST_USD_PER_HOUR: '1.5' }).costAlerting === 'on'
    && alertConfigStatus({}).costAlerting === 'off');
  check('parseArgs: --alert-check mode, conflicts refused',
    parseArgs(['--alert-check']).mode === 'alert-check' &&
    Boolean(parseArgs(['--alert-check', '--apply']).error));
  check('drift checks list is the three offline verifiers',
    DRIFT_CHECKS.length === 3 && DRIFT_CHECKS[1].includes('verify-migrations-0008-0014'));
  const ops = read('docs/ops-monitoring.md');
  check('ops doc: 0010 cache/cost columns no longer stale, alert precedence documented',
    !ops.includes('Neither field is a database column yet') &&
    ops.includes('ai_metrics.cache_cost_columns') &&
    ops.includes('--alert-check') && ops.includes('takes precedence'));
}

// --- Item 17: municipality registry, official panels only ----
// Bellevue added 2026-12-26 from its official city page
// (bellevuewa.gov); see docs/location-guidance-plan.md.
const { KING_COUNTY_RULES, PORTLAND_RULES, BELLEVUE_RULES, municipalRulesForPlace } =
  await import('../src/lib/municipal-recycling.ts');
const { SEATTLE_RULES_SOURCE, SEATTLE_GENERAL_RULES, isSeattlePlace, getSeattleRules } =
  await import('../src/lib/seattle-recycling.ts');
{
  // Exactly the four curated panels; adding a city requires
  // updating this registry + official-domain allowlist together.
  const registry = [
    { id: 'seattle', publisher: SEATTLE_RULES_SOURCE.publisher,
      source_url: SEATTLE_RULES_SOURCE.source_url,
      checked_date: SEATTLE_RULES_SOURCE.checked_date,
      rules: SEATTLE_GENERAL_RULES },
    { id: KING_COUNTY_RULES.id, publisher: KING_COUNTY_RULES.source.publisher,
      title: KING_COUNTY_RULES.source.title,
      source_url: KING_COUNTY_RULES.source.source_url,
      checked_date: KING_COUNTY_RULES.source.checked_date,
      rules: KING_COUNTY_RULES.generalRules, scopeNote: KING_COUNTY_RULES.scopeNote },
    { id: PORTLAND_RULES.id, publisher: PORTLAND_RULES.source.publisher,
      title: PORTLAND_RULES.source.title,
      source_url: PORTLAND_RULES.source.source_url,
      checked_date: PORTLAND_RULES.source.checked_date,
      rules: PORTLAND_RULES.generalRules, scopeNote: PORTLAND_RULES.scopeNote },
    { id: BELLEVUE_RULES.id, publisher: BELLEVUE_RULES.source.publisher,
      title: BELLEVUE_RULES.source.title,
      source_url: BELLEVUE_RULES.source.source_url,
      checked_date: BELLEVUE_RULES.source.checked_date,
      rules: BELLEVUE_RULES.generalRules, scopeNote: BELLEVUE_RULES.scopeNote },
  ];
  check('registry is exactly Seattle + King County + Portland + Bellevue (no invented city)',
    registry.map((r) => r.id).join(',') === 'seattle,king-county,portland,bellevue');
  const OFFICIAL_DOMAINS = ['seattle.gov', 'kingcounty.gov', 'portland.gov', 'bellevuewa.gov'];
  for (const panel of registry) {
    const url = new URL(panel.source_url);
    check(`${panel.id}: official https source, publisher, rules present`,
      url.protocol === 'https:' &&
      OFFICIAL_DOMAINS.some((d) => url.hostname === d || url.hostname.endsWith(`.${d}`)) &&
      panel.publisher.length > 0 && panel.rules.length > 0 &&
      panel.rules.every((r) => typeof r === 'string' && r.trim().length > 0));
    const checked = Date.parse(`${panel.checked_date}T00:00:00Z`);
    check(`${panel.id}: checked_date ISO, parseable, not future`,
      /^\d{4}-\d{2}-\d{2}$/.test(panel.checked_date) &&
      Number.isFinite(checked) && checked <= Date.now());
  }
  check('municipal panels carry title + scope note (hauler wins)',
    [KING_COUNTY_RULES, PORTLAND_RULES, BELLEVUE_RULES].every((p) =>
      p.source.title.length > 0 && /hauler/i.test(p.scopeNote)));
  // Conservative matching guards.
  check('matching: Portland OR yes, Portland Maine/ME no',
    municipalRulesForPlace('Portland, OR')?.id === 'portland' &&
    municipalRulesForPlace('Portland, Maine') === null &&
    municipalRulesForPlace('Portland, ME') === null);
  check('matching: King County by name only, no ZIP guessing',
    municipalRulesForPlace('King County')?.id === 'king-county' &&
    municipalRulesForPlace('98052') === null &&
    municipalRulesForPlace('97205') === null);
  check('matching: Seattle name + in-city ZIP, nearby ZIP excluded',
    isSeattlePlace('Seattle') && isSeattlePlace('98101') &&
    !isSeattlePlace('98168') && !isSeattlePlace('Tukwila'));
  check('matching: Bellevue WA yes, Bellevue Nebraska/NE no, no ZIP guessing',
    municipalRulesForPlace('Bellevue')?.id === 'bellevue' &&
    municipalRulesForPlace('Bellevue, WA')?.id === 'bellevue' &&
    municipalRulesForPlace('Bellevue, Nebraska') === null &&
    municipalRulesForPlace('Bellevue, NE') === null &&
    municipalRulesForPlace('98004') === null);
  check('matching: Bellevue (own collection) beats King County guide',
    municipalRulesForPlace('Bellevue, King County')?.id === 'bellevue' &&
    municipalRulesForPlace('King County')?.id === 'king-county');
  check('Bellevue rules traceable to official page (cartons yes, bags not stated)',
    BELLEVUE_RULES.generalRules.some((r) => r.includes('poly-coated cartons')) &&
    BELLEVUE_RULES.generalRules.some((r) => r.includes('lids removed')) &&
    !BELLEVUE_RULES.generalRules.some((r) => /plastic bags/i.test(r)));
  check('matching: uncurated city gets no panel (generic guidance instead)',
    municipalRulesForPlace('Tacoma') === null && !isSeattlePlace('Tacoma'));
  check('Seattle silence = no rule (lined cartons not stated)',
    getSeattleRules(['tetra pak'], 'carton').length === 0);
  const plan = read('docs/location-guidance-plan.md');
  check('plan doc: registry framework + Bellevue source + re-check due dates',
    plan.includes('Registry framework (machine-checked, curated panels only)') &&
    plan.includes('bellevuewa.gov') && plan.includes('2026-12-26') &&
    plan.includes('2027-06-21') && plan.includes('2027-06-22') &&
    plan.includes('2027-06-24'));
}

console.log(`\nreview17-ops tests: ${passed} passed`);
