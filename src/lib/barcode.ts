// Barcode lookup helpers: validation and mapping an Open Food
// Facts product record into the scan form's fields. Pure
// functions, so the mapping is testable without a network call.
//
// Open Food Facts reads are free and need no API key (only a
// descriptive User-Agent, set by the /api/barcode route). The
// mapped values are hints for the user to check and edit —
// packaging data there is crowd-sourced and often incomplete,
// so a missing field stays blank rather than being guessed.

export interface BarcodeHints {
  code: string;
  productName: string;
  packagingType: string;
  materials: string[];
  packagingText: string;
}

// EAN-8 through GTIN-14: 8–14 digits. Spaces and hyphens typed
// between digit groups are stripped; anything else is rejected.
export function normalizeBarcode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const digits = input.replace(/[\s-]/g, '');
  return /^\d{8,14}$/.test(digits) ? digits : null;
}

// The scan form's packaging options; a hint outside this list
// would not render in the select, so mapping only returns these.
const PACKAGING_WORDS = [
  'bottle',
  'box',
  'bag',
  'jar',
  'can',
  'wrapper',
  'container',
  'carton',
] as const;

// Material hints in the scan's own vocabulary, matched against
// Open Food Facts packaging tags/text (e.g. "en:pet",
// "en:aluminium", "Plastic bottle"). Specific plastics win over
// the generic "mixed plastic", same rule as the label reader.
const MATERIAL_PATTERNS: Array<[RegExp, string]> = [
  [/\bpet\b|polyethylene terephthalate/, 'PET plastic'],
  [/\bhdpe\b|high-density polyethylene/, 'HDPE plastic'],
  [/\bglass\b/, 'glass'],
  [/\balumin(i)?um\b/, 'aluminum'],
  [/\bsteel\b/, 'steel'],
  [/\bcardboard\b/, 'cardboard'],
  [/\bpaper\b/, 'paper'],
  [/\bplastic\b/, 'mixed plastic'],
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// Tag lists arrive as ["en:plastic-bottle", ...]; flatten them
// to plain words for keyword matching.
function tagWords(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value
    .filter((tag): tag is string => typeof tag === 'string')
    .map((tag) => tag.replace(/^[a-z]{2}:/, '').replace(/-/g, ' '))
    .join(' ');
}

// The newer structured packagings list: [{ shape: {id}, material:
// {id} }, ...]. Flatten shape/material ids the same way.
function packagingsWords(value: unknown): string {
  if (!Array.isArray(value)) return '';
  const words: string[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    for (const key of ['shape', 'material']) {
      const id = asText(asRecord(record[key]).id);
      if (id) words.push(id.replace(/^[a-z]{2}:/, '').replace(/-/g, ' '));
    }
  }
  return words.join(' ');
}

// Map one Open Food Facts product payload (the `product` object
// of the API response) into scan-form hints. Returns null when
// the payload carries no product at all (unknown barcode).
export function mapOpenFoodFactsProduct(payload: unknown, code: string): BarcodeHints | null {
  const root = asRecord(payload);
  const product = asRecord(root.product);
  if (Object.keys(product).length === 0) return null;

  const name = asText(product.product_name) || asText(product.product_name_en);
  const brands = asText(product.brands).split(',')[0]?.trim() || '';
  const productName =
    name && brands && !name.toLowerCase().includes(brands.toLowerCase())
      ? `${brands} ${name}`
      : name || brands;

  const packagingText =
    asText(product.packaging_text_en) || asText(product.packaging);
  const haystack = [
    packagingText,
    tagWords(product.packaging_tags),
    packagingsWords(product.packagings),
  ]
    .join(' ')
    .toLowerCase();

  const packagingType =
    PACKAGING_WORDS.find((word) => new RegExp(`\\b${word}\\b`).test(haystack)) || '';

  const matched = MATERIAL_PATTERNS.filter(([pattern]) => pattern.test(haystack)).map(
    ([, material]) => material,
  );
  const specificPlastic = matched.some(
    (m) => m === 'PET plastic' || m === 'HDPE plastic',
  );
  const materials = specificPlastic
    ? matched.filter((m) => m !== 'mixed plastic')
    : matched;

  return { code, productName, packagingType, materials, packagingText };
}
