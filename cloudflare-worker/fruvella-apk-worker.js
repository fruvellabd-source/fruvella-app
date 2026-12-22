/**
 * FRUVELLA Android APK Direct Download & R2 Storage Worker
 *
 * Exact public URL (DO NOT shorten or change):
 *   https://fruvella.xyz/download/client/fruvella-client.apk
 *
 * Routes served by this Worker:
 *   GET/HEAD /download/client/fruvella-client.apk  -> Streams real signed APK from R2 with 206 Byte-Range Pause/Resume
 *   GET      /api/apk/status                       -> JSON metadata (available, version, size, sha256, updatedAt, storage)
 *   GET      /api/apk/r2/status                    -> Same JSON metadata
 *   PUT/POST /api/apk/r2/upload?version=1.0.0      -> Uploads real signed APK (PK\x03\x04 check) to R2
 *   DELETE   /api/apk/r2                           -> Deletes APK & metadata from R2
 *
 * Auth for upload/delete (fail-closed):
 *   1) Authorization: Bearer <APK_UPLOAD_SECRET>   (used by GitHub Actions & server.ts)
 *   2) OR valid Firebase Admin ID Token (RS256 verified via Google JWKs) matching
 *      env.ADMIN_UID / env.ADMIN_EMAIL / Firestore admin_registry/lock_v2
 *
 * Required R2 binding in wrangler.toml / Cloudflare Dashboard:
 *   FRUVELLA_APK_BUCKET -> R2 bucket (e.g. fruvella-apk)
 *
 * Optional env vars / secrets:
 *   APK_UPLOAD_SECRET   (Secret — required for GitHub Actions & Express server upload)
 *   FIREBASE_PROJECT_ID (default: gen-lang-client-0446430662)
 *   FIRESTORE_DB_ID     (default: ai-studio-fruvella-c80407a2-0568-4978-8049-51f7e86340bb)
 *   ADMIN_UID           (optional exact Firebase Auth UID of primary admin)
 *   ADMIN_EMAIL         (optional exact Firebase Auth email of primary admin)
 */

const APK_OBJECT_KEY = 'client/fruvella-client.apk';
const META_OBJECT_KEY = 'client/metadata.json';
const DIRECT_APK_URL = 'https://fruvella.xyz/download/client/fruvella-client.apk';
const DOWNLOAD_PAGE_URL = 'https://fruvella.xyz/download/client';
const DEFAULT_PROJECT_ID = 'gen-lang-client-0446430662';
const DEFAULT_DB_ID = 'ai-studio-fruvella-c80407a2-0568-4978-8049-51f7e86340bb';
const MAX_APK_BYTES = 100 * 1024 * 1024; // Cloudflare Workers Free body limit (TWA APKs are typically 2-25 MB)
const MIN_APK_BYTES = 1024;

const ALLOWED_ORIGINS = new Set([
  'https://fruvella.xyz',
  'https://www.fruvella.xyz',
  'https://gen-lang-client-0446430662.web.app',
  'https://gen-lang-client-0446430662.firebaseapp.com',
]);

let cachedJwks = null;
let cachedJwksExpiry = 0;

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowOrigin =
    ALLOWED_ORIGINS.has(origin) || (origin.startsWith('https://') && origin.endsWith('.run.app'))
      ? origin
      : 'https://fruvella.xyz';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range, X-Apk-Version, X-Apk-Version-Code',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag',
    'Vary': 'Origin',
  };
}

function jsonResponse(data, status, request) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...corsHeaders(request),
    },
  });
}

function base64UrlToUint8Array(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function decodeBase64UrlJson(input) {
  const bytes = base64UrlToUint8Array(input);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

async function toSha256Hex(arrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function getGoogleSecureTokenJwks() {
  const now = Date.now();
  if (cachedJwks && now < cachedJwksExpiry) return cachedJwks;
  const res = await fetch(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com',
    { cf: { cacheTtl: 3600 } }
  );
  if (!res.ok) throw new Error('Unable to load Google JWK keys');
  const data = await res.json();
  if (!Array.isArray(data.keys)) throw new Error('Invalid JWK payload');
  cachedJwks = data.keys;
  cachedJwksExpiry = now + 3600 * 1000;
  return cachedJwks;
}

async function fetchPrimaryAdminUidFromFirestore(projectId, dbId) {
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/admin_registry/lock_v2`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const doc = await res.json();
    const fields = doc && doc.fields ? doc.fields : {};
    const uid =
      (fields.admin_uid && fields.admin_uid.stringValue) ||
      (fields.adminUid && fields.adminUid.stringValue) ||
      (fields.uid && fields.uid.stringValue) ||
      '';
    const email =
      (fields.admin_email && fields.admin_email.stringValue) ||
      (fields.adminEmail && fields.adminEmail.stringValue) ||
      (fields.email && fields.email.stringValue) ||
      '';
    return { uid: uid.trim(), email: email.trim().toLowerCase() };
  } catch {
    return null;
  }
}

async function verifyAdminAuth(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return { ok: false, reason: 'Missing Bearer token' };
  const token = authHeader.slice(7).trim();
  if (!token) return { ok: false, reason: 'Empty Bearer token' };

  // 1) Shared upload secret (GitHub Actions / server.ts)
  if (env.APK_UPLOAD_SECRET && constantTimeEqual(token, String(env.APK_UPLOAD_SECRET))) {
    return { ok: true, mode: 'upload-secret' };
  }

  // 2) Firebase Auth ID Token (RS256) for static Admin Panel direct upload
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'Invalid token format' };

  try {
    const header = decodeBase64UrlJson(parts[0]);
    const payload = decodeBase64UrlJson(parts[1]);
    const projectId = env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID;
    const dbId = env.FIRESTORE_DB_ID || DEFAULT_DB_ID;
    const nowSec = Math.floor(Date.now() / 1000);

    if (header.alg !== 'RS256' || !header.kid) return { ok: false, reason: 'Invalid JWT algorithm' };
    if (payload.aud !== projectId) return { ok: false, reason: 'Invalid JWT audience' };
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
      return { ok: false, reason: 'Invalid JWT issuer' };
    }
    if (!payload.sub || typeof payload.sub !== 'string') return { ok: false, reason: 'Missing JWT sub' };
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return { ok: false, reason: 'Token expired' };
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) return { ok: false, reason: 'Invalid iat' };

    const keys = await getGoogleSecureTokenJwks();
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return { ok: false, reason: 'Unknown signing key' };

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const dataBytes = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const sigBytes = base64UrlToUint8Array(parts[2]);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, sigBytes, dataBytes);
    if (!valid) return { ok: false, reason: 'Invalid JWT signature' };

    const tokenUid = payload.sub;
    const tokenEmail = String(payload.email || '').trim().toLowerCase();

    // Match explicit env bindings first
    if (env.ADMIN_UID && constantTimeEqual(tokenUid, String(env.ADMIN_UID).trim())) {
      return { ok: true, mode: 'firebase-admin-uid', uid: tokenUid };
    }
    if (env.ADMIN_EMAIL && tokenEmail && constantTimeEqual(tokenEmail, String(env.ADMIN_EMAIL).trim().toLowerCase())) {
      return { ok: true, mode: 'firebase-admin-email', uid: tokenUid };
    }

    // Verify directly against Firestore /admins/{uid} using the caller's own verified ID token
    // (firestore.rules allows owners to get their own /admins/{uid} doc; lock_v2 only stores {locked, lockedAt})
    try {
      const adminDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/admins/${encodeURIComponent(tokenUid)}`;
      const adminDocRes = await fetch(adminDocUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (adminDocRes.ok) {
        return { ok: true, mode: 'firestore-admins-uid', uid: tokenUid };
      }
    } catch {
      // fall through to lock_v2 check
    }

    // Legacy fallback: check lock_v2 in case uid/email fields are present
    const lock = await fetchPrimaryAdminUidFromFirestore(projectId, dbId);
    if (lock) {
      if (lock.uid && constantTimeEqual(tokenUid, lock.uid)) {
        return { ok: true, mode: 'firestore-lock-uid', uid: tokenUid };
      }
      if (lock.email && tokenEmail && constantTimeEqual(tokenEmail, lock.email)) {
        return { ok: true, mode: 'firestore-lock-email', uid: tokenUid };
      }
    }

    return { ok: false, reason: 'Not authorized as primary FRUVELLA admin' };
  } catch {
    return { ok: false, reason: 'Token verification error' };
  }
}

async function readMetadata(bucket) {
  try {
    const obj = await bucket.get(META_OBJECT_KEY);
    if (!obj) return {};
    return await obj.json();
  } catch {
    return {};
  }
}

async function buildStatusPayload(bucket) {
  const head = await bucket.head(APK_OBJECT_KEY);
  if (!head || head.size < MIN_APK_BYTES) {
    return {
      available: false,
      storage: 'cloudflare-r2',
      url: DIRECT_APK_URL,
      downloadPageUrl: DOWNLOAD_PAGE_URL,
      fileName: 'fruvella-client.apk',
      versionLabel: null,
      versionCode: null,
      sizeBytes: 0,
      sha256: null,
      updatedAt: null,
    };
  }
  const meta = await readMetadata(bucket);
  const rawCode = Number(meta.versionCode || (head.customMetadata && head.customMetadata.versionCode) || 0);
  return {
    available: true,
    storage: 'cloudflare-r2',
    url: DIRECT_APK_URL,
    downloadPageUrl: DOWNLOAD_PAGE_URL,
    fileName: 'fruvella-client.apk',
    versionLabel: meta.versionLabel || (head.customMetadata && head.customMetadata.versionLabel) || '1.0.0',
    versionCode: Number.isFinite(rawCode) && rawCode > 0 ? Math.floor(rawCode) : null,
    sizeBytes: head.size,
    sha256: meta.sha256 || (head.customMetadata && head.customMetadata.sha256) || null,
    updatedAt: meta.updatedAt || (head.uploaded ? head.uploaded.toISOString() : new Date().toISOString()),
  };
}

function parseRangeHeader(rangeHeader, totalSize) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader || '').trim());
  if (!m) return null;
  if (m[1] === '' && m[2] === '') return null;

  let start;
  let end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? totalSize - 1 : Math.min(Number(m[2]), totalSize - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
    return null;
  }
  return { start, end, length: end - start + 1 };
}

function notFoundHtml() {
  return new Response(
    '<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FRUVELLA APK — fruvella.xyz</title><style>body{font-family:system-ui,sans-serif;background:#f7faf7;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}.box{max-width:400px;background:#fff;border:1px solid #e2e8f0;border-radius:24px;padding:28px;text-align:center}.btn{display:inline-block;margin-top:16px;padding:12px 22px;border-radius:12px;background:#C8102E;color:#fff;text-decoration:none;font-weight:700}</style></head><body><div class="box"><img src="https://fruvella.xyz/icon.svg" alt="FRUVELLA" width="68" height="68" style="border-radius:16px"/><h2 style="color:#C8102E;margin:12px 0 6px">FRUVELLA APK</h2><p style="font-size:14px;color:#475569;line-height:1.6">সাইন করা <b>fruvella-client.apk</b> ফাইলটি এখনো Cloudflare R2 স্টোরেজে আপলোড করা হয়নি। GitHub Actions বা অ্যাডমিন প্যানেল থেকে আপলোড করলেই এই লিংকে সরাসরি ডাউনলোড ও Install শুরু হবে।</p><a class="btn" href="https://fruvella.xyz/download/client">ডাউনলোড পেজে যান</a></div></body></html>',
    {
      status: 404,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    }
  );
}

function apkResponseHeaders(totalSize, etag, contentLength) {
  const headers = new Headers();
  headers.set('Content-Type', 'application/vnd.android.package-archive');
  headers.set('Content-Disposition', 'attachment; filename="fruvella-client.apk"');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'no-cache, must-revalidate');
  headers.set('Content-Length', String(contentLength));
  if (etag) headers.set('ETag', etag);
  headers.set('X-Fruvella-Storage', 'cloudflare-r2');
  headers.set('X-Fruvella-Total-Size', String(totalSize));
  return headers;
}

async function handleApkDownload(request, bucket) {
  const head = await bucket.head(APK_OBJECT_KEY);
  if (!head || head.size < MIN_APK_BYTES) {
    return notFoundHtml();
  }

  const totalSize = head.size;
  const etag = head.httpEtag || '';

  if (request.method === 'HEAD') {
    const headers = apkResponseHeaders(totalSize, etag, totalSize);
    return new Response(null, { status: 200, headers });
  }

  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) {
    const parsed = parseRangeHeader(rangeHeader, totalSize);
    if (!parsed) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${totalSize}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
      });
    }
    const obj = await bucket.get(APK_OBJECT_KEY, {
      range: { offset: parsed.start, length: parsed.length },
    });
    if (!obj || !obj.body) return notFoundHtml();
    const headers = apkResponseHeaders(totalSize, etag, parsed.length);
    headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${totalSize}`);
    return new Response(obj.body, { status: 206, headers });
  }

  const obj = await bucket.get(APK_OBJECT_KEY);
  if (!obj || !obj.body) return notFoundHtml();
  const headers = apkResponseHeaders(totalSize, etag, obj.size);
  return new Response(obj.body, { status: 200, headers });
}

async function handleApkUpload(request, url, env) {
  const auth = await verifyAdminAuth(request, env);
  if (!auth.ok) {
    return jsonResponse({ error: `আপলোড অনুমতি পাওয়া যায়নি (${auth.reason})।` }, 401, request);
  }

  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_APK_BYTES) {
    return jsonResponse({ error: 'APK ফাইল ১০০ MB-এর বেশি হতে পারবে না।' }, 413, request);
  }

  const rawBuf = await request.arrayBuffer();
  if (rawBuf.byteLength < MIN_APK_BYTES) {
    return jsonResponse({ error: 'সঠিক ও পূর্ণাঙ্গ সাইন করা .apk ফাইল নির্বাচন করুন।' }, 400, request);
  }
  if (rawBuf.byteLength > MAX_APK_BYTES) {
    return jsonResponse({ error: 'APK ফাইল ১০০ MB-এর বেশি হতে পারবে না।' }, 413, request);
  }

  // Strictly validate ZIP/APK magic header (PK\x03\x04) — reject fake/empty/HTML files
  const magic = new Uint8Array(rawBuf, 0, 4);
  const isZipMagic = magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04;
  if (!isZipMagic) {
    return jsonResponse({ error: 'অবৈধ APK ফাইল। শুধু আসল সাইন করা Android .apk ফাইল আপলোড করুন।' }, 400, request);
  }

  const sha256 = await toSha256Hex(rawBuf);
  const rawVer = String(url.searchParams.get('version') || request.headers.get('X-Apk-Version') || '1.0.0').trim();
  const versionLabel = rawVer.slice(0, 32) || '1.0.0';
  const rawCodeNum = Number(url.searchParams.get('versionCode') || request.headers.get('X-Apk-Version-Code') || 0);
  const versionCode = Number.isFinite(rawCodeNum) && rawCodeNum > 0 ? Math.floor(rawCodeNum) : null;
  const updatedAt = new Date().toISOString();

  await env.FRUVELLA_APK_BUCKET.put(APK_OBJECT_KEY, rawBuf, {
    httpMetadata: {
      contentType: 'application/vnd.android.package-archive',
      contentDisposition: 'attachment; filename="fruvella-client.apk"',
      cacheControl: 'no-cache, must-revalidate',
    },
    customMetadata: {
      versionLabel,
      ...(versionCode ? { versionCode: String(versionCode) } : {}),
      sha256,
      updatedAt,
      uploadedBy: auth.mode,
    },
  });

  const metadata = {
    versionLabel,
    ...(versionCode ? { versionCode } : {}),
    sha256,
    sizeBytes: rawBuf.byteLength,
    updatedAt,
    storage: 'cloudflare-r2',
  };
  await env.FRUVELLA_APK_BUCKET.put(META_OBJECT_KEY, JSON.stringify(metadata, null, 2), {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store',
    },
  });

  const status = await buildStatusPayload(env.FRUVELLA_APK_BUCKET);
  return jsonResponse({ ok: true, status }, 200, request);
}

async function handleApkDelete(request, env) {
  const auth = await verifyAdminAuth(request, env);
  if (!auth.ok) {
    return jsonResponse({ error: `মুছে ফেলার অনুমতি পাওয়া যায়নি (${auth.reason})।` }, 401, request);
  }
  await env.FRUVELLA_APK_BUCKET.delete(APK_OBJECT_KEY);
  await env.FRUVELLA_APK_BUCKET.delete(META_OBJECT_KEY);
  const status = await buildStatusPayload(env.FRUVELLA_APK_BUCKET);
  return jsonResponse({ ok: true, status }, 200, request);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    if (!env.FRUVELLA_APK_BUCKET) {
      return jsonResponse(
        { error: 'FRUVELLA_APK_BUCKET R2 binding কনফিগার করা হয়নি।' },
        500,
        request
      );
    }

    if (path === '/download/client/fruvella-client.apk') {
      if (request.method === 'GET' || request.method === 'HEAD') {
        return handleApkDownload(request, env.FRUVELLA_APK_BUCKET);
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (path === '/api/apk/status' || path === '/api/apk/r2/status') {
      if (request.method === 'GET') {
        const status = await buildStatusPayload(env.FRUVELLA_APK_BUCKET);
        return jsonResponse(status, 200, request);
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (path === '/api/apk/r2/upload') {
      if (request.method === 'PUT' || request.method === 'POST') {
        return handleApkUpload(request, url, env);
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (path === '/api/apk/r2') {
      if (request.method === 'DELETE') {
        return handleApkDelete(request, env);
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    // Any other route falls through to origin (Firebase Hosting Spark)
    return fetch(request);
  },
};
