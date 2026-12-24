# Packaging-identification evaluation scaffold

No labels are invented here. To use:
1. Add rows to `fixtures.jsonl`: {"id","image","label":{"packaging_type":null,"materials":[]},"needs_labelling":true}
   A human fills `label` from the photo and sets `needs_labelling:false`.
2. Produce `predictions.jsonl`: {"id","packaging_type","materials":[]} from the model under test.
3. Run: `node eval/score.mjs eval/fixtures.jsonl eval/predictions.jsonl`
Rows still needing labelling are skipped and counted. Report n with every score.
