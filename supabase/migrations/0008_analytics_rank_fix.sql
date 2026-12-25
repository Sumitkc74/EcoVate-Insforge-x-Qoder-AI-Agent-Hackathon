-- 0008: fix user_analytics completion ranking.
--
-- Bug: ROW_NUMBER() partitioned only by scan_id, so an earlier
-- non-completion row for the same scan (scanned / diy_selected,
-- the normal order) took rank 1 and the first real
-- diy_completed landed at rank 2+, where the counted/duplicate
-- filters dropped it as a duplicate. The JS fallback
-- (countVerifiedImpactOnce in src/lib/analytics.ts) counts that
-- completion, so RPC and fallback totals disagreed and verified
-- points/saving were under-reported for any scan with a prior
-- scanned/selected row.
--
-- Fix: partition by (scan_id, action_type) so completions rank
-- only among completions. docs/analytics.sql and
-- 0007_analytics.sql carry the same corrected function for
-- fresh installs; this migration repairs a database that
-- already ran the old 0007. Safe to re-run. Until it runs, the
-- RPC under-reports (it does not error), so there is no
-- graceful-degrade signal — run it promptly after deploying.
--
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
