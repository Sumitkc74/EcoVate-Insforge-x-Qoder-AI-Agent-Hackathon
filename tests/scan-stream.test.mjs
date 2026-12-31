// Scan stream reader extracted from the scan page:
// step events, final event, split chunks, truncated stream.
import assert from 'node:assert';
const { readScanStream, SCAN_STEP_MESSAGES } =
  await import('../src/lib/scan-stream.ts');

assert.equal(SCAN_STEP_MESSAGES.identifying, 'Identifying packaging…');

const streamOf = (chunks) => new Response(new ReadableStream({
  start(controller) {
    for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
    controller.close();
  },
}));

{
  const steps = [];
  const out = await readScanStream(streamOf([
    'data: {"step":"identifying"}\n\n',
    'data: {"step":"saving"}\n\ndata: {"done":true,"status":200,"body":{"ok":1}}\n\n',
  ]), (s) => steps.push(s));
  assert.deepEqual(steps, ['identifying', 'saving']);
  assert.deepEqual(out, { status: 200, body: { ok: 1 } });
}
{
  // Event split across chunks still parses.
  const out = await readScanStream(streamOf([
    'data: {"done":true,"sta', 'tus":503,"body":null}\n\n',
  ]), () => {});
  assert.equal(out.status, 503);
}
await assert.rejects(
  readScanStream(streamOf(['data: {"step":"identifying"}\n\n']), () => {}),
  /ended before it finished/,
);
console.log('scan-stream: ok');
