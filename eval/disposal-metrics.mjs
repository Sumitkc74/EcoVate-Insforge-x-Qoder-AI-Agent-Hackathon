// False-recyclable metrics with BOTH denominators, always.
//
// A false recyclable is the safety-critical disposal error:
// predicted recyclable=true where gold_recyclable=false (the
// item contaminates a recycling load). One count, two rates,
// and they answer different questions:
//
//  - all-items rate: falseRecyclable / every scored item.
//    "How often does a user see this dangerous answer?"
//    Diluted by however many gold-recyclable items the set
//    happens to contain, so it flatters sets with few
//    non-recyclable items.
//  - gold-non-recyclable rate: falseRecyclable / items whose
//    gold_recyclable is false. "Given a truly non-recyclable
//    item, how often do we wrongly say recycle?" This is the
//    false-positive rate on the class that can be harmed, and
//    its denominator is usually far smaller (e.g. the frozen
//    reserve proxy: 25 gold non-recyclable of 150), so its
//    Wilson upper bound is far wider. Quoting only the
//    all-items bound (0/150 -> upper ~0.025) hides that the
//    non-recyclable evidence is only 0/25 (upper ~0.133).
//
// Completed vs all-expected variants are both returned for
// partial runs: the all-expected rate uses the observed count
// over every expected item, so with rows missing it is a
// floor on the final rate, not an estimate of it.
import { wilson95Upper } from "./thresholds.mjs";

function rateBlock(count, denominator) {
  return {
    count,
    denominator,
    rate: denominator > 0 ? count / denominator : null,
    // Upper bound, not the rate: 0 observed never means 0 risk.
    wilson95Upper: denominator > 0 ? wilson95Upper(count, denominator) : null,
  };
}

/**
 * @param {object} c
 * @param {number} c.falseRecyclable observed false-recyclable count
 * @param {number} c.completed scored rows (prediction present)
 * @param {number} c.expected all labelled rows
 * @param {number} c.goldNonRecyclableCompleted scored rows with gold_recyclable=false
 * @param {number} c.goldNonRecyclableExpected all rows with gold_recyclable=false
 */
export function falseRecyclableMetrics(c) {
  const {
    falseRecyclable, completed, expected,
    goldNonRecyclableCompleted, goldNonRecyclableExpected,
  } = c;
  for (const [k, v] of Object.entries(c)) {
    if (!Number.isInteger(v) || v < 0) {
      throw new TypeError(`falseRecyclableMetrics: ${k} must be a non-negative integer`);
    }
  }
  if (falseRecyclable > goldNonRecyclableCompleted
      || goldNonRecyclableCompleted > completed
      || completed > expected
      || goldNonRecyclableExpected > expected) {
    throw new RangeError("falseRecyclableMetrics: inconsistent counts");
  }
  return {
    falseRecyclable,
    goldNonRecyclableCompleted,
    goldNonRecyclableExpected,
    // Denominator 1: every item.
    falseRecyclableAllCompleted: rateBlock(falseRecyclable, completed),
    falseRecyclableAllExpected: rateBlock(falseRecyclable, expected),
    // Denominator 2: only truly non-recyclable items.
    falseRecyclableGoldNonRecyclableCompleted:
      rateBlock(falseRecyclable, goldNonRecyclableCompleted),
    falseRecyclableGoldNonRecyclableExpected:
      rateBlock(falseRecyclable, goldNonRecyclableExpected),
  };
}
