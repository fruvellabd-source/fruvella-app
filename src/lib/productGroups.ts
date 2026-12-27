export const DEFAULT_PRODUCT_GROUP_NAME = 'পণ্যের নাম';

const LEGACY_DEFAULT_CATEGORIES = new Set([
  '',
  'পণ্যের নাম',
  'বিদেশি ফল',
  'এক্সোটিক ট্রপিক্যাল',
  'জাপানি প্রিমিয়াম',
  'জাপানি প্রিমিয়াম',
  'ইউরোপ ও দ্বীপ ফল',
  'জাপানি রয়্যাল ফল',
  'জাপানি রয়্যাল ফল',
]);

export function resolveProductGroupName(rawCategory?: string | null): string {
  const clean = String(rawCategory || '').trim();
  if (!clean || LEGACY_DEFAULT_CATEGORIES.has(clean)) {
    return DEFAULT_PRODUCT_GROUP_NAME;
  }
  return clean;
}

export function getOrderedProductGroupNames(
  products: Array<{ category?: string | null }>,
  extraNames: string[] = []
): string[] {
  const seen = new Set<string>([DEFAULT_PRODUCT_GROUP_NAME]);
  const ordered: string[] = [DEFAULT_PRODUCT_GROUP_NAME];
  for (const p of products) {
    const g = resolveProductGroupName(p.category);
    if (!seen.has(g)) {
      seen.add(g);
      ordered.push(g);
    }
  }
  for (const raw of extraNames) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const g = resolveProductGroupName(clean);
    if (!seen.has(g)) {
      seen.add(g);
      ordered.push(g);
    }
  }
  return ordered;
}
