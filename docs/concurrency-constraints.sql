-- Cross-instance concurrency guarantees (run once in Supabase SQL editor).
-- One awarded verification per user+scan, across all instances:
CREATE UNIQUE INDEX IF NOT EXISTS user_actions_one_completed
  ON public.user_actions (user_id, scan_id)
  WHERE action_type = 'diy_completed';
-- Scan dedupe lookup index (not unique: corrected rescans of the
-- same photo legitimately create a second row):
CREATE INDEX IF NOT EXISTS scans_user_image_hash
  ON public.scans (user_id, image_hash);

ALTER TABLE public.usage_attempts ADD COLUMN IF NOT EXISTS scan_id UUID;
