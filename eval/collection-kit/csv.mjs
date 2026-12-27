// Minimal CSV reader for the collection-kit templates.
// Handles quoted fields, embedded commas/quotes and CRLF.
// No dependency: these files are hand-filled by a collector,
// so a forgiving reader with clear errors beats a package.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (quoted) throw new Error('CSV: unterminated quoted field');
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  if (rows.length === 0) return { header: [], records: [] };
  const header = rows[0].map((h) => h.trim());
  const records = rows.slice(1).map((cells, idx) => {
    const rec = { _line: idx + 2 };
    header.forEach((h, j) => { rec[h] = (cells[j] ?? '').trim(); });
    return rec;
  });
  return { header, records };
}

export const splitList = (value) =>
  String(value ?? '').split(';').map((s) => s.trim()).filter(Boolean);

export const isYes = (value) => /^(yes|y|true|1)$/i.test(String(value ?? '').trim());
