/** Separate AI approval from a successfully recorded award. */
export function verifyAwardFields(input: { aiApproved: boolean; saved: boolean; impactScore: number }) {
  const pointsAwarded = input.saved && input.aiApproved ? input.impactScore : 0;
  return {
    success: input.saved,
    saved: input.saved,
    aiApproved: input.aiApproved,
    // Back-compat name, now only true when points were recorded.
    approved: input.saved && input.aiApproved,
    pointsAwarded,
    awardStatus: !input.saved
      ? 'not_saved' as const
      : input.aiApproved ? 'awarded' as const : 'not_awarded' as const,
  };
}
export function verifySaveError(error: { code?: string; message?: string } | null): string {
  if (error?.code === '40001' || /serialization|concurrent/i.test(error?.message || '')) {
    return 'Another submission for this photo was being saved at the same time. Wait a minute, check History, then retry with a fresh code if no points appear.';
  }
  return 'Your project could not be saved to History. Please try again.';
}
