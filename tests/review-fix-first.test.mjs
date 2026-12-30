// Fix-first review batch: verify title/packaging from DB, image
// encoded-key fallback, RLS no self-update, guest token expiry,
// orphan sweep moved to maintenance, honest wording.
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
// Placeholder backend env: importing storage/server-auth builds
// the Supabase client; no network is touched by these tests.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'https://placeholder.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'placeholder-anon-key';
let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };

// --- project choice: submitted title is only a selector ---
const { matchStoredProjectTitle, storedIdeaTitles, resolveVerifyProjectTitle } =
  await import('../src/lib/verify/project-choice.ts');
const ideas = [{ title: 'Self-watering planter' }, { title: 'Desk organizer' }, { title: 3 }, null];
check('stored titles extracted', JSON.stringify(storedIdeaTitles(ideas)) ===
  JSON.stringify(['Self-watering planter', 'Desk organizer']));
check('exact stored title matches canonical spelling',
  matchStoredProjectTitle('  self-watering   PLANTER ', storedIdeaTitles(ideas)) === 'Self-watering planter');
check('invented trivial project rejected',
  matchStoredProjectTitle('plain bottle', storedIdeaTitles(ideas)) === null);
check('points: no saved choice rejected',
  resolveVerifyProjectTitle({ submitted: 'Desk organizer', ideaTitles: storedIdeaTitles(ideas),
    selectedTitle: null, hasSelectedChoice: false, requireSelected: true }).ok === false);
check('points: title other than the saved choice rejected',
  resolveVerifyProjectTitle({ submitted: 'Desk organizer', ideaTitles: storedIdeaTitles(ideas),
    selectedTitle: 'Self-watering planter', hasSelectedChoice: true, requireSelected: true }).ok === false);
check('points: planted choice not among stored ideas rejected',
  resolveVerifyProjectTitle({ submitted: 'plain bottle', ideaTitles: storedIdeaTitles(ideas),
    selectedTitle: 'plain bottle', hasSelectedChoice: true, requireSelected: true }).ok === false);
check('points: saved choice among ideas accepted',
  resolveVerifyProjectTitle({ submitted: 'desk organizer', ideaTitles: storedIdeaTitles(ideas),
    selectedTitle: 'Desk organizer', hasSelectedChoice: true, requireSelected: true }).title === 'Desk organizer');
check('points: legacy row, no stored ideas, saved choice accepted',
  resolveVerifyProjectTitle({ submitted: 'Desk organizer', ideaTitles: [],
    selectedTitle: 'Desk organizer', hasSelectedChoice: true, requireSelected: true }).ok === true);
check('feedback: invented title rejected',
  resolveVerifyProjectTitle({ submitted: 'plain bottle', ideaTitles: storedIdeaTitles(ideas),
    selectedTitle: null, hasSelectedChoice: false, requireSelected: false }).ok === false);

// Route wiring: form packagingType never read in verify/actions.
const verifyRoute = read('src/app/api/verify/route.ts');
check('verify does not read form packagingType',
  !verifyRoute.includes("formData.get('packagingType')"));
check('verify resolves title against stored rows',
  verifyRoute.includes('resolveVerifyProjectTitle'));
const actionsRoute = read('src/app/api/actions/route.ts');
check('actions validates title against stored ideas',
  actionsRoute.includes('matchStoredProjectTitle') && !actionsRoute.includes('body.packagingType'));

// --- image ownership fallback: encoded + bare key forms ---
const { storedImageUrlPatterns } = await import('../src/lib/data/storage.ts');
const key = 'scans/11111111-2222-3333-4444-555555555555/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg';
const patterns = storedImageUrlPatterns(key);
check('bare key pattern present', patterns.includes(`%${key}%`));
// Encoded form, with LIKE-escaped % (\%2F matches literal %2F).
check('encoded key pattern present',
  patterns.some((p) => p.includes('scans\\%2F')) && encodeURIComponent(key).includes('scans%2F'));
check('LIKE wildcards escaped',
  storedImageUrlPatterns('scans/a_b/100%.jpg').every((p) => p.includes('a\\_b') && p.includes('100\\%')));
check('image route searches both forms',
  read('src/app/api/image/route.ts').includes('storedImageUrlPatterns'));

// --- guest token expiry + dedicated secret ---
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ECOVATE_SIGNING_SECRET = 'test-signing-secret';
const { signingSecret, hasDedicatedSigningSecret } = await import('../src/lib/signing-secret.ts');
check('dedicated signing secret preferred',
  signingSecret() === 'test-signing-secret' && hasDedicatedSigningSecret());
delete process.env.ECOVATE_SIGNING_SECRET;
check('signing falls back to service key until secret is set',
  signingSecret() === 'test-service-key' && !hasDedicatedSigningSecret());
process.env.ECOVATE_SIGNING_SECRET = 'test-signing-secret';
const { createAnonToken, ANON_TOKEN_TTL_DAYS } = await import('../src/lib/auth/server-auth.ts');
const now = Date.UTC(2026, 11, 29);
const token = await createAnonToken('11111111-2222-3333-4444-555555555555', now);
const parts = token.split('_');
check('guest token carries expiry', parts.length === 4 && parts[0] === 'anon' &&
  Number(parts[2]) === Math.floor(now / 1000) + ANON_TOKEN_TTL_DAYS * 86400 &&
  /^[0-9a-f]{64}$/.test(parts[3]));
const serverAuth = read('src/lib/auth/server-auth.ts');
check('expired guest token rejected', serverAuth.includes('exp * 1000 <= Date.now()'));
check('legacy guest token still accepted (compat)',
  serverAuth.includes('parts.length === 2'));
check('guest pool pages users', serverAuth.includes('allGuestIds') &&
  serverAuth.includes('fetchAllRows'));
check('in-app orphan sweep removed', !serverAuth.includes('sweepOrphanedStorage'));
check('guest creation never sweeps storage',
  !read('src/app/api/anon-session/route.ts').includes('sweepOrphanedStorage'));
const maintenance = read('scripts/maintenance.mjs');
check('maintenance pages with stable order',
  maintenance.includes('order=id.asc') && maintenance.includes("sortBy: { column: 'name'"));

// --- RLS: no self-update, restricted insert ---
for (const f of ['supabase-schema.sql', 'docs/rls-fix.sql',
  'supabase/migrations/0021_users_rls_no_self_update.sql']) {
  const sql = read(f);
  check(`${f}: no users_update_own policy created`,
    !/create policy "users_update_own"/.test(sql));
  check(`${f}: insert restricted to JWT email + fresh defaults`,
    sql.includes("auth.jwt() ->> 'email'") && sql.includes('sustainability_score, 0) = 0'));
}
check('0021 drops update policy and revokes update',
  read('supabase/migrations/0021_users_rls_no_self_update.sql')
    .includes('drop policy if exists "users_update_own"'));

// --- honest wording + LICENSE ---
const readme = read('README.md');
check('README: no multi-agent / in-app camera requirement claims',
  !/multi-agent|in-app camera/i.test(readme));
check('README: research is a local calculation',
  readme.includes('local calculation over the published factor table'));
check('README: signing secret documented', readme.includes('ECOVATE_SIGNING_SECRET'));
check('LICENSE exists (MIT)', existsSync(new URL('../LICENSE', import.meta.url)) &&
  read('LICENSE').includes('MIT License'));

console.log(`\n${passed} passed`);
