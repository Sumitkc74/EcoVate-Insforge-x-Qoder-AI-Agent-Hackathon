#!/usr/bin/env node
// Auth relink planner for disaster-recovery option 3
// (docs/disaster-recovery.md): a new Supabase project where users
// signed in fresh and got NEW auth ids, so restored public.users
// rows (old ids) must be remapped old -> new.
//
// Review-first and offline by design:
//   * Reads two local exports only. No network, no env, no secrets.
//   * Default is a dry run: prints the plan + SQL, writes nothing.
//   * It NEVER executes SQL. The owner reviews the emitted SQL and
//     runs it manually in the scratch/new project's SQL editor.
//   * Mapping is by verified, normalized email ONLY (trim +
//     lowercase). No dot/plus-tag folding, no name/avatar matching.
//   * Guest (@anon...) rows, duplicate emails, unverified new auth
//     rows, and unmatched rows are listed and left unmapped.
//   * Prod-looking input (or writing output files) requires the
//     explicit --confirm-scratch flag.
//
// Usage:
//   node scripts/auth-relink-plan.mjs --old restored-users.json \
//     --new new-auth-users.csv [--target scratch-ref]
//   node scripts/auth-relink-plan.mjs --old ... --new ... \
//     --confirm-scratch --out plan.json --sql-out relink.sql
//
// Old export: restored public.users rows (id, email; optional name,
// avatar, sustainability_score, leaderboard_opt_out, created_at).
// New export: new auth.users rows (id, email, and a verified marker:
// email_confirmed_at / confirmed_at non-empty, or email_verified
// true). JSON array, {users|data|rows:[...]}, {tables:{users:[...]}}
// or CSV with a header row are accepted for either file.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CHILD_TABLES = [
  'scans', 'user_actions', 'usage_attempts',
  'project_checklists', 'user_supplies',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const normalizeEmail = (v) =>
  (typeof v === 'string' ? v.trim().toLowerCase() : '');

export const isGuestEmail = (email) =>
  /(^|@)anon(\.|@)/.test(email) || email.endsWith('@anon.ecovate.local');

function isVerified(row) {
  for (const k of ['email_confirmed_at', 'confirmed_at']) {
    if (typeof row[k] === 'string' && row[k].trim()) return true;
  }
  const v = row.email_verified ?? row.verified;
  return v === true || v === 'true' || v === 't' || v === 1;
}

// --- export parsing -------------------------------------------------

export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) =>
    Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function parseExport(text, label = 'export') {
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`${label}: file is empty`);
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return parseCsv(text);
  }
  let data;
  try { data = JSON.parse(trimmed); } catch (e) {
    throw new Error(`${label}: invalid JSON (${e.message})`);
  }
  const candidates = [
    data, data?.users, data?.data, data?.rows,
    data?.tables?.users, data?.tables?.auth_users, data?.auth_users,
  ];
  const rows = candidates.find((c) => Array.isArray(c));
  if (!rows) {
    throw new Error(`${label}: no row array found (expected a JSON `
      + 'array, {users|data|rows:[...]}, or {tables:{users:[...]}})');
  }
  return rows;
}

// --- plan -----------------------------------------------------------

const brief = (row, email) => ({ id: row.id ?? null, email: email || null });

export function buildRelinkPlan(oldRows, newRows) {
  const unmapped = [];
  const duplicates = [];
  const guests = [];

  const clean = (rows, side) => {
    const out = [];
    for (const row of rows) {
      const email = normalizeEmail(row?.email);
      const id = typeof row?.id === 'string' ? row.id.trim().toLowerCase() : '';
      if (!UUID_RE.test(id) || !EMAIL_RE.test(email)) {
        unmapped.push({ side, ...brief(row ?? {}, email),
          reason: 'invalid_id_or_email' });
        continue;
      }
      out.push({ ...row, id, email });
    }
    return out;
  };

  const olds = clean(oldRows, 'old');
  const news = clean(newRows, 'new_auth');

  // Duplicate ids on either side: never guess which row wins.
  for (const [rows, side] of [[olds, 'old'], [news, 'new_auth']]) {
    const seen = new Map();
    for (const r of rows) seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
    for (const r of rows) {
      if (seen.get(r.id) > 1) {
        duplicates.push({ side, ...brief(r, r.email), reason: 'duplicate_id' });
      }
    }
  }
  const dupIds = new Set(duplicates.map((d) => `${d.side}:${d.id}`));
  const oldOk = olds.filter((r) => !dupIds.has(`old:${r.id}`));
  const newOk = news.filter((r) => !dupIds.has(`new_auth:${r.id}`));

  const groupByEmail = (rows) => {
    const m = new Map();
    for (const r of rows) m.set(r.email, [...(m.get(r.email) ?? []), r]);
    return m;
  };
  const oldByEmail = groupByEmail(oldOk);
  const newByEmail = groupByEmail(newOk);

  const mapped = [];
  const alreadyLinked = [];
  const matchedNewIds = new Set();

  for (const old of oldOk) {
    if (isGuestEmail(old.email)) {
      guests.push({ ...brief(old, old.email), reason: 'guest_anon_no_email_to_relink' });
      continue;
    }
    if (oldByEmail.get(old.email).length > 1) {
      duplicates.push({ side: 'old', ...brief(old, old.email),
        reason: 'duplicate_email_in_restored_users' });
      continue;
    }
    const candidates = newByEmail.get(old.email) ?? [];
    if (!candidates.length) {
      unmapped.push({ side: 'old', ...brief(old, old.email),
        reason: 'no_new_auth_match' });
      continue;
    }
    if (candidates.length > 1) {
      duplicates.push({ side: 'new_auth', ...brief(old, old.email),
        reason: 'duplicate_email_in_new_auth',
        new_ids: candidates.map((c) => c.id) });
      continue;
    }
    const [fresh] = candidates;
    if (!isVerified(fresh)) {
      unmapped.push({ side: 'old', ...brief(old, old.email),
        reason: 'new_auth_email_not_verified', new_id: fresh.id });
      continue;
    }
    matchedNewIds.add(fresh.id);
    if (fresh.id === old.id) {
      alreadyLinked.push({ id: old.id, email: old.email });
    } else {
      mapped.push({ old_id: old.id, new_id: fresh.id, email: old.email, old_row: old });
    }
  }

  const extraNewAuth = newOk
    .filter((r) => !matchedNewIds.has(r.id)
      && !alreadyLinked.some((a) => a.id === r.id))
    .map((r) => ({ ...brief(r, r.email),
      reason: isGuestEmail(r.email) ? 'guest_anon_in_new_auth'
        : isVerified(r) ? 'no_restored_user_with_this_email'
          : 'email_not_verified' }));

  return {
    mapped, already_linked: alreadyLinked, unmapped, duplicates,
    guests, extra_new_auth: extraNewAuth,
    counts: {
      old_rows: oldRows.length, new_auth_rows: newRows.length,
      mapped: mapped.length, already_linked: alreadyLinked.length,
      unmapped: unmapped.length, duplicates: duplicates.length,
      guests: guests.length, extra_new_auth: extraNewAuth.length,
    },
  };
}

// --- SQL ------------------------------------------------------------

const sqlStr = (v) => `'${String(v).replaceAll("'", "''")}'`;

function userInsert(m) {
  const r = m.old_row;
  const cols = ['id', 'email'];
  const vals = [sqlStr(m.new_id), sqlStr(m.email)];
  const sets = ['email = excluded.email'];
  const add = (col, val) => { cols.push(col); vals.push(val); sets.push(`${col} = excluded.${col}`); };
  if (typeof r.name === 'string' && r.name) add('name', sqlStr(r.name));
  if (typeof r.avatar === 'string' && r.avatar) add('avatar', sqlStr(r.avatar));
  const score = Number(r.sustainability_score);
  if (r.sustainability_score !== undefined && r.sustainability_score !== ''
      && Number.isFinite(score)) add('sustainability_score', String(Math.trunc(score)));
  const opt = r.leaderboard_opt_out;
  if (opt === true || opt === 'true' || opt === 't') add('leaderboard_opt_out', 'true');
  else if (opt === false || opt === 'false' || opt === 'f') add('leaderboard_opt_out', 'false');
  if (typeof r.created_at === 'string' && !Number.isNaN(Date.parse(r.created_at))) {
    add('created_at', sqlStr(r.created_at));
  }
  return `insert into public.users (${cols.join(', ')})\n`
    + `values (${vals.join(', ')})\n`
    + `on conflict (id) do update set ${sets.join(', ')};`;
}

export function renderSql(plan) {
  const head = [
    '-- EcoVate auth relink (DR option 3). REVIEW BEFORE RUNNING.',
    '-- Owner-run only, in the NEW/scratch project SQL editor.',
    '-- Storage keys are untouched: rows keep their restored keys,',
    '-- including old-id folders. Do not rename bucket objects.',
    `-- Mapped: ${plan.counts.mapped}; unmapped/duplicates/guests `
      + 'are listed in the plan and NOT touched by this SQL.',
    'begin;',
  ];
  if (!plan.mapped.length) {
    return [...head, '-- No mappings: nothing to do.', 'commit;', ''].join('\n');
  }
  const lines = [...head, '', '-- Guards: abort the whole transaction if the',
    '-- live rows do not match the reviewed plan.'];
  for (const m of plan.mapped) {
    lines.push(
      'do $$ begin',
      `  if not exists (select 1 from public.users where id = ${sqlStr(m.old_id)}`,
      `      and lower(email) = ${sqlStr(m.email)}) then`,
      `    raise exception 'relink guard: restored user % missing/email mismatch', ${sqlStr(m.old_id)};`,
      '  end if;',
      `  if not exists (select 1 from auth.users where id = ${sqlStr(m.new_id)}`,
      `      and lower(email) = ${sqlStr(m.email)} and email_confirmed_at is not null) then`,
      `    raise exception 'relink guard: new auth user % missing/unverified', ${sqlStr(m.new_id)};`,
      '  end if;',
      // Fresh sign-in may have created new-id child rows; a supplies
      // row (PK user_id) or same checklist would collide on update.
      // Abort for manual merge instead of overwriting either side.
      `  if exists (select 1 from public.user_supplies where user_id = ${sqlStr(m.new_id)})`,
      `     and exists (select 1 from public.user_supplies where user_id = ${sqlStr(m.old_id)}) then`,
      `    raise exception 'relink guard: user_supplies exists for both ids of %; merge manually', ${sqlStr(m.email)};`,
      '  end if;',
      `  if exists (select 1 from public.project_checklists n`,
      `      join public.project_checklists o on o.scan_id = n.scan_id`,
      `        and o.project_title = n.project_title`,
      `      where n.user_id = ${sqlStr(m.new_id)} and o.user_id = ${sqlStr(m.old_id)}) then`,
      `    raise exception 'relink guard: checklist conflict for %; merge manually', ${sqlStr(m.email)};`,
      '  end if;',
      'end $$;',
    );
  }
  lines.push('', '-- 1) New-id profile rows first (children FK to users).');
  for (const m of plan.mapped) lines.push(userInsert(m));
  lines.push('', '-- 2) Move children BEFORE deleting old rows: child FKs',
    '--    cascade on delete, so deleting first would erase history.');
  for (const table of CHILD_TABLES) {
    for (const m of plan.mapped) {
      lines.push(`update public.${table} set user_id = ${sqlStr(m.new_id)} `
        + `where user_id = ${sqlStr(m.old_id)};`);
    }
  }
  lines.push('', '-- 3) Only now delete the old-id user rows.');
  for (const m of plan.mapped) {
    lines.push(`delete from public.users where id = ${sqlStr(m.old_id)};`);
  }
  lines.push('commit;', '',
    '-- Post-checks (read-only; run after commit, expect old_rows = 0',
    '-- and cached_score = recomputed_score, else investigate before',
    '-- reopening; leaderboard itself recomputes from user_actions):');
  for (const m of plan.mapped) {
    lines.push(
      `select ${sqlStr(m.email)} as email,`,
      `  (select count(*) from public.users where id = ${sqlStr(m.old_id)}) as old_rows,`,
      ...CHILD_TABLES.map((t) =>
        `  (select count(*) from public.${t} where user_id = ${sqlStr(m.new_id)}) as ${t},`),
      `  (select sustainability_score from public.users where id = ${sqlStr(m.new_id)}) as cached_score,`,
      `  (select coalesce(sum(impact_score), 0) from public.user_actions`,
      `     where user_id = ${sqlStr(m.new_id)}) as recomputed_score;`,
    );
  }
  return `${lines.join('\n')}\n`;
}

// --- CLI ------------------------------------------------------------

export function looksProd(...texts) {
  return texts.some((t) => /\bprod(uction)?\b/i.test(t ?? ''));
}

export function parseArgs(argv) {
  const args = { confirmScratch: false };
  const valueFlags = {
    '--old': 'old', '--new': 'new', '--out': 'out',
    '--sql-out': 'sqlOut', '--target': 'target',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--confirm-scratch') args.confirmScratch = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (valueFlags[a]) {
      if (!argv[i + 1]) throw new Error(`${a} needs a value`);
      args[valueFlags[a]] = argv[i + 1]; i += 1;
    } else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

const USAGE = `Usage:
  node scripts/auth-relink-plan.mjs --old <restored-users.json|csv> \\
    --new <new-auth-users.json|csv> [--target <scratch label>]
  Add --confirm-scratch --out plan.json --sql-out relink.sql to write
  files. Default is a dry run: prints plan + SQL, writes nothing,
  never connects anywhere. Review the SQL, then run it yourself in
  the new/scratch project's SQL editor.`;

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) { console.log(USAGE); return 0; }
  if (!args.old || !args.new) throw new Error(`--old and --new are required\n${USAGE}`);
  const oldText = readFileSync(args.old, 'utf8');
  const newText = readFileSync(args.new, 'utf8');
  for (const [label, text] of [['--old', oldText], ['--new', newText]]) {
    if (/service[_-]?role/i.test(text)) {
      throw new Error(`${label} input mentions a service-role key. `
        + 'Export only id, email, and the verified timestamp; '
        + 'never put keys in these files.');
    }
  }
  const prodLooking = looksProd(basename(args.old), basename(args.new),
    args.target, oldText.slice(0, 2000), newText.slice(0, 2000));
  if (prodLooking && !args.confirmScratch) {
    throw new Error('input looks production-related (prod/production in '
      + 'a filename, --target, or export header). Refusing. If this is '
      + 'really the scratch/new project, re-run with --confirm-scratch '
      + 'after checking the project ref out loud.');
  }
  if ((args.out || args.sqlOut) && !args.confirmScratch) {
    throw new Error('writing plan/SQL files requires --confirm-scratch '
      + '(confirm the target is the scratch/new project, not production)');
  }
  const plan = buildRelinkPlan(
    parseExport(oldText, '--old'), parseExport(newText, '--new'));
  const sql = renderSql(plan);
  const ordered = { dry_run: !(args.out || args.sqlOut),
    target: args.target ?? null, counts: plan.counts,
    mapped: plan.mapped.map(({ old_row, ...m }) => m),
    already_linked: plan.already_linked, unmapped: plan.unmapped,
    duplicates: plan.duplicates, guests: plan.guests,
    extra_new_auth: plan.extra_new_auth };
  if (args.out) writeFileSync(args.out, `${JSON.stringify(ordered, null, 2)}\n`);
  if (args.sqlOut) writeFileSync(args.sqlOut, sql);
  console.log(JSON.stringify(ordered, null, 2));
  if (!args.sqlOut) console.log(`\n--- SQL (dry run, not executed) ---\n${sql}`);
  else console.log(`\nWrote ${args.sqlOut} — review it, then run it `
    + 'yourself in the scratch/new project SQL editor.');
  return 0;
}

if (process.argv[1]
    && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(); } catch (e) {
    console.error(`auth-relink-plan: ${e.message}`);
    process.exitCode = 2;
  }
}
