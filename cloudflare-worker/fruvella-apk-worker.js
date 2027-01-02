/**
 * FRUVELLA Android APK Direct Download & GitHub Releases Proxy Worker (No R2 Required)
 *
 * Exact public URL (DO NOT shorten or change):
 *   https://fruvella.xyz/download/client/fruvella-client.apk
 *
 * Routes served by this Worker:
 *   GET/HEAD /download/client/fruvella-client.apk -> Streams latest GitHub Release APK with 206 Byte-Range Pause/Resume
 *   GET      /api/apk/status                      -> Live JSON metadata from GitHub Releases (versionLabel, versionCode, sizeBytes, sha256, updatedAt)
 *   GET      /api/apk/r2/status                   -> Admin-only status endpoint (requires Bearer token; returns 401 without token)
 *   PUT/POST /api/apk/r2/upload                   -> Protected route (returns 401 without valid token)
 *   DELETE   /api/apk/r2                          -> Protected route (returns 401 without valid token)
 *
 * Zero R2 bucket binding required! Zero hardcoded GitHub token!
 *
 * Optional env vars / secrets in Cloudflare Dashboard -> Worker -> Settings -> Variables and Secrets:
 *   GITHUB_REPO         (Variable, default: fruvellabd-source/fruvella-app)
 *   FIREBASE_PROJECT_ID (Variable, default: gen-lang-client-0446430662)
 *   FIRESTORE_DB_ID     (Variable, default: ai-studio-fruvella-c80407a2-0568-4978-8049-51f7e86340bb)
 *   APK_UPLOAD_SECRET   (Secret, optional — shared Bearer secret for protected admin routes)
 *   ADMIN_UID           (Secret/Variable, optional — explicit primary Firebase Admin UID)
 *   ADMIN_EMAIL         (Secret/Variable, optional — explicit primary Firebase Admin email)
 *   ALLOWED_ORIGINS     (Variable, optional — comma-separated extra CORS origins)
 */

const DEFAULT_GITHUB_REPO = 'fruvellabd-source/fruvella-app';
const DIRECT_APK_URL = 'https://fruvella.xyz/download/client/fruvella-client.apk';
const DOWNLOAD_PAGE_URL = 'https://fruvella.xyz/download/client';
const DEFAULT_PROJECT_ID = 'gen-lang-client-0446430662';
const DEFAULT_DB_ID = 'ai-studio-fruvella-c80407a2-0568-4978-8049-51f7e86340bb';
const MIN_APK_BYTES = 1024;
const STATUS_CACHE_TTL_SEC = 60;

const ALLOWED_ORIGINS = new Set([
  'https://fruvella.xyz',
  'https://www.fruvella.xyz',
  'https://gen-lang-client-0446430662.web.app',
  'https://gen-lang-client-0446430662.firebaseapp.com',
]);

let cachedJwks = null;
let cachedJwksExpiry = 0;

function getGithubRepo(env) {
  const raw = String((env && env.GITHUB_REPO) || DEFAULT_GITHUB_REPO).trim().replace(/^\/+|\/+$/g, '');
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw) ? raw : DEFAULT_GITHUB_REPO;
}

function isOriginAllowed(origin, env) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (env && env.ALLOWED_ORIGINS) {
    const extras = String(env.ALLOWED_ORIGINS)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (extras.includes(origin)) return true;
  }
  return false;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range, X-Apk-Version, X-Apk-Version-Code',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag',
    'Vary': 'Origin',
  };
  if (origin && isOriginAllowed(origin, env)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(data, status, request, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...corsHeaders(request, env),
    },
  });
}

function rejectDisallowedCors(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (origin && !isOriginAllowed(origin, env)) {
    return new Response(JSON.stringify({ error: 'CORS Origin অনুমোদিত নয়।' }), {
      status: 403,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Vary': 'Origin',
      },
    });
  }
  return null;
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

  // 1) Shared upload secret (server / CI)
  if (env && env.APK_UPLOAD_SECRET && constantTimeEqual(token, String(env.APK_UPLOAD_SECRET))) {
    return { ok: true, mode: 'upload-secret' };
  }

  // 2) Firebase Auth ID Token (RS256) for static Admin Panel
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'Invalid token format' };

  try {
    const header = decodeBase64UrlJson(parts[0]);
    const payload = decodeBase64UrlJson(parts[1]);
    const projectId = (env && env.FIREBASE_PROJECT_ID) || DEFAULT_PROJECT_ID;
    const dbId = (env && env.FIRESTORE_DB_ID) || DEFAULT_DB_ID;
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

    if (env && env.ADMIN_UID && constantTimeEqual(tokenUid, String(env.ADMIN_UID).trim())) {
      return { ok: true, mode: 'firebase-admin-uid', uid: tokenUid };
    }
    if (env && env.ADMIN_EMAIL && tokenEmail && constantTimeEqual(tokenEmail, String(env.ADMIN_EMAIL).trim().toLowerCase())) {
      return { ok: true, mode: 'firebase-admin-email', uid: tokenUid };
    }

    try {
      const adminDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/admins/${encodeURIComponent(tokenUid)}`;
      const adminDocRes = await fetch(adminDocUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (adminDocRes.ok) {
        return { ok: true, mode: 'firestore-admins-uid', uid: tokenUid };
      }
    } catch {
      // fall through
    }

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

function emptyStatusPayload() {
  return {
    available: false,
    storage: 'github-releases',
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

function parseReleasePayload(releaseJson, repo) {
  if (!releaseJson || releaseJson.draft === true || releaseJson.prerelease === true) {
    return { status: emptyStatusPayload(), assetUrl: null };
  }
  const assets = Array.isArray(releaseJson.assets) ? releaseJson.assets : [];
  const apkAsset =
    assets.find((a) => String((a && a.name) || '').toLowerCase() === 'fruvella-client.apk') ||
    assets.find((a) => String((a && a.name) || '').toLowerCase().endsWith('.apk'));

  if (!apkAsset || Number(apkAsset.size || 0) < MIN_APK_BYTES) {
    return { status: emptyStatusPayload(), assetUrl: null };
  }

  const rawTag = String(releaseJson.tag_name || '').trim().replace(/^v/i, '');
  const codeMatch = /(?:versionCode|Code|Build)\s*[:#]?\s*(\d+)/i.exec(
    `${String(releaseJson.name || '')} ${String(releaseJson.body || '')}`
  );
  const parsedCode = codeMatch ? parseInt(codeMatch[1], 10) : null;

  const rawDigest = String(apkAsset.digest || '').trim();
  const shaMatch = /^sha256:([a-f0-9]{64})$/i.exec(rawDigest);
  const sha256 = shaMatch ? shaMatch[1].toLowerCase() : null;

  const assetUrl =
    String(apkAsset.browser_download_url || '').trim() ||
    `https://github.com/${repo}/releases/latest/download/fruvella-client.apk`;

  return {
    status: {
      available: true,
      storage: 'github-releases',
      url: DIRECT_APK_URL,
      downloadPageUrl: DOWNLOAD_PAGE_URL,
      fileName: String(apkAsset.name || 'fruvella-client.apk'),
      versionLabel: rawTag || null,
      versionCode: parsedCode && Number.isFinite(parsedCode) && parsedCode > 0 ? parsedCode : null,
      sizeBytes: Number(apkAsset.size || 0),
      sha256,
      updatedAt: String(apkAsset.updated_at || releaseJson.published_at || releaseJson.created_at || '') || null,
    },
    assetUrl,
  };
}

async function fetchLatestGithubRelease(env) {
  const repo = getGithubRepo(env);
  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const cacheKey = new Request(`https://fruvella-internal-cache.invalid/gh-release/${repo}`, { method: 'GET' });
  const cache = typeof caches !== 'undefined' && caches && caches.default ? caches.default : null;

  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const cachedJson = await hit.json();
        return parseReleasePayload(cachedJson, repo);
      }
    } catch {
      // ignore cache read error
    }
  }

  try {
    const res = await fetch(apiUrl, {
      headers: {
        'User-Agent': 'Fruvella-APK-Proxy/2.0',
        Accept: 'application/vnd.github+json',
      },
      cf: { cacheTtl: STATUS_CACHE_TTL_SEC },
    });
    if (!res.ok) {
      return {
        status: emptyStatusPayload(),
        assetUrl: `https://github.com/${repo}/releases/latest/download/fruvella-client.apk`,
      };
    }
    const data = await res.json();
    if (cache) {
      try {
        await cache.put(
          cacheKey,
          new Response(JSON.stringify(data), {
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': `public, max-age=${STATUS_CACHE_TTL_SEC}`,
            },
          })
        );
      } catch {
        // ignore cache write error
      }
    }
    return parseReleasePayload(data, repo);
  } catch {
    return {
      status: emptyStatusPayload(),
      assetUrl: `https://github.com/${repo}/releases/latest/download/fruvella-client.apk`,
    };
  }
}

function notFoundHtml() {
  return new Response(
    '<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FRUVELLA APK — fruvella.xyz</title><style>body{font-family:system-ui,sans-serif;background:#f7faf7;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}.box{max-width:400px;background:#fff;border:1px solid #e2e8f0;border-radius:24px;padding:28px;text-align:center}.btn{display:inline-block;margin-top:16px;padding:12px 22px;border-radius:12px;background:#C8102E;color:#fff;text-decoration:none;font-weight:700}</style></head><body><div class="box"><img src="https://fruvella.xyz/icon.svg" alt="FRUVELLA" width="68" height="68" style="border-radius:16px"/><h2 style="color:#C8102E;margin:12px 0 6px">FRUVELLA APK</h2><p style="font-size:14px;color:#475569;line-height:1.6">সর্বশেষ GitHub Release-এ <b>fruvella-client.apk</b> ফাইলটি এখনো পাওয়া যায়নি। GitHub Actions থেকে APK রিলিজ প্রকাশ করলেই এই লিংকে সরাসরি ডাউনলোড ও Install শুরু হবে।</p><a class="btn" href="https://fruvella.xyz/download/client">ডাউনলোড পেজে যান</a></div></body></html>',
    {
      status: 404,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    }
  );
}

async function handleApkDownload(request, env) {
  const repo = getGithubRepo(env);
  const { assetUrl } = await fetchLatestGithubRelease(env);
  const targetUrl = assetUrl || `https://github.com/${repo}/releases/latest/download/fruvella-client.apk`;

  const reqHeaders = new Headers({
    'User-Agent': 'Fruvella-APK-Proxy/2.0',
  });
  const rangeHeader = request.headers.get('Range');
  if (rangeHeader && request.method === 'GET') {
    reqHeaders.set('Range', rangeHeader);
  }

  let upstream;
  try {
    upstream = await fetch(targetUrl, {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: reqHeaders,
      redirect: 'follow',
    });
  } catch {
    return notFoundHtml();
  }

  if (!upstream || (!upstream.ok && upstream.status !== 206)) {
    if (upstream && upstream.status === 416) {
      const headers = new Headers();
      const cr = upstream.headers.get('Content-Range');
      if (cr) headers.set('Content-Range', cr);
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', 'no-store');
      return new Response(null, { status: 416, headers });
    }
    return notFoundHtml();
  }

  const headers = new Headers();
  headers.set('Content-Type', 'application/vnd.android.package-archive');
  headers.set('Content-Disposition', 'attachment; filename="fruvella-client.apk"');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'no-cache, must-revalidate');
  headers.set('X-Fruvella-Storage', 'github-releases');

  for (const h of ['Content-Length', 'Content-Range', 'ETag']) {
    const val = upstream.headers.get(h);
    if (val) headers.set(h, val);
  }

  if (request.method === 'HEAD') {
    return new Response(null, { status: upstream.status === 206 ? 206 : 200, headers });
  }

  return new Response(upstream.body, {
    status: upstream.status === 206 ? 206 : 200,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      const blocked = rejectDisallowedCors(request, env);
      if (blocked) return blocked;
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (path === '/download/client/fruvella-client.apk') {
      if (request.method === 'GET' || request.method === 'HEAD') {
        return handleApkDownload(request, env);
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (path === '/api/apk' || path.startsWith('/api/apk/')) {
      const blocked = rejectDisallowedCors(request, env);
      if (blocked) return blocked;
    }

    if (path === '/api/apk/status') {
      if (request.method === 'GET') {
        const { status } = await fetchLatestGithubRelease(env);
        return jsonResponse(status, 200, request, env);
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (path === '/api/apk/r2/status') {
      if (request.method === 'GET') {
        const auth = await verifyAdminAuth(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: `পড়ার অনুমতি পাওয়া যায়নি (${auth.reason})।` }, 401, request, env);
        }
        const { status } = await fetchLatestGithubRelease(env);
        return jsonResponse(status, 200, request, env);
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (path === '/api/apk/r2/upload' || path === '/api/apk/upload') {
      if (request.method === 'PUT' || request.method === 'POST') {
        const auth = await verifyAdminAuth(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: `আপলোড অনুমতি পাওয়া যায়নি (${auth.reason})।` }, 401, request, env);
        }
        return jsonResponse(
          {
            ok: false,
            error: 'Cloudflare R2 বন্ধ আছে। নতুন সাইন করা APK সরাসরি GitHub Actions থেকে GitHub Releases-এ প্রকাশিত হয়।',
          },
          410,
          request,
          env
        );
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (path === '/api/apk/r2' || path === '/api/apk') {
      if (request.method === 'DELETE') {
        const auth = await verifyAdminAuth(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: `মুছে ফেলার অনুমতি পাওয়া যায়নি (${auth.reason})।` }, 401, request, env);
        }
        return jsonResponse(
          {
            ok: false,
            error: 'Cloudflare R2 বন্ধ আছে। রিলিজ ফাইল সরাসরি GitHub Releases থেকে পরিচালনা করুন।',
          },
          410,
          request,
          env
        );
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    // Any other route falls through to origin (Firebase Hosting Spark)
    return fetch(request);
  },
};
