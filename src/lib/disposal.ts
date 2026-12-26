/**
 * Physical material vs disposal eligibility, kept separate:
 * contaminated cardboard is still cardboard physically, even
 * when it must not go in recycling. `material` answers what it
 * is; `recyclable`/`disposal` answer what to do with it.
 */
import type { MaterialCondition } from './vision/material-prompt';

export interface DisposalAssessment {
  physical_material: string | null;
  contamination: MaterialCondition | null;
  recyclable: boolean | null;
  disposal_recommendation: 'recycle' | 'trash' | 'check_local_rules' | 'unknown';
}

export function assessDisposal(
  material: string | null,
  condition: MaterialCondition | null,
): DisposalAssessment {
  const physical = material && material !== 'unknown' ? material : null;
  if (!physical) {
    return { physical_material: null, contamination: condition, recyclable: null, disposal_recommendation: 'unknown' };
  }
  if (physical === 'trash') {
    return { physical_material: physical, contamination: condition, recyclable: false, disposal_recommendation: 'trash' };
  }
  const fibrous = /cardboard|paper/i.test(physical);
  if (condition === 'contaminated' && fibrous) {
    return { physical_material: physical, contamination: condition, recyclable: false, disposal_recommendation: 'trash' };
  }
  if (condition === 'mixed_materials') {
    return { physical_material: physical, contamination: condition, recyclable: false, disposal_recommendation: 'check_local_rules' };
  }
  if (condition === 'contaminated' || condition === 'unknown' || condition === null) {
    return { physical_material: physical, contamination: condition, recyclable: null, disposal_recommendation: 'check_local_rules' };
  }
  return { physical_material: physical, contamination: condition, recyclable: true, disposal_recommendation: 'recycle' };
}
