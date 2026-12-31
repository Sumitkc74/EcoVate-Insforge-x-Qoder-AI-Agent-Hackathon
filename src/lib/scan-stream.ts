/**
 * Scan progress stream reader, extracted from the scan page so
 * the parsing is testable without rendering the page.
 */

// The scan's real stages, as the server reports them — the same
// words the coordinator emits, plus 'saving' for the claim + save
// after the analysis. The page shows one of these while the scan
// runs; nothing is timed or guessed, so a step only ever appears
// once the server has actually started it.
export type ScanStep = 'identifying' | 'saving';
export const SCAN_STEP_MESSAGES: Record<ScanStep, string> = {
  identifying: 'Identifying packaging…',
  saving: 'Saving your scan…',
};

// Read a scan progress stream: `data: {"step": ...}` events while
// the analysis runs, then a final `data: {"done": true, "status",
// "body"}` event carrying the scan's answer. Returns the final
// status + body; each step is reported to the caller as it arrives.
// A stream that ends without a final event (server cut off) is a
// plain failure, not a silent hang. The body is untyped JSON, the
// same boundary as readApiJson.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readScanStream(response: Response, onStep: (step: ScanStep) => void): Promise<{ status: number; body: any }> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The scan response could not be read. Please try again.');
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const chunk = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data:')) continue;
        let event: { step?: ScanStep; done?: boolean; status?: number; body?: unknown };
        try {
          event = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }
        if (event.step) onStep(event.step);
        if (event.done) return { status: event.status ?? 500, body: event.body };
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
  throw new Error('The scan ended before it finished. Please try again.');
}
