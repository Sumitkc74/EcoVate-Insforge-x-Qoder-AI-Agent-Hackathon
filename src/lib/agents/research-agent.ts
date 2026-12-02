/**
 * Research Agent
 * 
 * Queries carbon footprint databases to get environmental impact data.
 * Uses mock data initially, can integrate Open Food Facts API later.
 */

export interface ResearchResult {
  // Null when the item could not be scored at all (no materials
  // detected, or none the table knows, or the material was never
  // determined and the list holds only the 'mixed plastic'
  // default — except a carton, whose score comes from the
  // packaging type): null means "no evidence", and the results
  // page says the score is unknown — a 0 here used to render as
  // a fabricated "0%" next to the uncertainty note, and a
  // material the table had never heard of used to score a flat 50.
  carbon_footprint_kg: number | null;
  recyclability_score: number | null;
  // carbon_intensity is absent for a material the table does not
  // know: the results page hides the per-material intensity line
  // instead of showing a guessed factor as that material's own.
  material_breakdown: { material: string; percentage: number; carbon_intensity?: number }[];
  water_usage_liters: number;
  energy_consumption_mj: number;
  // Assumed weight (kg) the footprint math used — the Impact tab
  // shows it so the figure's basis is visible, not just its value.
  estimated_weight_kg: number;
}

// Mock carbon database for common materials
const CARBON_DATABASE: Record<string, { 
  carbon_per_kg: number; 
  recyclability: number;
  water_per_kg: number;
  energy_per_kg: number;
}> = {
  'PET plastic': { carbon_per_kg: 2.8, recyclability: 85, water_per_kg: 50, energy_per_kg: 80 },
  'HDPE plastic': { carbon_per_kg: 1.8, recyclability: 90, water_per_kg: 40, energy_per_kg: 60 },
  'glass': { carbon_per_kg: 0.85, recyclability: 95, water_per_kg: 25, energy_per_kg: 15 },
  'aluminum': { carbon_per_kg: 11.0, recyclability: 95, water_per_kg: 115, energy_per_kg: 170 },
  'steel': { carbon_per_kg: 1.9, recyclability: 90, water_per_kg: 45, energy_per_kg: 55 },
  'paper': { carbon_per_kg: 0.9, recyclability: 95, water_per_kg: 30, energy_per_kg: 35 },
  'cardboard': { carbon_per_kg: 0.5, recyclability: 95, water_per_kg: 20, energy_per_kg: 20 },
  'mixed plastic': { carbon_per_kg: 2.5, recyclability: 40, water_per_kg: 60, energy_per_kg: 75 },
  'bioplastic': { carbon_per_kg: 1.5, recyclability: 30, water_per_kg: 80, energy_per_kg: 50 },
  'tetra pak': { carbon_per_kg: 1.2, recyclability: 60, water_per_kg: 35, energy_per_kg: 40 },
};

// Estimate packaging weight based on type
function estimateWeight(packagingType: string): number {
  const weights: Record<string, number> = {
    'bottle': 0.05,
    'box': 0.1,
    'bag': 0.02,
    'jar': 0.08,
    'can': 0.03,
    'wrapper': 0.01,
    'container': 0.06,
    'carton': 0.08,
  };
  
  return weights[packagingType.toLowerCase()] || 0.05;
}

export async function runResearchAgent(
  detectedMaterials: string[],
  packagingType: string,
  // True when the material was never determined and the list
  // holds only the generic 'mixed plastic' default: the figures
  // the table produces for that default are not this item's
  // figures, so they are dropped (below) and the results page
  // says the score is unknown.
  options?: { materialUnknown?: boolean },
): Promise<{ result: ResearchResult | null; error: Error | null }> {
  try {
    const estimatedWeight = estimateWeight(packagingType);
    
    // Calculate material breakdown. The shares must sum to 100:
    // Math.round(100 / n) each gave 33/33/33 = 99 for three
    // materials. Floor shares, and give the remainder to the first.
    const shareBase = Math.floor(100 / detectedMaterials.length);
    const shareRemainder = 100 - shareBase * detectedMaterials.length;
    const materialBreakdown = detectedMaterials.map((material, index) => {
      const normalizedMaterial = material.toLowerCase();
      let matchedData: (typeof CARBON_DATABASE)[string] | null = null;

      // Find matching material in database
      for (const [key, data] of Object.entries(CARBON_DATABASE)) {
        if (normalizedMaterial.includes(key.toLowerCase())) {
          matchedData = data;
          break;
        }
      }

      // An unmatched material has no known factor. The totals
      // still use the mixed-plastic row as a central stand-in —
      // the figure is labelled an estimate, and dropping the
      // layer would understate it — but the per-material
      // intensity is left off: showing 2.5 for a material we
      // know nothing about would present a guess as that
      // material's factor.
      const estimateData = matchedData ?? CARBON_DATABASE['mixed plastic'];

      // Estimate percentage (equal distribution for simplicity)
      const percentage = shareBase + (index === 0 ? shareRemainder : 0);
      const weight = estimatedWeight * (percentage / 100);

      return {
        material,
        percentage,
        matched: matchedData !== null,
        recyclability: matchedData?.recyclability ?? null,
        carbon_intensity: matchedData?.carbon_per_kg,
        carbon_footprint: weight * estimateData.carbon_per_kg,
        water_usage: weight * estimateData.water_per_kg,
        energy_consumption: weight * estimateData.energy_per_kg,
      };
    });

    // Calculate totals
    const carbonFootprint = materialBreakdown.reduce((sum, m) => sum + m.carbon_footprint, 0);
    const waterUsage = materialBreakdown.reduce((sum, m) => sum + m.water_usage, 0);
    const energyConsumption = materialBreakdown.reduce((sum, m) => sum + m.energy_consumption, 0);
    
    // The score averages only the materials the table knows,
    // renormalised over their share. An unknown material
    // contributes no evidence: if nothing matched, there is no
    // score at all (null — the results page says "Recyclability
    // unknown"), not the old flat 50 for any material the table
    // had never heard of.
    const matchedItems = materialBreakdown.filter((m) => m.matched);
    const matchedShare = matchedItems.reduce((sum, m) => sum + m.percentage, 0);
    let recyclabilityScore: number | null = null;
    if (matchedItems.length > 0 && matchedShare > 0) {
      recyclabilityScore = Math.round(
        matchedItems.reduce((sum, m) => sum + ((m.recyclability ?? 0) * m.percentage) / matchedShare, 0),
      );
    }

    // A lined carton is judged as the assembled item, not its
    // layers: paper, plastic and aluminium are each recyclable
    // on their own, but the carton as a whole usually is not
    // taken curbside. Its score is the tetra pak row's 60, not
    // the average of the layers.
    const packagingLower = packagingType.toLowerCase();
    if (packagingLower === 'carton' || packagingLower === 'tetra pak') {
      recyclabilityScore = CARBON_DATABASE['tetra pak'].recyclability;
    }

    // When the material was never determined, the figures the
    // table produced for the 'mixed plastic' default are not
    // this item's figures: there is no score and no footprint
    // to show, and the breakdown — which would list the default
    // as if it were the item — is dropped too. The one exception
    // is a carton: its 60 comes from the packaging type, which
    // is known, not from the unknown layers, so a carton keeps
    // its score and its footprint estimate (the breakdown still
    // goes, since the layers are unknown).
    const materialUnknown = options?.materialUnknown === true;
    const cartonScore = packagingLower === 'carton' || packagingLower === 'tetra pak';
    const scored = !materialUnknown || cartonScore;

    const result: ResearchResult = {
      // No materials detected means no evidence to score the item
      // from: both figures are null, not 0 — the results page
      // shows "Recyclability unknown" instead of a fabricated 0%.
      // The weight stays (it comes from the packaging type, which
      // is still known) and the breakdown stays empty.
      carbon_footprint_kg: detectedMaterials.length > 0 && scored ? Math.round(carbonFootprint * 1000) / 1000 : null,
      recyclability_score:
        detectedMaterials.length > 0 && scored && recyclabilityScore !== null
          ? Math.min(100, Math.max(0, recyclabilityScore))
          : null,
      material_breakdown: materialUnknown
        ? []
        : materialBreakdown.map(m => ({
            material: m.material,
            percentage: m.percentage,
            carbon_intensity: m.carbon_intensity,
          })),
      water_usage_liters: Math.round(waterUsage * 10) / 10,
      energy_consumption_mj: Math.round(energyConsumption * 10) / 10,
      estimated_weight_kg: estimatedWeight,
    };

    return { result, error: null };
  } catch (error) {
    console.error('Research Agent error:', error);
    return { result: null, error: error as Error };
  }
}
