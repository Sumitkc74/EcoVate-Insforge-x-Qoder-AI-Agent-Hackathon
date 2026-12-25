-- Cache / provider-cost instrumentation columns for ai_metrics.
-- App inserts fall back to base columns until this runs.
ALTER TABLE public.ai_metrics
  ADD COLUMN IF NOT EXISTS cache_hit BOOLEAN,
  ADD COLUMN IF NOT EXISTS cost_usd NUMERIC,
  ADD COLUMN IF NOT EXISTS input_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS output_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS cost_status TEXT;
