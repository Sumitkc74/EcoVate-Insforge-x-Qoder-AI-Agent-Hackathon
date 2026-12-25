/**
 * Feasibility gate for generated DIY ideas.
 *
 * The model is asked for practical projects, but it can still
 * propose a cozy pet bed from one juice carton or a magnetic
 * phone stand with no magnet anywhere in the project. This pure
 * check compares the title and steps with the packaging type,
 * detected materials, and the idea's effective materials/tools.
 * Clear physical mismatches are dropped before display, so the
 * user may see fewer than three ideas rather than filler.
 *
 * This is deliberately a targeted set of physical rules, not a
 * taste score: unsupported property claims (magnetic, electronic,
 * waterproof, heat-safe), scale/load mismatches for one small
 * package, flexible packaging asked to act rigid, glass asked to
 * fold, projects requiring several packages, and functional
 * titles with no mechanism in the steps. The generation prompt
 * carries the broader judgement; this is the deterministic
 * backstop for failures string matching can identify reliably.
 */

import {
  supplyGroups,
  type IdeaRequirementSource,
} from './diy-filters';

export interface FeasibilityIdea extends IdeaRequirementSource {
  title?: string | null;
  steps?: string[] | null;
  difficulty?: string | null;
}

const SMALL_PACKAGING = new Set([
  'carton',
  'bottle',
  'wrapper',
  'can',
  'jar',
  'bag',
]);

function lower(value: string | null | undefined): string {
  return (value || '').toLowerCase();
}

function has(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

export function ideaFeasibilityReasons(
  idea: FeasibilityIdea,
  packagingType: string | null | undefined,
  detectedMaterials: readonly string[] = [],
): string[] {
  const reasons: string[] = [];
  const packaging = lower(packagingType).trim();
  const detected = detectedMaterials.map((material) => lower(material)).join(' ');
  const title = lower(idea.title);
  const steps = (idea.steps || []).filter(
    (step): step is string => typeof step === 'string' && step.trim() !== '',
  );
  const stepText = steps.join(' ').toLowerCase();
  const groups = supplyGroups(idea);
  const listedText = [
    ...groups.constructionMaterials,
    ...groups.tools,
    ...groups.protectiveGear,
    ...groups.heldItems,
  ].join(' ').toLowerCase();
  const claimText = `${title} ${stepText}`;

  if (steps.length === 0) {
    reasons.push('No steps explain how to build it.');
    return reasons;
  }

  // One scan is one package. A project that needs several of the
  // same package is not a project for the item in hand.
  if (
    has(claimText, /\b(?:[2-9]|two|three|four|five|six|seven|eight|nine|ten|several|multiple)[-\s]+(?:more\s+)?(?:juice\s+|milk\s+|plastic\s+|glass\s+|cardboard\s+)?(?:cartons?|bottles?|boxes|jars?|cans?|wrappers?|bags?|containers?)\b/) ||
    has(listedText, /\b(?:[2-9]|two|three|four|five|six|seven|eight|nine|ten|several|multiple)\s+(?:more\s+)?(?:cartons?|bottles?|boxes|jars?|cans?|wrappers?|bags?|containers?)\b/) ||
    has(stepText, /\b(?:collect|gather|save|stack|join|combine)\b[^.]{0,40}\b(?:cartons|bottles|boxes|jars|cans|wrappers|bags|containers)\b/)
  ) {
    reasons.push('It requires several packages instead of the one scanned.');
  }

  // Property claims need a listed material that provides the
  // property and a step that explains the mechanism.
  if (has(claimText, /\b(?:magnetic|magnetism|magnetically)\b/)) {
    const magnetListed = has(listedText, /\bmagnet/);
    const mechanismExplained =
      has(stepText, /\bmagnet/) ||
      (magnetListed && has(stepText, /\b(?:attach|place|stick|embed|fix|glue|tape)\b/));
    if (!magnetListed || !mechanismExplained) {
      reasons.push('It claims magnetism without a listed magnet and a step explaining where it goes.');
    }
  }

  if (
    has(claimText, /\b(?:bluetooth|wi-fi|wifi|app-controlled|smart)\b/) &&
    !has(`${listedText} ${stepText}`, /\b(?:bluetooth module|wi-fi module|wifi module|sensor|circuit|microcontroller)\b/)
  ) {
    reasons.push('It claims connected or smart behaviour without the electronics to provide it.');
  }
  if (
    has(claimText, /\b(?:charger|charging)\b/) &&
    !has(`${listedText} ${stepText}`, /\b(?:battery|power bank|adapter|circuit|charging module)\b/)
  ) {
    reasons.push('It claims charging without a power source or charging circuit.');
  }
  if (
    has(claimText, /\b(?:electronic|electric|led|light-up|lights up|solar|usb|battery-powered)\b/) &&
    !has(`${listedText} ${stepText}`, /\b(?:led|light bulb|battery|batteries|solar panel|usb cable|circuit|motor|sensor)\b/)
  ) {
    reasons.push('It claims an electronic function without the component that provides it.');
  }
  if (
    has(claimText, /\bself-watering\b/) &&
    !has(`${listedText} ${stepText}`, /\b(?:wick|reservoir|water chamber|water bottle)\b/)
  ) {
    reasons.push('It claims self-watering without a reservoir or wick.');
  }
  if (
    has(claimText, /\b(?:automatic|self-cleaning)\b/) &&
    !has(`${listedText} ${stepText}`, /\b(?:motor|sensor|timer|circuit|pump)\b/)
  ) {
    reasons.push('It claims automatic behaviour without a mechanism.');
  }
  if (
    has(claimText, /\b(?:waterproof|watertight|leakproof)\b/) &&
    !has(detected, /\b(?:plastic|tetra pak|aluminum|glass|steel)\b/) &&
    !has(listedText, /\b(?:sealant|varnish|wax|plastic liner|waterproof)\b/)
  ) {
    reasons.push('It claims waterproofing the packaging material does not provide.');
  }
  if (
    has(claimText, /\b(?:oven-safe|microwave-safe|fireproof|heatproof|heat-resistant)\b/) &&
    !has(listedText, /\b(?:ceramic|silicone|stainless steel|cast iron|heat-resistant|oven-safe)\b/)
  ) {
    reasons.push('It claims heat safety without a heat-safe material.');
  }
  if (
    has(title, /\bmirror\b/) &&
    !has(`${listedText} ${stepText}`, /\b(?:foil|mirror|reflective)\b/) &&
    !(packaging === 'can' && has(detected, /\baluminum\b/))
  ) {
    reasons.push('It claims a mirror without a reflective material.');
  }
  if (
    has(claimText, /\b(?:transparent|see-through|window|lens)\b/) &&
    !has(listedText, /\b(?:clear plastic|glass|acrylic|transparent)\b/) &&
    !has(detected, /\bglass\b/) &&
    packaging !== 'bottle' &&
    packaging !== 'jar'
  ) {
    reasons.push('It needs transparency the packaging does not provide.');
  }
  if (
    has(claimText, /\b(?:purif\w*|filter\w*)\b[^.]{0,40}\b(?:drinking water|water for drinking)\b/) &&
    !has(listedText, /\b(?:certified filter|filter cartridge|activated carbon)\b/)
  ) {
    reasons.push('It claims drinking-water purification without a proper filter.');
  }

  // Scale and load: one small package cannot become furniture or
  // a pet bed unless listed materials supply the missing scale,
  // cushioning, or structure. A mini/doll version is exempt from
  // the furniture rule, but a pet bed still needs cushioning.
  const petBed = has(title, /\b(?:pet|dog|cat)\s+bed\b/);
  if (
    petBed &&
    !has(listedText, /\b(?:cushion|foam|fabric|blanket|pillow|bedding|fleece)\b/)
  ) {
    reasons.push('A pet bed needs cushioning the single package does not provide.');
  }
  const largeTitle = has(
    title,
    /\b(?:chair|stool|table|shelf|bookshelf|sofa|couch|hammock|tent|playhouse|dog house|cat tree|ottoman|room divider|curtain|wardrobe|dresser|mattress)\b|\bdesk\b(?!\s+organizer\b)/,
  );
  const smallQualifier = has(title, /\b(?:mini|small|tiny|doll|toy)\b/);
  if (
    largeTitle &&
    SMALL_PACKAGING.has(packaging) &&
    !smallQualifier &&
    !has(listedText, /\b(?:wood|wooden|board|plank|frame|metal rod|pvc pipe|foam board)\b/)
  ) {
    reasons.push('The project is far larger or more load-bearing than one small package.');
  }

  // Shape and material behaviour.
  if (
    (packaging === 'wrapper' || packaging === 'bag') &&
    has(title, /\b(?:stand|frame|shelf|rack|tray|bed|chair|table)\b/) &&
    !has(listedText, /\b(?:cardboard|wood|wooden|wire|foam board|plastic sheet|stiffener)\b/)
  ) {
    reasons.push('Flexible packaging cannot act as a rigid structure without a stiffener.');
  }
  const glassPackaging =
    has(detected, /\bglass\b/) || has(claimText, /\bglass\s+(?:jar|bottle)\b/);
  if (
    glassPackaging &&
    has(stepText, /\b(?:fold|crease|tear|flatten|bend)\b[^.]{0,40}\b(?:glass|jar|bottle)\b/)
  ) {
    reasons.push('Glass cannot be folded, torn, flattened, or bent like paper.');
  }
  if (
    has(stepText, /\b(?:melt|weld)\b[^.]{0,40}\b(?:carton|wrapper|plastic|packaging|bottle|bag)\b/)
  ) {
    reasons.push('Melting or welding this packaging is not a safe home step.');
  }
  // Vague repair/adjustment steps are not instructions: metal
  // dents cannot simply be smoothed by hand, and rotating a can
  // does not adjust its opening size.
  if (
    has(stepText, /\bsmooth out\b[^.]{0,40}\bdents?\b/) ||
    has(stepText, /\brotate\b[^.]{0,60}\badjust the opening\b/)
  ) {
    reasons.push('A step claims a vague repair or adjustment that does not work as described.');
  }
  if (
    has(stepText, /\b(?:run|slide|drag)\b[^.]{0,40}\bfinger\b[^.]{0,60}\b(?:sharp|edge|rim)\b/)
  ) {
    reasons.push('A step tells the user to test a possibly sharp edge with a finger.');
  }
  // Cutting a metal can leaves sharp edges. Gloves alone are not
  // an edge treatment: the steps must say how every cut edge is
  // smoothed, folded, or covered before the project is used, and
  // cutting metal is never an "easy" project. A real flame in a
  // cut can is not shown either — flameless LED only.
  const metalPackaging =
    packaging === 'can' ||
    has(detected, /\b(?:aluminum|aluminium|steel|tin|metal)\b/);
  const cutsMetal =
    metalPackaging &&
    has(
      stepText,
      /\b(?:cut|cutting|slit|slitting|snip|punch|drill|pierce)\b[^.]{0,60}\b(?:can|lid|top|side|sides|metal|aluminum|aluminium|steel|tin|rim|edge|edges)\b|\b(?:cut|slit)\b[^.]{0,30}\b(?:off|open|into)\b/,
    );
  if (cutsMetal) {
    const edgeHandled = has(
      stepText,
      /\b(?:smooth|file|sand|deburr|fold|crimp|cover|tape|wrap)\b[^.]{0,60}\b(?:sharp\s+)?(?:edges?|rim|cut)\b|\b(?:edges?|rim)\b[^.]{0,60}\b(?:smooth|filed|sanded|deburred|folded|crimped|covered|taped|wrapped)\b/,
    );
    if (!edgeHandled) {
      reasons.push('Cutting a metal can needs a step that smooths, folds, or covers every sharp cut edge.');
    }
    if (lower(idea.difficulty).trim() === 'easy') {
      reasons.push('Cutting a metal can is not an easy project.');
    }
  }
  if (
    has(claimText, /\b(?:tea\s?light|candle)\b/) &&
    !has(claimText, /\b(?:flameless|led|battery(?:-powered)?|electric)\b/)
  ) {
    reasons.push('A candle holder must use a flameless LED tea light, not a real flame.');
  }
  // Unknown packaging establishes neither material nor rigidity.
  // A design that needs the package to hold a crease, stand
  // upright, or support contents must first ask the user to
  // confirm it is stiff enough, with a stop/fallback if it is
  // flexible; otherwise the specific design is not shown.
  if (packaging === '' || packaging === 'unknown') {
    const assumesRigidity =
      has(
        claimText,
        /\b(?:organizer|holder|stand|tray|rack|container|storage)\b/,
      ) &&
      has(
        stepText,
        /\b(?:crease|fold|stand|stands|standing|upright|hold|holds|support|stiff|rigid)\b/,
      );
    const confirmsStiffness = has(
      stepText,
      /\b(?:confirm|check|make sure|only if|if)\b[^.]{0,80}\b(?:stiff|rigid|holds?\s+(?:a\s+)?(?:crease|its shape)|stands?\s+(?:upright|steadily|on its own))\b|\bstiff enough\b/,
    );
    if (assumesRigidity && !confirmsStiffness) {
      reasons.push('Unknown packaging cannot be assumed stiff enough for this design without a confirmation step.');
    }
  }
  // Carton shapes vary (gable-top, brick, juice box): a usable
  // center crease, side flaps, gable top, or spout cannot be
  // assumed from the packaging type alone. Shape-adaptive steps
  // make the crease, fold side edges, or give an if/instead
  // fallback; bare assumptions are dropped.
  if (
    packaging === 'carton' &&
    has(stepText, /\b(?:center crease|centre crease|side flaps?|existing flaps?|gable top|pouring spout)\b/) &&
    !has(
      stepText,
      /\bif\b|\binstead\b|\bside edges\b|\b(?:make|create|mark)\b[^.]{0,30}\bcrease\b/,
    )
  ) {
    reasons.push('The steps assume a specific carton shape (center crease or side flaps) without a shape-adaptive fallback.');
  }


  // Dec 6 quality check failures: heating/fusing plastic, unsafe
  // can-opening tools, carton misnamed as cardboard, stitching
  // unknown packaging, and cut-bottle scoops with no cap/edge step.
  if (has(stepText, /\b(?:iron|heat gun|oven|stove|hair dryer)\b[^.]{0,60}\b(?:plastic|wrapper|packaging|fuse|melt)\b|\b(?:fuse|fused|fusing)\b[^.]{0,40}\bplastic\b/)) {
    reasons.push('Heating or fusing plastic packaging is not a safe home step.');
  }
  if (packaging === 'can' && has(stepText, /\b(?:utility knife|box cutter|craft knife)\b[^.]{0,60}\b(?:lid|top|can|open|remove)\b|\bhole punch\b[^.]{0,60}\b(?:can|metal|aluminum|aluminium|steel)\b/)) {
    reasons.push('Use a can opener for the lid; do not cut it off with a knife or punch the can with a paper hole punch.');
  }
  if (packaging === 'carton' && !has(detected, /\bcardboard\b/) && has(claimText, /\bcardboard\b/)) {
    reasons.push('A lined carton is not cardboard.');
  }
  if ((packaging === '' || packaging === 'unknown') && has(stepText, /\b(?:sew|sewing|stitch|stitching|needle)\b/)) {
    reasons.push('Unknown packaging cannot be assumed stitchable.');
  }
  if (packaging === 'bottle' && has(stepText, /\bcut\b[^.]{0,60}\b(?:top|cone|bottle)\b/)) {
    const edgeHandled = has(stepText, /\b(?:smooth|sand|tape|cover|fold)\b[^.]{0,60}\b(?:edge|rim|cut)\b/);
    const scoopNeedsCap = has(title, /\b(?:scoop|funnel)\b/) && !has(`${listedText} ${stepText}`, /\bcap\b/);
    if (!edgeHandled || scoopNeedsCap) {
      reasons.push('A cut-bottle scoop needs the cap kept on and the cut edge smoothed or covered.');
    }
  }
  if (has(listedText, /\bscissors\b/) && !has(stepText, /\b(?:cut|scissors|trim)\b/)) {
    reasons.push('Scissors are listed but never used.');
  }

  // Functional titles need a mechanism in the steps.
  if (
    has(title, /\b(?:lamp|lantern)\b/) &&
    !has(title, /\blampshade\b/) &&
    !has(`${listedText} ${stepText}`, /\b(?:led|candle|bulb|light|battery)\b/)
  ) {
    reasons.push('A lamp needs a light source.');
  }
  if (
    has(title, /\b(?:phone|tablet|laptop|book)\b[^.]{0,30}\b(?:stand|holder|mount|dock)\b/) &&
    !has(stepText, /\b(?:fold|slot|wedge|easel|prop|lean|cradle|base|angle|brace|triangular|accordion|pleat|support|stand)\b/)
  ) {
    reasons.push('The steps never create a support for the device or book.');
  }
  if (
    has(title, /\bcard\s+(?:holder|wallet|organizer)\b/) &&
    !has(stepText, /\b(?:card|cards|pocket|slot|fold|compartment|divider)\b/)
  ) {
    reasons.push('The steps never create a pocket or slot for cards.');
  }
  if (
    has(title, /\b(?:speaker|amplifier)\b/) &&
    !has(`${listedText} ${stepText}`, /\b(?:slot|cone|horn|phone|speaker|driver|circuit)\b/)
  ) {
    reasons.push('The steps never create a sound path or include a speaker.');
  }
  if (
    has(title, /\b(?:organizer|holder|storage|tray|container)\b/) &&
    has(stepText, /\b(?:crumple|crinkle)\b/) &&
    !has(stepText, /\b(?:pocket|slot|compartment|divider|fold|opening|base|shape|form)\b/)
  ) {
    reasons.push('Crumpling the packaging does not create a usable organizer.');
  }
  if (
    !has(
      stepText,
      /\b(?:add|adding|make|making|build|building|create|creating|form|forming|turn|turning|transform|transforming|convert|converting|fold|folding|cut|cutting|tear|tearing|attach|attaching|place|placing|fill|filling|wrap|wrapping|roll|rolling|shape|shaping|open|opening|flatten|flattening|join|joining|secure|securing|insert|inserting|line|lining|cover|covering|stack|stacking|tie|tying|glue|gluing|tape|taping|paint|painting|decorate|decorating|use|using|put|putting|set|setting|stand|standing|lean|leaning|prop|propping|hang|hanging|mount|mounting|drill|drilling|punch|punching|bend|bending|crease|creasing|tuck|tucking|weave|weaving|braid|braiding|sew|sewing|stitch|stitching|pour|pouring|sprinkle|sprinkling|arrange|arranging|store|storing|hold|holding|handle|handling)\b/,
    )
  ) {
    reasons.push('The steps contain no construction or use action.');
  }

  return reasons;
}

export function isIdeaFeasible(
  idea: FeasibilityIdea,
  packagingType: string | null | undefined,
  detectedMaterials: readonly string[] = [],
): boolean {
  return ideaFeasibilityReasons(idea, packagingType, detectedMaterials).length === 0;
}

export function filterFeasibleIdeas<T extends FeasibilityIdea>(
  ideas: readonly T[],
  packagingType: string | null | undefined,
  detectedMaterials: readonly string[] = [],
): T[] {
  return ideas.filter((idea) => isIdeaFeasible(idea, packagingType, detectedMaterials));
}
