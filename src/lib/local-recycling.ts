// Location-aware recycling link for the results Recycle tab.
//
// The user's city/ZIP lives only in their browser
// (localStorage) — it is never sent to EcoVate's servers. It
// only fills the Earth911 search link below, which opens on
// Earth911's own site. No local rules are stated here: curbside
// lists vary by place, so the panel tells the user to check
// their local program.

export const RECYCLE_PLACE_STORAGE_KEY = 'ecovate-recycle-place';

// Earth911's recycling search takes ?what=<material>&where=<ZIP
// or city> (pattern seen in Earth911's own article links, e.g.
// search.earth911.com/?what=Construction+Debris&where=...).
// With neither value known, the plain search page is the link.
export function earth911RecyclingSearchUrl(material?: string, place?: string): string {
  const what = (material || '').trim();
  const where = (place || '').trim();
  if (!what && !where) return 'https://search.earth911.com';
  const params = new URLSearchParams();
  if (what) params.set('what', what);
  if (where) params.set('where', where);
  params.set('list_filter', 'all');
  params.set('max_distance', '25');
  return `https://search.earth911.com/?${params.toString()}`;
}
