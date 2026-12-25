-- Ops persistence (run once in the Supabase SQL editor; safe to re-run).
--
-- Everything here is optional at runtime: the code degrades
-- gracefully until this runs (verify inserts fall back a tier,
-- the provider circuit stays in-memory, /api/metrics reports
-- alert_events failures only). Running it makes three things
-- durable across server instances:
--   1. verify outcome + reason on each verification row,
--   2. the Gemini/Groq quota circuit breaker,
--   3. every ai_metric (successes and latency included).

-- 1. Precise verification outcome. action_type alone cannot tell
-- inconclusive from unavailable (both diy_pending) or say why a
-- project failed. Values come from classifyVerifyOutcome
-- (src/lib/verify/verify-outcome.ts); verify_reason is its
-- machine-readable reasonCode, null when approved.
ALTER TABLE public.user_actions
  ADD COLUMN IF NOT EXISTS verify_outcome TEXT
    CHECK (verify_outcome IN ('approved', 'inconclusive', 'failed', 'unavailable')),
  ADD COLUMN IF NOT EXISTS verify_reason TEXT;
CREATE INDEX IF NOT EXISTS user_actions_verify_outcome_time
  ON public.user_actions (verify_outcome, created_at)
  WHERE verify_outcome IS NOT NULL;

-- 2. Provider circuit breaker: one row per provider, open_until
-- in the future means "skip this provider, it is quota-out".
-- Server-only: RLS on, no policies, service role bypasses.
CREATE TABLE IF NOT EXISTS public.provider_circuit (
  provider TEXT PRIMARY KEY CHECK (provider IN ('gemini', 'groq')),
  open_until TIMESTAMPTZ,
  reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.provider_circuit ENABLE ROW LEVEL SECURITY;

-- 3. ai_metric rows: route/outcome/provider/latency only, never
-- user ids, photos, or codes. The app prunes rows older than
-- 90 days (at most once a day per instance). Server-only, as
-- above.
CREATE TABLE IF NOT EXISTS public.ai_metrics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  route TEXT NOT NULL,
  outcome TEXT NOT NULL,
  provider TEXT,
  latency_ms INTEGER,
  unavailable BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_metrics_route_time
  ON public.ai_metrics (route, created_at);
CREATE INDEX IF NOT EXISTS ai_metrics_created
  ON public.ai_metrics (created_at);
ALTER TABLE public.ai_metrics ENABLE ROW LEVEL SECURITY;

-- Verify after running:
--   select column_name from information_schema.columns
--    where table_name = 'user_actions'
--      and column_name in ('verify_outcome', 'verify_reason');
--   select * from public.provider_circuit;
--   select route, outcome, count(*) from public.ai_metrics
--    group by 1, 2 order by 1, 2;
-- Then: curl -H "X-Backup-Token: $BACKUP_TOKEN" \
--         "https://ecovate.sumitkc74.com.np/api/metrics?hours=24"
-- (source should read "ai_metrics" once new AI calls land.)
