/**
 * Server-side project-choice validation for /api/verify and
 * /api/actions.
 *
 * The submitted project title used to be trusted: /api/verify took
 * projectTitle and packagingType from the form and never checked
 * them against the saved choice, so a submission could name a
 * trivial "project" ("plain bottle") with a photo of the untouched
 * packaging and the challenge code. The title is now only a
 * selector: it must match a title the server already holds — an
 * idea stored on the scan row (scans.diy_ideas, written by
 * /api/diy-ideas) or the saved diy_selected action — and the
 * canonical stored spelling is what gets judged and recorded.
 * Packaging type likewise comes from server rows, never the form.
 */

export function normalizeProjectTitle(title: unknown): string {
  return typeof title === 'string'
    ? title.trim().replace(/\s+/g, ' ').toLowerCase()
    : '';
}

/** Titles of the ideas stored on a scan row, in stored order. */
export function storedIdeaTitles(diyIdeas: unknown): string[] {
  if (!Array.isArray(diyIdeas)) return [];
  const titles: string[] = [];
  for (const idea of diyIdeas) {
    const title = (idea as { title?: unknown } | null)?.title;
    if (typeof title === 'string' && title.trim()) titles.push(title);
  }
  return titles;
}

/**
 * The canonical stored title matching `submitted`, or null when
 * the submitted title is not one the server holds. Matching is
 * exact after trim/whitespace/case normalization — a near-miss
 * title is a different project, not a typo to forgive.
 */
export function matchStoredProjectTitle(
  submitted: unknown,
  storedTitles: readonly (string | null | undefined)[],
): string | null {
  const wanted = normalizeProjectTitle(submitted);
  if (!wanted) return null;
  for (const title of storedTitles) {
    if (typeof title === 'string' && normalizeProjectTitle(title) === wanted) {
      return title;
    }
  }
  return null;
}

export type VerifyProjectResolution =
  | { ok: true; title: string }
  | { ok: false; error: string };

/**
 * Resolve the project a verification is actually for.
 *
 * Points mode (requireSelected): a saved diy_selected choice must
 * exist, the submitted title must be that choice, and — when the
 * scan holds stored ideas — the title must be one of them, so a
 * choice row planted before this check existed cannot name a
 * project the server never offered. Legacy rows with no stored
 * ideas keep working on the saved choice alone.
 *
 * Feedback mode: the title must match a stored idea or the saved
 * choice; there is nothing to award, but the AI prompt still must
 * not be steerable to an arbitrary "project".
 */
export function resolveVerifyProjectTitle(input: {
  submitted: unknown;
  ideaTitles: readonly string[];
  selectedTitle: string | null | undefined;
  hasSelectedChoice: boolean;
  requireSelected: boolean;
}): VerifyProjectResolution {
  const { submitted, ideaTitles, selectedTitle, hasSelectedChoice, requireSelected } = input;
  if (requireSelected && !hasSelectedChoice) {
    return { ok: false, error: 'Choose a DIY idea first.' };
  }
  const inIdeas = matchStoredProjectTitle(submitted, ideaTitles);
  const matchesSelected = matchStoredProjectTitle(submitted, [selectedTitle]);
  if (requireSelected) {
    if (selectedTitle && !matchesSelected) {
      return { ok: false, error: 'This is not the project you chose. Open your chosen project and verify that one.' };
    }
    if (ideaTitles.length > 0 && !inIdeas) {
      return { ok: false, error: 'Choose a DIY idea first.' };
    }
    const title = inIdeas ?? matchesSelected;
    if (!title) return { ok: false, error: 'Choose a DIY idea first.' };
    return { ok: true, title };
  }
  const title = inIdeas ?? matchesSelected;
  if (!title) return { ok: false, error: 'Choose a DIY idea first.' };
  return { ok: true, title };
}
