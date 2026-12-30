/**
 * Owned-supplies server sync, extracted from the results page.
 *
 * Save the owned-supplies picks to the server in the background.
 * Fire-and-forget: the browser copy is already saved, so a failed
 * sync loses nothing — the next open retries. Returns whether the
 * server is up (true/false), or null when the attempt itself
 * failed, so the page can say where the picks live.
 */
import { authedFetch, readApiJson } from './auth/client-auth';

let suppliesBaseUpdatedAt: string | null = null;

/** Record the server copy's updatedAt (from the initial GET). */
export function noteSuppliesBaseUpdatedAt(updatedAt: unknown): void {
  if (typeof updatedAt === 'string') suppliesBaseUpdatedAt = updatedAt;
}

export async function pushSupplies(supplies: string[]): Promise<boolean | null> {
  try {
    const response = await authedFetch('/api/supplies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supplies, baseUpdatedAt: suppliesBaseUpdatedAt ?? undefined }),
    });
    const result = await readApiJson(response);
    noteSuppliesBaseUpdatedAt(result.updatedAt);
    if (result.serverAvailable === true) return true;
    if (result.serverAvailable === false) return false;
    return null;
  } catch {
    return null;
  }
}
