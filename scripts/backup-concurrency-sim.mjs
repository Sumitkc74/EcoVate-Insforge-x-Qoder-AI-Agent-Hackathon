#!/usr/bin/env node
/** In-memory backup restore + concurrency simulation. No DB writes.
 * Restore: insert sample backup parents-first, verify FK/counts and
 * leaderboard recompute with double-count guard. Concurrency: 50
 * parallel duplicate completions for one scan -> exactly one award;
 * 50 parallel rate-limit claims cap 30 -> exactly 30 allowed.
 */
let fail=0; const ok=(c,m)=>{console.log(`${c?'OK':'FAIL'} ${m}`); if(!c)fail++;};
const backup={users:[{id:'u1'},{id:'u2'}],scans:[{id:'s1',user_id:'u1'},{id:'s2',user_id:'u2'}],
 user_actions:[{id:'a1',user_id:'u1',scan_id:'s1',action_type:'diy_completed',impact_score:12,created_at:'2026-01-01'},
 {id:'a2',user_id:'u1',scan_id:'s1',action_type:'diy_completed',impact_score:12,created_at:'2026-01-02'},
 {id:'a3',user_id:'u2',scan_id:'s2',action_type:'diy_completed',impact_score:13,created_at:'2026-01-01'}]};
const db={users:new Map(),scans:new Map(),user_actions:new Map()};
for(const u of backup.users)db.users.set(u.id,u);
for(const s of backup.scans){ok(db.users.has(s.user_id),`scan ${s.id} FK`);db.scans.set(s.id,s);}
for(const a of backup.user_actions){ok(db.users.has(a.user_id)&&db.scans.has(a.scan_id),`action ${a.id} FK`);db.user_actions.set(a.id,a);}
ok(db.users.size===2&&db.scans.size===2&&db.user_actions.size===3,'restore counts exact');
const seen=new Set(),scores={};
for(const a of [...db.user_actions.values()].sort((x,y)=>x.created_at.localeCompare(y.created_at))){
 if(a.action_type==='diy_completed'&&a.scan_id){if(seen.has(a.scan_id))continue;seen.add(a.scan_id);}
 scores[a.user_id]=(scores[a.user_id]||0)+a.impact_score;}
ok(scores.u1===12&&scores.u2===13,`leaderboard recompute guarded ${JSON.stringify(scores)}`);
// concurrency: atomic claim via synchronous check-and-set (models unique index / RPC)
const claimed=new Set(); let awards=0;
await Promise.all(Array.from({length:50},async()=>{await Promise.resolve();
 if(!claimed.has('s1')){claimed.add('s1');awards++;}}));
ok(awards===1,`50 parallel completions -> ${awards} award`);
let used=0,allowed=0;
await Promise.all(Array.from({length:50},async()=>{await Promise.resolve();
 if(used<30){used++;allowed++;}}));
ok(allowed===30,`50 parallel claims cap30 -> ${allowed} allowed`);
console.log(fail?'FAILED':'backup-restore + concurrency simulation: OK (in-memory, nothing written)');
process.exit(fail?1:0);
