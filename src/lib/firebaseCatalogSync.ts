import { collection, doc, getDoc, getDocs, onSnapshot, orderBy, query } from 'firebase/firestore';
import { db } from '../firebase.ts';
import type { Product } from '../types.ts';

function docToProduct(data: Record<string, any>, idx: number): Product | null {
  const slug = String(data.slug || '').trim();
  if (!slug) return null;
  return {
    id: Number(data.id || idx + 1),
    slug,
    name_bn: String(data.name_bn || ''),
    name_en: String(data.name_en || ''),
    origin_country: String(data.origin_country || ''),
    category: String(data.category || 'বিদেশি ফল'),
    description_bn: String(data.description_bn || ''),
    weight_label: String(data.weight_label || '১ প্যাক'),
    price: Number(data.price || 0),
    daily_return: Number(data.daily_return || 0),
    total_return: Number(data.total_return || 0),
    cycle_days: Number(data.cycle_days || 1),
    max_per_user: Number(data.max_per_user || 5),
    invite_bonus: Number(data.invite_bonus || 0),
    upload_bonus: Number(data.upload_bonus || 0),
    logo_badge: data.logo_badge ? String(data.logo_badge) : null,
    stock_qty: Number(data.stock_qty || 0),
    availability_status:
      data.availability_status === 'out_of_stock' || data.availability_status === 'limited'
        ? data.availability_status
        : 'available',
    image_key: String(data.image_key || slug),
    custom_image_url: data.custom_image_url ? String(data.custom_image_url) : null,
    is_active: data.is_active === false || data.is_active === 0 ? 0 : 1,
    sort_order: Number(data.sort_order ?? idx),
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
  return out;
}

export async function fetchProductsFromFirestore(): Promise<Product[]> {
  try {
    const q = query(collection(db, 'products'), orderBy('sort_order', 'asc'));
    const snap = await getDocs(q);
    return snap.docs
      .map((d, idx) => docToProduct(d.data() as Record<string, any>, idx))
      .filter((p): p is Product => Boolean(p))
      .sort((a, b) => Number(a.price) - Number(b.price) || Number(a.sort_order) - Number(b.sort_order));
  } catch {
    return [];
  }
}

export function subscribeProductsFromFirestore(onUpdate: (products: Product[]) => void): () => void {
  try {
    const q = query(collection(db, 'products'), orderBy('sort_order', 'asc'));
    return onSnapshot(
      q,
      (snap) => {
        if (snap.empty) return;
        const parsed = snap.docs
          .map((d, idx) => docToProduct(d.data() as Record<string, any>, idx))
          .filter((p): p is Product => Boolean(p))
          .sort((a, b) => Number(a.price) - Number(b.price) || Number(a.sort_order) - Number(b.sort_order));
        if (parsed.length > 0) {
          onUpdate(parsed);
        }
      },
      () => {
        // Non-blocking fallback to backend SQLite stream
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
        // Non-blocking fallback to backend SQLite stream
      }
    );
  } catch {
    return () => {};
  }
}
