-- Slice B environmental/analytics SQL (run once in the
-- Supabase SQL editor). The app degrades gracefully until this
-- runs: corrections report persisted:false (preview only) and
-- dashboard analytics falls back to paging rows in JS
-- (src/lib/analytics.ts) with identical totals.
--
-- 1. User-corrected weight / material proportions on scans.
--    Validated server-side in src/lib/scan-corrections.ts
--    (1 g–5 kg, shares only for detected materials, sum
--    normalised to 100); the CHECKs are a second line.
ALTER TABLE public.scans
  ADD COLUMN IF NOT EXISTS corrected_weight_kg numeric(10,4),
  ADD COLUMN IF NOT EXISTS corrected_material_breakdown jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scans_corrected_weight_check'
  ) THEN
    ALTER TABLE public.scans
      ADD CONSTRAINT scans_corrected_weight_check
      CHECK (corrected_weight_kg IS NULL
             OR (corrected_weight_kg >= 0.001 AND corrected_weight_kg <= 5));
  END IF;
END $$;

-- 2. Dashboard analytics aggregated in the database.
--    Double-count guard matches countVerifiedImpactOnce:
--    only the first diy_completed per scan_id contributes
--    points/saving; later completions for the same scan are
--    counted in duplicate_completions_ignored only.
--    verified_estimated_co2_kg is an ESTIMATE attached to
--    verified completions, not a measured saving.
CREATE OR REPLACE FUNCTION public.user_analytics(p_user_id uuid)
RETURNS TABLE (
  total_impact bigint,
  completed_projects bigint,
  verified_estimated_co2_kg numeric,
  duplicate_completions_ignored bigint,
  material_breakdown jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ranked AS (
    SELECT
      a.*,
      CASE
        WHEN a.action_type = 'diy_completed' AND a.scan_id IS NOT NULL
        THEN ROW_NUMBER() OVER (
          -- Partition by action_type too: ranking only within
          -- completions. Partitioning by scan_id alone let an
          -- earlier scanned/diy_selected row for the same scan
          -- take rank 1, pushing the first real completion to
          -- rank 2 so it was dropped as a "duplicate" (JS
          -- countVerifiedImpactOnce counts it).
          PARTITION BY a.scan_id, a.action_type
          ORDER BY a.created_at ASC, a.id ASC
        )
        ELSE 1
      END AS completion_rank
    FROM public.user_actions a
    WHERE a.user_id = p_user_id
  ),
  counted AS (
    SELECT * FROM ranked
    WHERE NOT (action_type = 'diy_completed' AND scan_id IS NOT NULL AND completion_rank > 1)
  ),
  scan_materials AS (
    -- One count per scan per material, however many times the
    -- name repeats inside the array.
    SELECT s.id, LOWER(TRIM(m.material)) AS material_key,
           MIN(TRIM(m.material)) AS material_label
    FROM public.scans s
    CROSS JOIN LATERAL UNNEST(COALESCE(s.materials, '{}'::text[])) AS m(material)
    WHERE s.user_id = p_user_id AND TRIM(m.material) <> ''
    GROUP BY s.id, LOWER(TRIM(m.material))
  ),
  breakdown AS (
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'material', material_label,
          'scans', scans,
          'share_percent', share_percent
        )
        ORDER BY scans DESC, material_label ASC
      ),
      '[]'::jsonb
    ) AS value
    FROM (
      SELECT
        MIN(material_label) AS material_label,
        COUNT(*) AS scans,
        ROUND(
          100.0 * COUNT(*) / NULLIF(
            (SELECT COUNT(*) FROM public.scans WHERE user_id = p_user_id), 0
          ),
          1
        ) AS share_percent
      FROM scan_materials
      GROUP BY material_key
    ) grouped
  )
  SELECT
    COALESCE((SELECT SUM(impact_score) FROM counted), 0),
    (SELECT COUNT(*) FROM counted WHERE action_type = 'diy_completed'),
    COALESCE((
      SELECT SUM(estimated_co2_saved) FROM counted
      WHERE action_type = 'diy_completed'
        AND estimated_co2_saved IS NOT NULL
        AND estimated_co2_saved > 0
    ), 0),
    (SELECT COUNT(*) FROM ranked
     WHERE action_type = 'diy_completed'
       AND scan_id IS NOT NULL AND completion_rank > 1),
    (SELECT value FROM breakdown);
$$;

REVOKE ALL ON FUNCTION public.user_analytics(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_analytics(uuid) FROM anon;
REVOKE ALL ON FUNCTION public.user_analytics(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.user_analytics(uuid) TO service_role;
