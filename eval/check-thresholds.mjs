// Warn-only proposed-gate checker. --enforce exits 1 (use only after owner adoption recorded in docs/eval/acceptance-thresholds.md).
import {PROPOSED_ACCEPTANCE_GATES as G, wilson95Lower} from "./thresholds.mjs";
import fs from "node:fs";
const enforce=process.argv.includes("--enforce");
const file=process.argv.find(a=>a.endsWith(".json"));
const m=file?JSON.parse(fs.readFileSync(file,"utf8")):{exact:0.913,correct:274,attempted:300,macroF1:0.928,validRate:0.97,trashRecall:0.92};
const g=G.trashnetHeldout, checks=[
 ["attempted",m.attempted,g.minAttempted], ["exact",m.exact,g.minExactAttempted],
 ["wilsonLower",wilson95Lower(m.correct,m.attempted),g.minExactAttemptedWilson95Lower],
 ["macroF1",m.macroF1,g.minMacroF1],["validRate",m.validRate,g.minValidRate],["trashRecall",m.trashRecall,g.minTrashRecall]];
let fail=0; for(const [n,v,t] of checks){const ok=v>=t; if(!ok)fail++; console.log(`${ok?"PASS":"FAIL"} ${n} ${v} >= ${t}`)}
console.log(`proposed gates (${G.status}): ${checks.length-fail}/${checks.length}`);
if(enforce&&fail)process.exit(1);
