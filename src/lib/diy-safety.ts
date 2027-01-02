// Plain-text safety warnings for DIY ideas, shown wherever an
// idea's steps are shown (results selection and the project
// page). Text only — no icons or colour alone carry the warning,
// so it reads the same for screen readers. Detection is keyword
// based on the idea's own title/steps/materials: a warning is
// added only when the step text actually involves that hazard,
// plus one general line for every project.

const RULES: { pattern: RegExp; warning: string }[] = [
  {
    pattern: /\b(cut|cutting|scissors|knife|blade|craft knife|box cutter|saw|drill)\b/i,
    warning:
      'Cutting warning: cut away from your body on a stable surface, keep fingers clear of the blade, and cover or smooth every sharp cut edge before handling the finished item.',
  },
  {
    pattern: /\b(can|tin|metal|aluminium|aluminum|steel)\b/i,
    warning:
      'Metal warning: cut metal edges are sharp. Wear gloves while cutting, then file, fold, or tape over every edge — never test an edge with a fingertip.',
  },
  {
    pattern: /\b(glass|jar|bottle neck|mirror)\b/i,
    warning:
      'Glass warning: do not cut or drill glass unless the steps say how and you have eye protection. If glass breaks, sweep it up with a damp paper towel, never bare hands.',
  },
  {
    pattern: /\b(heat|hot glue|melt|iron|oven|stove|candle|flame|boiling)\b/i,
    warning:
      'Heat warning: melted plastic and hot glue can burn and give off fumes. Work with ventilation, keep heat away from skin and flammable items, and never heat packaging that held chemicals.',
  },
  {
    pattern: /\b(paint|spray|glue|adhesive|solvent|bleach|chemical|resin|varnish)\b/i,
    warning:
      'Chemical warning: use paint, glue, and sprays with ventilation and follow the product label. Keep them away from food surfaces, children, and pets until fully dry.',
  },
  {
    pattern: /\b(electric|battery|wire|led|motor|plug|charger)\b/i,
    warning:
      'Electrical warning: never reuse damaged batteries or wiring, and keep water away from anything electrical. If a battery is swollen or leaking, do not use it — take it to a battery drop-off.',
  },
  {
    pattern: /\b(food|drink|eat|water for|planter|soil|seed)\b/i,
    warning:
      'Food and plant warning: wash reused packaging well first, and do not use packaging that held chemicals, fuel, or medicine for food, drink, or growing anything you will eat.',
  },
  {
    pattern: /\b(aerosol|pressuri[sz]ed|propane|gas canister)\b/i,
    warning:
      'Pressure warning: never cut, drill, heat, or puncture a pressurised can. If it is not completely empty, take it to household hazardous waste instead of reusing it.',
  },
  {
    pattern: /\b(magnets?|small parts|beads|buttons)\b/i,
    warning:
      'Small-parts warning: magnets and small parts are a choking and swallowing hazard for children and pets. Keep the finished item out of their reach and secure every small piece firmly.',
  },
  {
    pattern: /\b(mould|mold|chemical container|bleach bottle|fuel|pesticide)\b/i,
    warning:
      'Contamination warning: do not reuse packaging that held chemicals, fuel, or pesticide, or anything mouldy that cannot be fully cleaned. Dispose of it through your local guidance instead.',
  },
];

export const DIY_GENERAL_SAFETY =
  'Stop and skip a step if it feels unsafe. Supervise children, wash packaging before reuse, and throw away anything that held chemicals instead of reusing it.';

/** Warnings for one idea, from its title, steps, and materials. */
export function diySafetyWarnings(parts: (string | string[] | null | undefined)[]): string[] {
  const text = parts
    .flatMap((part) => (Array.isArray(part) ? part : part ? [part] : []))
    .join(' ');
  const warnings = RULES.filter((rule) => rule.pattern.test(text)).map((rule) => rule.warning);
  return [...warnings, DIY_GENERAL_SAFETY];
}
