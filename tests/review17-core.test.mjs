import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const { materialGuessResponse, MATERIAL_GUESS_KEYS } = await import('../src/lib/material-guess-response.ts');
const { assessDisposal, recyclingPotentialEligible, diyConditionNote } = await import('../src/lib/disposal.ts');
const { verifyAwardFields, verifySaveError } = await import('../src/lib/verify/verify-response.ts');
const { assessServerPhotoHashAsync } = await import('../src/lib/verify/server-photo-hash.ts');
// 1 contract both providers identical keys
for (const source of ['gemini','groq']) {
  const r = materialGuessResponse({material:'cardboard',packaging:'box',condition:'contaminated',uncertain:false,raw:'x',source,note:'n'});
  assert.deepEqual(Object.keys(r).sort(), [...MATERIAL_GUESS_KEYS].sort());
  assert.equal(r.disposal_recommendation,'compost_or_general_waste'); assert.equal(r.recyclable,false);
}
const route = readFileSync(new URL('../src/app/api/material-guess/route.ts',import.meta.url),'utf8');
assert.equal((route.match(/materialGuessResponse\(/g)||[]).length,2,'both providers use builder');
// 2 disposal routes
assert.equal(assessDisposal('trash','clean').disposal_recommendation,'general_waste');
assert.equal(assessDisposal('glass','clean').local_acceptance,'varies_by_program');
assert.equal(recyclingPotentialEligible(assessDisposal('cardboard','contaminated')),false);
assert.match(diyConditionNote('contaminated'),/wash/);
// 3 verify separation
assert.deepEqual(verifyAwardFields({aiApproved:true,saved:false,impactScore:30}),
 {success:false,saved:false,aiApproved:true,approved:false,pointsAwarded:0,awardStatus:'not_saved'});
assert.equal(verifyAwardFields({aiApproved:true,saved:true,impactScore:30}).pointsAwarded,30);
assert.match(verifySaveError({code:'40001'}),/fresh code/);
// 9 targeted leaderboard
const lb = readFileSync(new URL('../src/app/api/leaderboard/route.ts',import.meta.url),'utf8');
assert.match(lb,/targetedOptedOut/); assert.doesNotMatch(lb,/leaderboard_opt_out', true\)\.order/);
// 13 server WebP decode (sharp-generated fixture in memory)
const sharp = (await import('sharp')).default;
const webp = await sharp({create:{width:90,height:80,channels:3,background:{r:200,g:10,b:10}}}).webp().toBuffer();
const assessed = await assessServerPhotoHashAsync(new Uint8Array(webp));
assert.equal(assessed.nearDuplicateCheck,'available'); assert.match(assessed.dhash,/^[0-9a-f]{16}$/);
console.log('review17-core: all passed');
