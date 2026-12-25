// Per-instance in-flight DIY generation lock. Identical requests
// share one provider call and the leader's actual result: the
// first reserves the key synchronously, followers wait for the
// leader's ideas (not a reread of the shared diy_ideas field,
// which a different-filter refresh may have overwritten), then
// reserve in turn — so a follower whose leader stored nothing
// still generates under the lock instead of racing other woken
// followers. Best effort across instances.
export interface DiyLeaderResult {
  success: boolean;
  ideas?: unknown[];
}
export type DiyInFlightMap = Map<string, Promise<DiyLeaderResult>>;

export function isStoredOnlyLookup(params: URLSearchParams): boolean {
  return params.get('refresh') !== '1' && params.get('storedOnly') === '1';
}

// A storedOnly lookup (reopening a saved project) is read-only:
// it must never generate — no idea generation, no photo-tips
// backfill, no vision re-read — and never claim refresh quota.
// Missing tips on a legacy set are filled only on a normal open.
export function shouldFillPhotoTips(params: URLSearchParams, needsTips: boolean): boolean {
  return needsTips && !isStoredOnlyLookup(params);
}

export async function acquireDiyGeneration(
  inFlight: DiyInFlightMap,
  key: string,
): Promise<{
  waitedForLeader: boolean;
  leaderIdeas: unknown[] | null;
  release: (result: DiyLeaderResult) => void;
}> {
  let waitedForLeader = false;
  let leaderIdeas: unknown[] | null = null;
  for (;;) {
    const existing = inFlight.get(key);
    if (!existing) break;
    const result = await existing;
    if (result.success) {
      waitedForLeader = true;
      if (Array.isArray(result.ideas) && result.ideas.length > 0) {
        leaderIdeas = result.ideas;
      }
    }
    // Loop and reserve before generating: waking followers must
    // not all generate when the leader stored nothing.
  }
  let resolveLeader: (result: DiyLeaderResult) => void = () => {};
  inFlight.set(key, new Promise<DiyLeaderResult>((resolve) => { resolveLeader = resolve; }));
  let released = false;
  return {
    waitedForLeader,
    leaderIdeas,
    release: (result: DiyLeaderResult) => {
      if (released) return;
      released = true;
      inFlight.delete(key);
      resolveLeader(result);
    },
  };
}
