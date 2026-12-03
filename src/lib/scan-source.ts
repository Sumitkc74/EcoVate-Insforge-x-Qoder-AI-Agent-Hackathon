/**
 * How a scan's details were obtained, shown as a tag on the
 * results page and in History so manual entries are visibly
 * separate from AI vision reads:
 * - manual: the user confirmed/entered product + packaging;
 *   vision was skipped.
 * - ai_vision: Gemini/Groq vision read the photo.
 * - on_device: vision failed and the scan was built from the
 *   on-device reading (OCR/shape/material guess hints).
 * Older scans predate the tag and carry no source.
 */
export type ScanSource = 'manual' | 'ai_vision' | 'on_device';

export function scanSourceLabel(
  source: string | null | undefined,
): string | null {
  switch (source) {
    case 'manual':
      return 'Manual entry';
    case 'ai_vision':
      return 'AI vision';
    case 'on_device':
      return 'On-device reading';
    default:
      return null;
  }
}
