/**
 * Persistent provider circuit breaker (Gemini / Groq quota 429s).
 *
 * The backoff modules used to keep state only in module memory:
 * a cold instance, or a second warm instance, re-spent a doomed
 * attempt before re-learning the provider was quota-out. State
 * now also lives in public.provider_circuit (docs/
 * ops-persistence.sql), one row per provider:
 *   provider TEXT PK, open_until TIMESTAMPTZ, reason TEXT,
 *   updated_at TIMESTAMPTZ
 *
 * Callers keep the old synchronous shape (isGeminiBackedOff()
 * etc. are read in the middle of provider selection), so reads
 * answer from memory and kick off a throttled background refresh
 * from the DB; writes update memory at once and upsert in the
 * background. Worst case on a cold instance is unchanged from
 * before — one wasted attempt, then the refresh lands and later
 * calls skip the provider. isProviderCircuitOpen() is the async
 * form for callers that can await the DB state first.
 *
 * Everything degrades to the old in-memory behaviour when the
 * table does not exist yet, Supabase env is absent (tests), or
 * the DB read/write fails: the breaker is an optimisation, never
 * a gate, so no failure here may break a provider call. The
 * Supabase client is imported lazily so importing a backoff
 * module stays side-effect free (and edge-safe).
 */

export type CircuitProvider = 'gemini' | 'groq';

export interface CircuitState {
  /** Epoch ms until which the circuit is open; 0 = closed. */
  openUntil: number;
  reason: string | null;
  /** Epoch ms of the last local or DB update this state came from. */
  updatedAt: number;
}

const CLOSED: CircuitState = { openUntil: 0, reason: null, updatedAt: 0 };
const REFRESH_THROTTLE_MS = 10 * 1000;
const DB_RETRY_AFTER_MS = 10 * 60 * 1000;

const memory = new Map<CircuitProvider, CircuitState>();
const lastRefreshAt = new Map<CircuitProvider, number>();
let dbUnavailableUntil = 0;

export function isOpenAt(state: CircuitState, now: number): boolean {
  return state.openUntil > now;
}

/**
 * Merge a DB row into local state. A DB row newer than the local
 * update wins outright (including a cleared circuit); an older
 * row never shortens a locally noted opening that may not have
 * been upserted yet.
 */
export function mergeCircuitState(local: CircuitState, remote: CircuitState): CircuitState {
  if (remote.updatedAt >= local.updatedAt) return remote;
  return local.openUntil >= remote.openUntil ? local : remote;
}

function localState(provider: CircuitProvider): CircuitState {
  return memory.get(provider) ?? CLOSED;
}

function dbConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
  );
}

async function loadServerDb() {
  const { serverDb } = await import('../data/supabase');
  return serverDb;
}

/** Background refresh, throttled; never throws. */
export async function refreshProviderCircuit(provider: CircuitProvider): Promise<CircuitState> {
  const now = Date.now();
  if (!dbConfigured() || now < dbUnavailableUntil) return localState(provider);
  if (now - (lastRefreshAt.get(provider) || 0) < REFRESH_THROTTLE_MS) {
    return localState(provider);
  }
  lastRefreshAt.set(provider, now);
  try {
    const serverDb = await loadServerDb();
    const { data, error } = await serverDb
      .from('provider_circuit')
      .select('open_until, reason, updated_at')
      .eq('provider', provider)
      .maybeSingle();
    if (error) {
      // Table not created yet (or DB down): stay in-memory and
      // do not hammer a failing query on every provider call.
      dbUnavailableUntil = Date.now() + DB_RETRY_AFTER_MS;
      return localState(provider);
    }
    if (!data) return localState(provider);
    const row = data as { open_until: string | null; reason: string | null; updated_at: string | null };
    const remote: CircuitState = {
      openUntil: row.open_until ? Date.parse(row.open_until) || 0 : 0,
      reason: row.reason ?? null,
      updatedAt: row.updated_at ? Date.parse(row.updated_at) || 0 : 0,
    };
    const merged = mergeCircuitState(localState(provider), remote);
    memory.set(provider, merged);
    return merged;
  } catch {
    dbUnavailableUntil = Date.now() + DB_RETRY_AFTER_MS;
    return localState(provider);
  }
}

async function persist(provider: CircuitProvider, state: CircuitState): Promise<void> {
  if (!dbConfigured() || Date.now() < dbUnavailableUntil) return;
  try {
    const serverDb = await loadServerDb();
    const { error } = await serverDb.from('provider_circuit').upsert(
      [
        {
          provider,
          open_until: state.openUntil > 0 ? new Date(state.openUntil).toISOString() : null,
          reason: state.reason,
          updated_at: new Date(state.updatedAt).toISOString(),
        },
      ],
      { onConflict: 'provider' },
    );
    if (error) dbUnavailableUntil = Date.now() + DB_RETRY_AFTER_MS;
  } catch {
    dbUnavailableUntil = Date.now() + DB_RETRY_AFTER_MS;
  }
}

/** Synchronous read for existing call sites; refreshes in background. */
export function isCircuitOpen(provider: CircuitProvider): boolean {
  void refreshProviderCircuit(provider);
  return isOpenAt(localState(provider), Date.now());
}

/** Awaitable read: DB state (when available) decides. */
export async function isProviderCircuitOpen(provider: CircuitProvider): Promise<boolean> {
  const state = await refreshProviderCircuit(provider);
  return isOpenAt(state, Date.now());
}

export function openCircuit(provider: CircuitProvider, durationMs: number, reason: string): void {
  const now = Date.now();
  const wasOpen = isOpenAt(localState(provider), now);
  const state: CircuitState = { openUntil: now + durationMs, reason, updatedAt: now };
  memory.set(provider, state);
  void persist(provider, state);
  // Quota/rate-limit fallback is an owner-visible event, not
  // just a log line: alert once per provider per hour (the
  // alert cooldown). Only on the closed->open edge, so repeat
  // opens while already open do not re-alert. Dynamic import:
  // alerts pulls in the DB client, and this module is read in
  // the middle of provider selection.
  if (!wasOpen) {
    void import('../alerts')
      .then((alerts) => alerts.recordProviderCircuitAlert(provider))
      .catch(() => { /* circuit state above still stands */ });
  }
}

export function closeCircuit(provider: CircuitProvider): void {
  // Only write when this instance believed it open: a success on
  // a healthy provider must not add a DB write to every AI call.
  // The row's open_until expiry closes it for other instances.
  if (!isOpenAt(localState(provider), Date.now()) && localState(provider).openUntil === 0) return;
  const state: CircuitState = { openUntil: 0, reason: null, updatedAt: Date.now() };
  memory.set(provider, state);
  void persist(provider, state);
}

export function circuitSnapshot(): Record<CircuitProvider, { open: boolean; openUntil: string | null; reason: string | null }> {
  const now = Date.now();
  const snap = (provider: CircuitProvider) => {
    const state = localState(provider);
    return {
      open: isOpenAt(state, now),
      openUntil: state.openUntil > now ? new Date(state.openUntil).toISOString() : null,
      reason: isOpenAt(state, now) ? state.reason : null,
    };
  };
  return { gemini: snap('gemini'), groq: snap('groq') };
}

/** Test hook: forget in-memory state (DB rows are untouched). */
export function resetCircuitMemoryForTests(): void {
  memory.clear();
  lastRefreshAt.clear();
  dbUnavailableUntil = 0;
}
