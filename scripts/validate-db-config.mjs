#!/usr/bin/env node
/** DB config validation: read-only, offline by default.
 * Checks migration sequence covers RLS/grants/functions and that
 * staging/prod refs are distinct. Live mode (DB_VALIDATE_URL +
 * DB_VALIDATE_ANON_KEY) only GETs PostgREST root; never writes,
 * refuses production host unless DB_VALIDATE_ALLOW_PROD_READ=1.
 */
import { readFileSync, readdirSync } from 'node:fs';
const STAGING='ppdtwqmpnrvstnksmdkb', PROD='bbjyzqowxnanwpplxogl';
let fail=0; const ok=(c,m)=>{console.log(`${c?'OK':'FAIL'} ${m}`); if(!c)fail++;};
ok(STAGING!==PROD,'staging and production refs distinct');
const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).sort();
const all=files.map(f=>readFileSync(`supabase/migrations/${f}`,'utf8')).join('\n');
ok(files.length>=11,`migrations present: ${files.length}`);
for(const [label,re] of [['RLS enabled',/enable row level security/i],['service_role grants',/grant[^;]*service_role/i],['leaderboard fn',/leaderboard_top20/],['period fn',/leaderboard_period_top20/],['analytics fn',/analytics/i],['rate limit fn',/rate_limit/i],['opt-out column',/leaderboard_opt_out/],['double-count guard',/completion_rank|row_number/i]])
  ok(re.test(all),label);
const url=process.env.DB_VALIDATE_URL;
if(url){
  if(url.includes(PROD)&&process.env.DB_VALIDATE_ALLOW_PROD_READ!=='1'){console.error('Refusing production live check without DB_VALIDATE_ALLOW_PROD_READ=1');process.exit(1);}
  const r=await fetch(`${url.replace(/\/$/,'')}/rest/v1/`,{headers:{apikey:process.env.DB_VALIDATE_ANON_KEY||''}});
  ok(r.status<500,`live read-only probe HTTP ${r.status}`);
} else console.log('Offline mode: set DB_VALIDATE_URL for read-only live probe.');
process.exit(fail?1:0);
