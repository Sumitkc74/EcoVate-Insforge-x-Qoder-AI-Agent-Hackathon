// Jan 1 2027 review: compostable/contamination tightening,
// crop-duplicate hash, DIY safety, local perf/concurrency.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as disposalMod from '../src/lib/disposal.ts';
import * as clarMod from '../src/lib/disposal-clarification.ts';
import { assessDisposal } from '../src/lib/disposal.ts';
import { formatPhotoHashes, parsePhotoHashes, isDuplicatePhoto, duplicateLookupFilter } from '../src/lib/verify/photo-hash.ts';
import { diySafetyWarnings } from '../src/lib/diy-safety.ts';

const route = (m, c, ctx) => assessDisposal(m, c, ctx).disposal_recommendation;
// Compostable: approval evidence required in Seattle.
assert.equal(route('bioplastic','clean',{item:"approved compostable food packaging labelled 'Compostable'",jurisdiction:'seattle'}),'compost');
assert.equal(route('bioplastic','clean',{item:'compostable packaging',jurisdiction:'seattle'}),'check_local_rules');
assert.equal(route('bioplastic','clean',{item:'BPI certified compostable cup',jurisdiction:'seattle'}),'compost');
// Food-soiled: generic contamination is not food evidence.
assert.equal(route('cardboard','contaminated',{item:'pizza box, food-soiled',jurisdiction:'seattle'}),'compost');
assert.equal(route('paper','contaminated',{item:'paper sheet, wet and dirty',jurisdiction:'seattle'}),'check_local_rules');
assert.equal(route('paper','clean',{item:'paper towel',jurisdiction:'seattle'}),'compost');
// Crop hash round-trip + cropped-reuse match.
const stored = formatPhotoHashes({dhash:'0123456789abcdef',cropDhash:'fedcba9876543210',sha256:null,dhashSource:'server'});
const prev = parsePhotoHashes(stored);
assert.equal(prev.cropDhash,'fedcba9876543210');
assert.equal(isDuplicatePhoto({dhash:'fedcba9876543210',sha256:null,dhashSource:'server'},prev),true);
assert.equal(isDuplicatePhoto({dhash:'0000000000000000',sha256:null,dhashSource:'server'},prev),false);
assert.ok(duplicateLookupFilter({dhash:'0123456789abcdef',cropDhash:'fedcba9876543210',sha256:null}).includes('fed'));
// DIY safety beyond keywords basics.
assert.ok(diySafetyWarnings(['Cut the aerosol can open']).some(w=>w.startsWith('Pressure')));
assert.ok(diySafetyWarnings(['Glue magnets on']).some(w=>w.startsWith('Small-parts')));
// Controlled local perf + concurrency consistency (rule engine only).
const cases=[['plastic','clean',{item:'plastic bottle',jurisdiction:'seattle'}],['cardboard','contaminated',{item:'pizza box, food-soiled',jurisdiction:'seattle'}],['bioplastic','clean',{item:'compostable packaging',jurisdiction:'seattle'}]];
const t0=performance.now();
for(let i=0;i<3000;i++) for(const c of cases) assessDisposal(...c);
const perCall=(performance.now()-t0)/9000;
assert.ok(perCall<5,`rule eval ${perCall}ms/call`);
const parallel=await Promise.all(Array.from({length:200},(_,i)=>Promise.resolve(route(...cases[i%3]))));
assert.ok(parallel.every((r,i)=>r===route(...cases[i%3])));
console.log(`disposal-verify-safety ok (${perCall.toFixed(3)}ms/call local)`);

// --- Crop-hash indexing (migration 0022) --------------------
// Filter shape: BOTH candidate hashes query BOTH band families,
// so candidate-full vs prior-crop (cropped resubmission) and
// candidate-crop vs prior-full are both reachable indexed.
const filter = duplicateLookupFilter({
  dhash: '0123456789abcdef', cropDhash: 'fedcba9876543210',
  sha256: 'a'.repeat(64),
});
const parts = filter.split(',');
for (const fam of ['verify_photo_dhash_band', 'verify_photo_crop_dhash_band']) {
  for (const band of ['012', '345', '678', '9ab', 'cd', 'ef', 'fed', 'cba', '987', '654', '32', '10']) {
    assert.ok(parts.some((p) => p.startsWith(fam) && p.endsWith(`.eq.${band}`)), `${fam} ${band}`);
  }
}
assert.equal(parts.length, 25); // 2 hashes x 2 families x 6 bands + sha
assert.ok(parts.includes(`verify_photo_sha256.eq.${'a'.repeat(64)}`));
assert.ok(parts.includes('verify_photo_crop_dhash_band1.eq.012')); // cand full -> prior crop
assert.ok(parts.includes('verify_photo_dhash_band1.eq.fed')); // cand crop -> prior full
// Full-only / crop-only / neither / identical hashes.
assert.equal(duplicateLookupFilter({ dhash: '0123456789abcdef', sha256: null }).split(',').length, 12);
assert.equal(duplicateLookupFilter({ dhash: null, cropDhash: '0123456789abcdef', sha256: null }).split(',').length, 12);
assert.equal(duplicateLookupFilter({ dhash: null, cropDhash: null, sha256: null }), null);
assert.equal(duplicateLookupFilter({ dhash: '0123456789abcdef', cropDhash: '0123456789abcdef', sha256: null }).split(',').length, 12);
// Migration text: generated crop hash + 6 bands + partial
// indexes + cross-comparing fail-closed trigger.
const mig = readFileSync(new URL('../supabase/migrations/0022_duplicate_photo_crop_bands.sql', import.meta.url), 'utf8');
assert.ok(mig.includes('ADD COLUMN IF NOT EXISTS verify_photo_crop_dhash TEXT'));
assert.ok(mig.includes("substr(verify_photo_hash, position('crop:' in verify_photo_hash) + 5, 16)"));
for (let i = 1; i <= 6; i += 1) {
  assert.ok(mig.includes(`verify_photo_crop_dhash_band${i} TEXT`), `crop band ${i} column`);
  assert.ok(mig.includes(`CREATE INDEX IF NOT EXISTS user_actions_photo_crop_band${i}_idx`), `crop band ${i} index`);
  assert.ok(mig.includes(`verify_photo_crop_dhash_band${i} = substr(candidate_dhash,`), `narrow cand-full/prior-crop ${i}`);
  assert.ok(mig.includes(`verify_photo_dhash_band${i} = substr(candidate_crop_dhash,`), `narrow cand-crop/prior-full ${i}`);
}
for (const pair of ['prior.verify_photo_dhash ~', 'prior.verify_photo_crop_dhash ~']) {
  assert.equal(mig.split(pair).length - 1, 2, `both candidate hashes vs ${pair}`);
}
assert.ok(mig.includes('candidate_crop_dhash'));
assert.ok(mig.includes("ERRCODE = 'unique_violation'"));
assert.ok(mig.includes("ERRCODE = 'serialization_failure'")); // 0015 fail-closed kept
assert.ok(mig.includes('pg_advisory_xact_lock'));
// Graceful pre-migration: route treats missing crop columns as
// missing-object and falls back to the full paged scan; probe
// surfaces 0022 in metrics until the owner runs it.
const routeSrc = readFileSync(new URL('../src/app/api/verify/route.ts', import.meta.url), 'utf8');
assert.ok(routeSrc.includes('isMissingObjectError(candidateError)'));
assert.ok(routeSrc.includes('!indexedLookupDone && !duplicate'));
assert.ok(routeSrc.includes('0022_duplicate_photo_crop_bands.sql'));
const migStatus = readFileSync(new URL('../src/lib/migration-status.ts', import.meta.url), 'utf8');
assert.ok(migStatus.includes('user_actions.verify_photo_crop_hash_bands'));
assert.ok(migStatus.includes('verify_photo_crop_dhash_band6'));
// Clarification extraction: disposal.ts re-exports the same
// functions the new module defines (callers unchanged).
assert.equal(disposalMod.disposalClarification, clarMod.disposalClarification);
assert.equal(disposalMod.applyDisposalClarificationAnswer, clarMod.applyDisposalClarificationAnswer);
assert.equal(disposalMod.disposalClarificationQuestion, clarMod.disposalClarificationQuestion);
console.log('crop-band indexing + clarification extraction ok');
