export const DEFAULT_PRODUCT_GROUP_NAME = 'সব প্রিমিয়াম ফল';

export const DEFAULT_PRODUCT_GROUP_ORDER = [
  'সব প্রিমিয়াম ফল',
] as const;

export const LEGACY_DEFAULT_CATEGORIES = new Set([
  '',
  'পণ্যের নাম',
  'সব ফল',
  'অন্যান্য ফল',
  'বিদেশি ফল',
  'সব প্রিমিয়াম ফল',
  'ড্রাগন ও কিউই',
  'স্ট্রবেরি',
  'আঙুর',
  'আম',
  'কমলা',
  'আনারস',
  'আপেল',
  'তরমুজ',
  'মেলন',
  'এক্সোটিক ট্রপিক্যাল',
  'জাপানি প্রিমিয়াম',
  'জাপানি প্রিমিয়াম',
  'ইউরোপ ও দ্বীপ ফল',
  'জাপানি রয়্যাল ফল',
  'জাপানি রয়্যাল ফল',
]);

export type ProductGroupInput =
  | string
  | {
      category?: string | null;
      slug?: string | null;
      name_bn?: string | null;
      name_en?: string | null;
      logo_badge?: string | null;
    }
  | null
  | undefined;

export function inferRealFruitGroupName(
  _slug?: string | null,
  _nameBn?: string | null,
  _nameEn?: string | null,
  _logoBadge?: string | null
): string {
  return DEFAULT_PRODUCT_GROUP_NAME;
}

export function isLegacyProductCategory(rawCategory?: string | null): boolean {
  const clean = String(rawCategory || '').trim();
  return !clean || LEGACY_DEFAULT_CATEGORIES.has(clean);
}

export function resolveProductGroupName(input?: ProductGroupInput): string {
  if (typeof input === 'string' || input == null) {
    const clean = String(input || '').trim();
    if (!clean || LEGACY_DEFAULT_CATEGORIES.has(clean)) {
      return DEFAULT_PRODUCT_GROUP_NAME;
    }
    return clean;
  }
  const cleanCat = String(input.category || '').trim();
  if (cleanCat && !LEGACY_DEFAULT_CATEGORIES.has(cleanCat)) {
    return cleanCat;
  }
  return DEFAULT_PRODUCT_GROUP_NAME;
}

export function parseProductGroupNamesSetting(rawSetting?: string | null): string[] {
  if (!rawSetting) return [];
  try {
    const parsed = JSON.parse(String(rawSetting));
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      const clean = String(item || '').trim();
      if (!clean || LEGACY_DEFAULT_CATEGORIES.has(clean) || clean.length > 80) continue;
      if (!seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function getOrderedProductGroupNames(
  products: Array<{
    category?: string | null;
    slug?: string | null;
    name_bn?: string | null;
    name_en?: string | null;
    logo_badge?: string | null;
  }>,
  extraNames: string[] = []
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  // DEFAULT_PRODUCT_GROUP_NAME is always the primary group
  seen.add(DEFAULT_PRODUCT_GROUP_NAME);
  ordered.push(DEFAULT_PRODUCT_GROUP_NAME);

  for (const p of products) {
    const g = resolveProductGroupName(p);
    if (g && !seen.has(g)) {
      seen.add(g);
      ordered.push(g);
    }
  }
  for (const raw of extraNames) {
    const clean = String(raw || '').trim();
    if (!clean || LEGACY_DEFAULT_CATEGORIES.has(clean)) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      ordered.push(clean);
    }
  }
  return ordered;
}
