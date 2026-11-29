/**
 * Pick a product name from on-device OCR label text.
 *
 * Scans the label lines in order and returns the first one that looks
 * like real words, capped at 40 characters. The first line is often
 * the volume ("16.9 FL OZ"), which fails the check, while a real
 * brand or product line sits below it — so only testing the first
 * line left water bottles (and similar labels) with no product name.
 *
 * Only lines from the actual OCR text are ever returned; nothing is
 * invented. Returns '' when no line looks like real words.
 *
 * hasReadableLabelText answers the same question for the whole label:
 * true when at least one line looks like real words. The scan page
 * uses it to decide whether the OCR text is worth sending at all —
 * unreadable labels come back as garbled symbols, and sending those
 * puts garbage in the stored label text and in the results URL.
 */
export function looksLikeWords(line: string): boolean {
  const letters = line.replace(/[^a-z]/gi, '').length;
  return (
    line.length >= 3 &&
    /[a-z]{4,}/i.test(line) &&
    letters / line.length >= 0.6
  );
}

export function hasReadableLabelText(labelText: string): boolean {
  return labelText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .some((line) => looksLikeWords(line));
}

export function pickProductNameFromLabel(labelText: string): string {
  const lines = labelText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const productLine = lines.find((line) => looksLikeWords(line));
  return productLine ? productLine.slice(0, 40) : '';
}
