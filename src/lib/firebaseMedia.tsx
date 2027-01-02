import { useEffect, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { auth, db } from '../firebase.ts';
import {
  resolveApiUrl,
  getAdminToken,
  getAgentToken,
  getCustomerToken,
} from '../api.ts';
import { sha256Hex } from './scryptVerifier.ts';

const MAX_BLOB_CACHE_ENTRIES = 30;
const blobUrlCache = new Map<string, string>();
const mediaHashCache = new Map<string, string>();

function setBlobUrlCacheEntry(key: string, value: string): void {
  const existing = blobUrlCache.get(key);
  if (existing && existing !== value && existing.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(existing);
    } catch {
      // ignore revoke errors
    }
  }
  if (blobUrlCache.has(key)) {
    blobUrlCache.delete(key);
  }
  blobUrlCache.set(key, value);
  while (blobUrlCache.size > MAX_BLOB_CACHE_ENTRIES) {
    const oldestKey = blobUrlCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestVal = blobUrlCache.get(oldestKey);
    blobUrlCache.delete(oldestKey);
    if (oldestVal && oldestVal.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(oldestVal);
      } catch {
        // ignore revoke errors
      }
    }
  }
}

export function revokeMediaBlobUrl(rawUrl?: string | null): void {
  const key = String(rawUrl || '').trim();
  if (!key) return;
  const val = blobUrlCache.get(key);
  blobUrlCache.delete(key);
  if (val && val.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(val);
    } catch {
      // ignore revoke errors
    }
  }
}

export function clearMediaBlobCache(): void {
  for (const val of blobUrlCache.values()) {
    if (val && val.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(val);
      } catch {
        // ignore revoke errors
      }
    }
  }
  blobUrlCache.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', clearMediaBlobCache);
}

function resolveUploadIdentity(ticketIdOverride?: string): { uid: string; ticketId: string } {
  const currentUid = auth.currentUser?.uid || null;
  if (!currentUid) {
    throw Object.assign(new Error('মিডিয়া আপলোডের জন্য অনুগ্রহ করে লগইন করুন।'), { status: 401 });
  }
  const cleanOverride = String(ticketIdOverride || '').trim();
  if (
    cleanOverride &&
    (/^tkt_mem_[a-zA-Z0-9_-]+$/.test(cleanOverride) ||
      /^tkt_guest_[a-zA-Z0-9_-]{20,64}$/.test(cleanOverride))
  ) {
    return { uid: currentUid, ticketId: cleanOverride };
  }
  return { uid: currentUid, ticketId: `tkt_mem_${currentUid}` };
}

export async function getMediaHashFromUrl(rawUrl?: string | null): Promise<string> {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();
  const cached = mediaHashCache.get(trimmed);
  if (cached) return cached;
  if (!trimmed.startsWith('fbmedia://')) return '';
  const mediaId = trimmed.replace('fbmedia://', '').trim();
  try {
    const snap = await getDoc(doc(db, 'support_media', mediaId));
    if (!snap.exists()) return '';
    const d = snap.data();
    const hash = String(d.imageHash || (d.dataUrl ? await sha256Hex(d.dataUrl) : '') || '');
    if (hash) mediaHashCache.set(trimmed, hash);
    return hash;
  } catch {
    return '';
  }
}

export async function uploadMediaDataUrlToFirestore(
  dataUrl: string,
  fileName = 'image.jpg',
  mimeType = 'image/jpeg',
  ticketIdOverride?: string
): Promise<{ mediaUrl: string; mediaType: 'image' | 'video'; mediaName: string; imageHash?: string }> {
  const isVideo = mimeType.startsWith('video/');
  const mediaType: 'image' | 'video' = isVideo ? 'video' : 'image';
  const mediaId = `med_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const cleanName = String(fileName || mediaType).slice(0, 80);
  const { uid, ticketId } = resolveUploadIdentity(ticketIdOverride);

  if (!isVideo) {
    const imageHash = await sha256Hex(dataUrl);
    const mediaRef = doc(db, 'support_media', mediaId);
    await setDoc(mediaRef, {
      mediaId,
      uid,
      ticketId,
      mediaType: 'image',
      mimeType,
      fileName: cleanName,
      dataUrl,
      imageHash,
      createdAt: serverTimestamp(),
    });
    const protocolUrl = `fbmedia://${mediaId}`;
    blobUrlCache.set(protocolUrl, dataUrl);
    mediaHashCache.set(protocolUrl, imageHash);
    return {
      mediaUrl: protocolUrl,
      mediaType: 'image',
      mediaName: cleanName,
      imageHash,
    };
  }

  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const file = new File([blob], cleanName, { type: mimeType });
  return uploadMediaToFirestore(file, undefined, ticketId);
}

export async function compressImageToDataUrl(
  file: File,
  maxDimension = 1024,
  quality = 0.72
): Promise<{ dataUrl: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('ছবি পড়া সম্ভব হয়নি।'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('ছবি প্রসেস করা সম্ভব হয়নি।'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('ক্যানভাস তৈরি করা যায়নি।'));

        const encodeAt = (w: number, h: number, q: number): string => {
          canvas.width = Math.max(1, Math.round(w));
          canvas.height = Math.max(1, Math.round(h));
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL('image/jpeg', q);
        };

        const mimeType = 'image/jpeg';
        let dataUrl = encodeAt(width, height, quality);
        const maxLen = 380 * 1024;
        const attempts: Array<[number, number]> = [
          [1024, 0.72],
          [900, 0.65],
          [760, 0.58],
          [640, 0.50],
        ];
        for (const [cap, q] of attempts) {
          if (dataUrl.length <= maxLen) break;
          let nw = img.width;
          let nh = img.height;
          if (nw > cap || nh > cap) {
            if (nw > nh) {
              nh = Math.round((nh * cap) / nw);
              nw = cap;
            } else {
              nw = Math.round((nw * cap) / nh);
              nh = cap;
            }
          }
          dataUrl = encodeAt(nw, nh, q);
        }
        resolve({ dataUrl, mimeType });
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

export async function uploadMediaToFirestore(
  file: File,
  onProgress?: (percent: number) => void,
  ticketIdOverride?: string
): Promise<{ mediaUrl: string; mediaType: 'image' | 'video'; mediaName: string; imageHash?: string }> {
  const isVideo = file.type.startsWith('video/');
  const mediaType: 'image' | 'video' = isVideo ? 'video' : 'image';
  const mediaId = `med_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const cleanName = file.name.slice(0, 80);
  const { uid, ticketId } = resolveUploadIdentity(ticketIdOverride);

  if (!isVideo) {
    onProgress?.(25);
    const { dataUrl, mimeType } = await compressImageToDataUrl(file);
    const imageHash = await sha256Hex(dataUrl);
    onProgress?.(60);

    const mediaRef = doc(db, 'support_media', mediaId);
    await setDoc(mediaRef, {
      mediaId,
      uid,
      ticketId,
      mediaType: 'image',
      mimeType,
      fileName: cleanName,
      dataUrl,
      imageHash,
      createdAt: serverTimestamp(),
    });
    onProgress?.(100);

    const protocolUrl = `fbmedia://${mediaId}`;
    blobUrlCache.set(protocolUrl, dataUrl);
    mediaHashCache.set(protocolUrl, imageHash);
    return {
      mediaUrl: protocolUrl,
      mediaType: 'image',
      mediaName: cleanName,
      imageHash,
    };
  }

  // Video upload: chunked into ~300KB parts
  onProgress?.(10);
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const CHUNK_SIZE = 300 * 1024;
  const chunkCount = Math.ceil(bytes.length / CHUNK_SIZE);

  if (bytes.length > 20 * 1024 * 1024) {
    throw new Error('ভিডিও ফাইলের আকার ২০ মেগাবাইট (20MB)-এর চেয়ে কম হতে হবে।');
  }

  const mediaRef = doc(db, 'support_media', mediaId);
  await setDoc(mediaRef, {
    mediaId,
    uid,
    ticketId,
    mediaType: 'video',
    mimeType: file.type || 'video/mp4',
    fileName: cleanName,
    chunkCount,
    totalBytes: bytes.length,
    createdAt: serverTimestamp(),
  });

  for (let i = 0; i < chunkCount; i++) {
    const chunkBytes = bytes.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    let binary = '';
    const len = chunkBytes.byteLength;
    for (let b = 0; b < len; b++) {
      binary += String.fromCharCode(chunkBytes[b]);
    }
    const chunkBase64 = btoa(binary);

    const chunkRef = doc(db, 'support_media', mediaId, 'chunks', String(i));
    await setDoc(chunkRef, {
      uid,
      chunkIdx: i,
      chunkData: chunkBase64,
    });

    const progress = Math.round(15 + ((i + 1) / chunkCount) * 80);
    onProgress?.(progress);
  }

  onProgress?.(100);
  const protocolUrl = `fbmedia://${mediaId}`;
  return {
    mediaUrl: protocolUrl,
    mediaType: 'video',
    mediaName: cleanName,
  };
}

function isProtectedServerMediaUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/api/support/media/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.pathname.startsWith('/api/support/media/');
  } catch {
    return false;
  }
}

async function getBestAuthBearerToken(): Promise<string | null> {
  const tok = getAdminToken() || getAgentToken() || getCustomerToken();
  if (tok && !tok.startsWith('fb_direct_')) return tok;
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) return idToken;
    } catch {
      // ignore and fall back to cookies
    }
  }
  return null;
}

export async function resolveMediaUrl(rawUrl?: string | null): Promise<string> {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();

  if (isProtectedServerMediaUrl(trimmed)) {
    const cached = blobUrlCache.get(trimmed);
    if (cached) return cached;
    try {
      const token = await getBestAuthBearerToken();
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(resolveApiUrl(trimmed), {
        method: 'GET',
        credentials: 'include',
        headers,
      });
      if (!resp.ok) return '';
      const blob = await resp.blob();
      const objectUrl = URL.createObjectURL(blob);
      setBlobUrlCacheEntry(trimmed, objectUrl);
      return objectUrl;
    } catch {
      return '';
    }
  }

  if (!trimmed.startsWith('fbmedia://')) {
    return resolveApiUrl(trimmed);
  }

  const cached = blobUrlCache.get(trimmed);
  if (cached) return cached;

  const mediaId = trimmed.replace('fbmedia://', '').trim();
  try {
    const snap = await getDoc(doc(db, 'support_media', mediaId));
    if (!snap.exists()) return '';

    const data = snap.data();
    if (data.mediaType === 'image' && data.dataUrl) {
      setBlobUrlCacheEntry(trimmed, data.dataUrl);
      return data.dataUrl;
    }

    if (data.mediaType === 'video') {
      const q = query(
        collection(db, 'support_media', mediaId, 'chunks'),
        orderBy('chunkIdx', 'asc')
      );
      const chunkSnaps = await getDocs(q);
      const byteArrays: Uint8Array[] = [];

      chunkSnaps.forEach((cdoc) => {
        const cdata = cdoc.data();
        if (cdata.chunkData) {
          const binary = atob(cdata.chunkData);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
          }
          byteArrays.push(bytes);
        }
      });

      const blob = new Blob(byteArrays as BlobPart[], { type: data.mimeType || 'video/mp4' });
      const objectUrl = URL.createObjectURL(blob);
      setBlobUrlCacheEntry(trimmed, objectUrl);
      return objectUrl;
    }
  } catch (err) {
    console.warn('Failed to resolve fbmedia URL:', err);
  }
  return '';
}

export function useResolvedMediaUrl(rawUrl?: string | null): string {
  const [url, setUrl] = useState(() => {
    if (!rawUrl) return '';
    const trimmed = rawUrl.trim();
    if (trimmed.startsWith('fbmedia://') || isProtectedServerMediaUrl(trimmed)) {
      return blobUrlCache.get(trimmed) || '';
    }
    return resolveApiUrl(trimmed);
  });

  useEffect(() => {
    let active = true;
    if (!rawUrl) {
      setUrl('');
      return;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed.startsWith('fbmedia://') && !isProtectedServerMediaUrl(trimmed)) {
      setUrl(resolveApiUrl(trimmed));
      return;
    }
    const cached = blobUrlCache.get(trimmed);
    if (cached) {
      setUrl(cached);
      return;
    }
    resolveMediaUrl(trimmed).then((res) => {
      if (active) setUrl(res);
    });
    return () => {
      active = false;
    };
  }, [rawUrl]);

  return url;
}

export function ChatMediaItem({
  mediaUrl,
  mediaType,
  mediaName,
  onImageClick,
  className = '',
}: {
  mediaUrl?: string | null;
  mediaType?: 'image' | 'video';
  mediaName?: string;
  onImageClick?: (url: string) => void;
  className?: string;
}) {
  const resolved = useResolvedMediaUrl(mediaUrl);
  if (!resolved) return null;

  if (mediaType === 'image') {
    return (
      <button
        type="button"
        onClick={() => onImageClick?.(resolved)}
        className={`block rounded-xl overflow-hidden border border-black/10 max-w-full text-left ${className}`}
      >
        <img
          src={resolved}
          alt={mediaName || 'সংযুক্ত ছবি'}
          className="max-h-56 w-auto object-cover rounded-xl"
        />
      </button>
    );
  }

  if (mediaType === 'video') {
    return (
      <video
        src={resolved}
        controls
        playsInline
        preload="metadata"
        className={`max-h-60 w-full rounded-xl bg-black ${className}`}
      />
    );
  }

  return null;
}

export function PendingMediaThumb({
  mediaUrl,
  mediaName,
  className = 'w-10 h-10 rounded-lg object-cover border border-emerald-200 shrink-0',
}: {
  mediaUrl: string;
  mediaName: string;
  className?: string;
}) {
  const resolved = useResolvedMediaUrl(mediaUrl);
  return <img src={resolved || mediaUrl} alt={mediaName} className={className} />;
}

