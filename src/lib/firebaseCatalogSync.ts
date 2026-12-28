import { collection, doc, getDoc, getDocs, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase.ts';
import type { Product } from '../types.ts';
import { resolveProductGroupName } from './productGroups.ts';
import { normalizeTelegramUrl } from './agentHandoffShared.ts';

export function normalizeProductActiveFlag(raw: unknown): 0 | 1 {
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, any>;
    if (obj.disabled === true || obj.disabled === 1) return 0;
    if (typeof obj.disabled === 'string' && ['true', '1', 'yes', 'on'].includes(obj.disabled.trim().toLowerCase())) {
      return 0;
    }
    if (obj.is_active !== undefined && obj.is_active !== null && String(obj.is_active).trim() !== '') {
      return normalizeProductActiveFlag(obj.is_active);
    }
    if (obj.status !== undefined && obj.status !== null && String(obj.status).trim() !== '') {
      return normalizeProductActiveFlag(obj.status);
    }
    if (obj.enabled !== undefined && obj.enabled !== null && String(obj.enabled).trim() !== '') {
      return normalizeProductActiveFlag(obj.enabled);
    }
    return 1;
  }
  if (raw === false || raw === 0) return 0;
  if (raw === true || raw === 1) return 1;
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (['false', '0', 'inactive', 'disabled', 'off', 'no', 'paused'].includes(clean)) {
      return 0;
    }
    if (['true', '1', 'active', 'enabled', 'on', 'yes'].includes(clean)) {
      return 1;
    }
  }
  return 1;
}

export function sortProductsByPrice(list: Product[]): Product[] {
  return [...list]
    .sort(
      (a, b) =>
        Number(a.price) - Number(b.price) ||
        Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999) ||
        Number(a.id ?? 0) - Number(b.id ?? 0) ||
        String(a.slug || '').localeCompare(String(b.slug || ''))
    )
    .map((p, idx) => ({
      ...p,
      sort_order: idx + 1,
    }));
}

function extractIsoTimestamp(raw: any): string | undefined {
  if (!raw) return undefined;
  try {
    if (typeof raw?.toDate === 'function') {
      return raw.toDate().toISOString();
    }
    if (typeof raw === 'string' && !Number.isNaN(Date.parse(raw))) {
      return new Date(raw).toISOString();
    }
    if (typeof raw?.seconds === 'number') {
      return new Date(raw.seconds * 1000).toISOString();
    }
  } catch {
    // ignore malformed timestamp
  }
  return undefined;
}

export function getIsoTimeMs(iso?: string | null): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function parseOptionalTierBonus(val: unknown): number | null {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(Math.min(1000000, n) * 100) / 100;
}

function docToProduct(data: Record<string, any>, idx: number, docId?: string): Product | null {
  const slug = String(data.slug || docId || '').trim();
  if (!slug) return null;
  const updatedAt = extractIsoTimestamp(data.updatedAt) || extractIsoTimestamp(data.updated_at);
  return {
    id: Number(data.id || idx + 1),
    slug,
    name_bn: String(data.name_bn || ''),
    name_en: String(data.name_en || ''),
    origin_country: String(data.origin_country || ''),
    category: resolveProductGroupName(data.category),
    description_bn: String(data.description_bn || ''),
    weight_label: String(data.weight_label || '১ প্যাক'),
    price: Number(data.price || 0),
    daily_return: Number(data.daily_return || 0),
    total_return: Number(data.total_return || 0),
    cycle_days: Number(data.cycle_days || 1),
    max_per_user: Number(data.max_per_user || 5),
    invite_bonus: Number(data.invite_bonus || 0),
    upload_bonus: Number(data.upload_bonus || 0),
    tier_b_bonus: parseOptionalTierBonus(data.tier_b_bonus ?? data.b_bonus),
    tier_c_bonus: parseOptionalTierBonus(data.tier_c_bonus ?? data.c_bonus),
    tier_d_bonus: parseOptionalTierBonus(data.tier_d_bonus ?? data.d_bonus),
    logo_badge: data.logo_badge ? String(data.logo_badge) : null,
    stock_qty: Number(data.stock_qty || 0),
    availability_status:
      data.availability_status === 'out_of_stock' || data.availability_status === 'limited'
        ? data.availability_status
        : 'available',
    image_key: String(data.image_key || slug),
    custom_image_url: data.custom_image_url ? String(data.custom_image_url) : null,
    is_active: normalizeProductActiveFlag(data),
    sort_order: Number(data.sort_order ?? idx + 1),
    ...(updatedAt ? { updated_at: updatedAt } : {}),
  };
}

function docToAppSettings(data: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) {
    if (k === 'updatedAt' || k === 'updatedByUid') continue;
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      out[k] = JSON.stringify(v);
    } else if (typeof v === 'boolean') {
      out[k] = v ? 'true' : 'false';
    } else {
      out[k] = String(v);
    }
  }
  if ('telegram_group_link' in out) {
    out.telegram_group_link = normalizeTelegramUrl(out.telegram_group_link);
  }
  if (!('telegram_enabled' in out)) {
    out.telegram_enabled = 'false';
  }
  return out;
}

function docToPaymentSettings(data: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {};
  out.bkash_enabled = data.bkash_enabled !== false ? 'true' : 'false';
  out.nagad_enabled = data.nagad_enabled !== false ? 'true' : 'false';
  out.bkash_selection_mode = data.bkash_selection_mode === 'primary' ? 'primary' : 'rotate';
  out.nagad_selection_mode = data.nagad_selection_mode === 'primary' ? 'primary' : 'rotate';
  if (Array.isArray(data.bkash_entries)) {
    out.bkash_merchants_config = JSON.stringify(data.bkash_entries);
    const primaryBk =
      data.bkash_entries.find((e: any) => e?.enabled !== false && e?.isPrimary) ||
      data.bkash_entries.find((e: any) => e?.enabled !== false) ||
      data.bkash_entries[0];
    if (primaryBk?.number) out.bkash_merchant = String(primaryBk.number);
  }
  if (Array.isArray(data.nagad_entries)) {
    out.nagad_merchants_config = JSON.stringify(data.nagad_entries);
    const primaryNg =
      data.nagad_entries.find((e: any) => e?.enabled !== false && e?.isPrimary) ||
      data.nagad_entries.find((e: any) => e?.enabled !== false) ||
      data.nagad_entries[0];
    if (primaryNg?.number) out.nagad_merchant = String(primaryNg.number);
  }
  if (data.config_version) {
    out.config_version = String(data.config_version);
  }
  return out;
}

export async function fetchProductsFromFirestore(): Promise<Product[]> {
  try {
    const snap = await getDocs(collection(db, 'products'));
    const parsed = snap.docs
      .map((d, idx) => docToProduct(d.data() as Record<string, any>, idx, d.id))
      .filter((p): p is Product => Boolean(p));
    return sortProductsByPrice(parsed);
  } catch {
    return [];
  }
}

export async function fetchProductsWithMetaFromFirestore(): Promise<{
  products: Product[];
  maxUpdatedAtMs: number;
}> {
  const products = await fetchProductsFromFirestore();
  let maxUpdatedAtMs = 0;
  for (const p of products) {
    const ms = getIsoTimeMs(p.updated_at);
    if (ms > maxUpdatedAtMs) maxUpdatedAtMs = ms;
  }
  return { products, maxUpdatedAtMs };
}

export function subscribeProductsFromFirestore(onUpdate: (products: Product[]) => void): () => void {
  try {
    return onSnapshot(
      collection(db, 'products'),
      (snap) => {
        if (snap.empty) return;
        const parsed = snap.docs
          .map((d, idx) => docToProduct(d.data() as Record<string, any>, idx, d.id))
          .filter((p): p is Product => Boolean(p));
        if (parsed.length > 0) {
          onUpdate(sortProductsByPrice(parsed));
        }
      },
      () => {
        // Non-blocking fallback
      }
    );
  } catch {
    return () => {};
  }
}

export async function fetchAppSettingsFromFirestore(): Promise<Record<string, string> | null> {
  try {
    const snap = await getDoc(doc(db, 'public_config', 'app_settings'));
    if (!snap.exists()) return null;
    return docToAppSettings(snap.data() as Record<string, any>);
  } catch {
    return null;
  }
}

export async function fetchAppSettingsWithMetaFromFirestore(): Promise<{
  settings: Record<string, string>;
  updatedAtMs: number;
} | null> {
  try {
    const snap = await getDoc(doc(db, 'public_config', 'app_settings'));
    if (!snap.exists()) return null;
    const raw = snap.data() as Record<string, any>;
    const iso = extractIsoTimestamp(raw.updatedAt);
    return {
      settings: docToAppSettings(raw),
      updatedAtMs: getIsoTimeMs(iso),
    };
  } catch {
    return null;
  }
}

export function subscribeAppSettingsFromFirestore(
  onUpdate: (settings: Record<string, string>) => void
): () => void {
  try {
    return onSnapshot(
      doc(db, 'public_config', 'app_settings'),
      (snap) => {
        if (!snap.exists()) return;
        onUpdate(docToAppSettings(snap.data() as Record<string, any>));
      },
      () => {
        // Non-blocking fallback
      }
    );
  } catch {
    return () => {};
  }
}

export function subscribePaymentChannelsFromFirestore(
  onUpdate: (channelSettings: Record<string, string>) => void
): () => void {
  try {
    return onSnapshot(
      doc(db, 'public_config', 'payment_channels'),
      (snap) => {
        if (!snap.exists()) return;
        onUpdate(docToPaymentSettings(snap.data() as Record<string, any>));
      },
      () => {
        // Non-blocking fallback
      }
    );
  } catch {
    return () => {};
  }
}
