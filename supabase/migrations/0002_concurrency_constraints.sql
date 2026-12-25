-- Cross-instance concurrency guarantees (run once in Supabase SQL editor).
-- One awarded verification per user+scan, across all instances:
CREATE UNIQUE INDEX IF NOT EXISTS user_actions_one_completed
  ON public.user_actions (user_id, scan_id)
  WHERE action_type = 'diy_completed';
-- Scan dedupe columns first (older installs predate them in
-- 0001; the index below fails without image_hash):
ALTER TABLE public.scans ADD COLUMN IF NOT EXISTS image_hash TEXT;
ALTER TABLE public.scans ADD COLUMN IF NOT EXISTS scan_source TEXT;
-- Scan dedupe lookup index (not unique: corrected rescans of the
-- same photo legitimately create a second row):
CREATE INDEX IF NOT EXISTS scans_user_image_hash
  ON public.scans (user_id, image_hash);

ALTER TABLE public.usage_attempts ADD COLUMN IF NOT EXISTS scan_id UUID;

-- Aggregated alert counting across instances.
CREATE TABLE IF NOT EXISTS public.alert_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  route TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alert_events_route_kind_time
  ON public.alert_events (route, kind, created_at);
