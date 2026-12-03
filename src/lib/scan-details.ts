/**
 * Separates user-confirmed scan details from automatic hints.
 *
 * The scan page auto-fills product/packaging/materials from OCR,
 * shape detection, and a material guess. Those values are hints,
 * not user-confirmed facts: sending them as manual details made
 * the coordinator skip vision and made the detail recheck reject
 * the scan for disagreeing with its own automatic reading (a
 * carton auto-read as "Bottle" was blocked as a user mismatch).
 * Only fields the user actually edited travel as manual details;
 * everything else travels as hints the vision read can override.
 */
export interface ScanDetailFields {
  productName: string;
  packagingType: string;
  materials: string[];
  labelText: string;
}

export interface ScanDetailsPayload {
  manual: {
    product_name?: string;
    packaging_type?: string;
    materials: string[];
  };
  hints: {
    product_name?: string;
    packaging_type?: string;
    materials: string[];
    label_text?: string;
  };
}

export function buildScanDetailsPayload(
  fields: ScanDetailFields,
  edited: ReadonlySet<string>,
): ScanDetailsPayload {
  const product = fields.productName.trim();
  const packaging = fields.packagingType.trim();
  const materials = fields.materials.map((m) => m.trim()).filter(Boolean);
  const label = fields.labelText.trim();
  return {
    manual: {
      ...(edited.has('product') && product ? { product_name: product } : {}),
      ...(edited.has('packaging') && packaging
        ? { packaging_type: packaging }
        : {}),
      materials: edited.has('materials') ? materials : [],
    },
    hints: {
      ...(!edited.has('product') && product ? { product_name: product } : {}),
      ...(!edited.has('packaging') && packaging
        ? { packaging_type: packaging }
        : {}),
      materials: edited.has('materials') ? [] : materials,
      ...(label ? { label_text: label } : {}),
    },
  };
}
