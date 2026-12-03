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

/**
 * Keep only the label lines that look like real words, in order.
 * The scan page shows this filtered text in the "Text found on the
 * image" box, so a label-less photo shows nothing instead of the
 * OCR noise (e.g. "Ss —3", "==") the recogniser returns for it.
 * Returns '' when no line reads, which hides the box entirely.
 * User edits to the box are not filtered — only the OCR output is.
 */
export function readableLabelLines(labelText: string): string {
  return labelText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => looksLikeWords(line))
    .join('\n');
}

export function pickProductNameFromLabel(labelText: string): string {
  const lines = labelText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  // A product name is stricter than readable label text: OCR
  // garble like "Pasteurized » 35% Fat - Keep Refiger@®d" passes
  // the letters ratio but is not a name. Reject lines carrying
  // OCR symbol noise or a percentage claim; vision reads the
  // real name on Analyze instead.
  const productLine = lines.find(
    (line) =>
      looksLikeWords(line) &&
      !/[@®»]/.test(line) &&
      !/\d\s*%/.test(line) &&
      // Short-word garble ("Pewee al") averages under 4 letters
      // per word; real names ("Whole Milk", "Tomato Soup") do not.
      (() => {
        const words: string[] = line.match(/[a-z]+/gi) || [];
        return (
          words.length > 0 &&
          words.reduce((sum: number, word: string) => sum + word.length, 0) / words.length >= 4
        );
      })(),
  );
  return productLine ? productLine.slice(0, 40) : '';
}
