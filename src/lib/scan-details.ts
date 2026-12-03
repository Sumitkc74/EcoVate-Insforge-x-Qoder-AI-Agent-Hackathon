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

// One-tap manual recovery after a vision failure: the user
// confirms the details already on the form (auto-filled or
// edited) instead of retyping them. A blank product name falls
// back to the generic packaging label — the user is confirming
// it, so it is their detail, not an invented brand. Packaging
// type is required; materials may stay empty (unknown).
export function manualFallbackDetails(
  fields: ScanDetailFields,
): ScanDetailFields | null {
  const packaging = fields.packagingType.trim();
  if (!packaging) return null;
  const product =
    fields.productName.trim() ||
    packaging.charAt(0).toUpperCase() + packaging.slice(1);
  return {
    productName: product,
    packagingType: packaging,
    materials: fields.materials.map((m) => m.trim()).filter(Boolean),
    labelText: fields.labelText,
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
