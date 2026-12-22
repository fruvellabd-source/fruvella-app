import React, { useEffect, useState } from 'react';

let currentBrandLogoUrl = '';
const brandLogoListeners = new Set<() => void>();

export function isSafeClientLogoUrl(raw: string): boolean {
  const v = (raw || '').trim();
  if (!v) return true;
  if (v.length > 2_000_000) return false;
  if (v.startsWith('/src/assets/') || v.startsWith('/assets/')) return true;
  if (/^https?:\/\/[^\s<>"']+$/i.test(v)) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(v)) return true;
  return false;
}

export function setBrandLogoUrl(url?: string | null) {
  const clean = typeof url === 'string' && isSafeClientLogoUrl(url) ? url.trim() : '';
  if (currentBrandLogoUrl === clean) return;
  currentBrandLogoUrl = clean;
  brandLogoListeners.forEach((fn) => fn());
}

export function useBrandLogoUrl(): string {
  const [url, setUrl] = useState<string>(currentBrandLogoUrl);
  useEffect(() => {
    const sync = () => setUrl(currentBrandLogoUrl);
    brandLogoListeners.add(sync);
    sync();
    return () => {
      brandLogoListeners.delete(sync);
    };
  }, []);
  return url;
}

export function FruvellaAppleLogo({
  size = 'lg',
  light = false,
}: {
  size?: 'sm' | 'md' | 'lg' | 'xl';
  light?: boolean;
}) {
  const dim = size === 'sm' ? 30 : size === 'md' ? 42 : size === 'xl' ? 88 : 54;
  const customLogo = useBrandLogoUrl();
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [customLogo]);

  if (customLogo && !imgFailed) {
    return (
      <div
        style={{ width: dim, height: dim }}
        className={`shrink-0 rounded-2xl overflow-hidden flex items-center justify-center shadow-md border ${
          light ? 'bg-white/95 border-white/40' : 'bg-white border-emerald-200'
        }`}
      >
        <img
          src={customLogo}
          alt="FRUVELLA Logo"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-contain"
        />
      </div>
    );
  }

  return (
    <svg
      width={dim}
      height={dim}
      viewBox="0 0 80 80"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0 drop-shadow-md"
      aria-label="FRUVELLA Apple Logo"
    >
      <defs>
        <linearGradient id="appleBodyGrad" x1="16" y1="20" x2="64" y2="70" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FB7185" />
          <stop offset="50%" stopColor="#E11D48" />
          <stop offset="100%" stopColor="#9F1239" />
        </linearGradient>
        <linearGradient id="appleLeafGrad" x1="40" y1="8" x2="58" y2="24" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4ADE80" />
          <stop offset="100%" stopColor="#15803D" />
        </linearGradient>
      </defs>
      <rect
        x="4"
        y="4"
        width="72"
        height="72"
        rx="22"
        fill={light ? 'rgba(255,255,255,0.96)' : '#ECFDF5'}
        stroke={light ? 'rgba(255,255,255,0.4)' : '#A7F3D0'}
        strokeWidth="1.5"
      />
      {/* Stem */}
      <path
        d="M40 24 C40 18, 42 13, 46 10"
        stroke="#78350F"
        strokeWidth="3.2"
        strokeLinecap="round"
        fill="none"
      />
      {/* Leaf */}
      <path
        d="M41 21 C43 13, 54 11, 58 16 C54 22, 46 24, 41 21Z"
        fill="url(#appleLeafGrad)"
      />
      {/* Crisp Apple Silhouette */}
      <path
        d="M40 25 C45 21, 54 21.5, 59.5 27 C65 32.5, 65.5 44, 60.5 55 C57 62.5, 51.5 67.5, 46 66.5 C43.2 66, 41.5 64.5, 40 64.5 C38.5 64.5, 36.8 66, 34 66.5 C28.5 67.5, 23 62.5, 19.5 55 C14.5 44, 15 32.5, 20.5 27 C26 21.5, 35 21, 40 25Z"
        fill="url(#appleBodyGrad)"
      />
      {/* Glossy highlight */}
      <path
        d="M25 32 C22.5 36, 22 42, 23.5 47"
        stroke="#FFF1F2"
        strokeOpacity="0.6"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function FruvellaLogo({
  size = 'md',
  light = false,
}: {
  size?: 'sm' | 'md' | 'lg';
  light?: boolean;
}) {
  const dim = size === 'sm' ? 30 : size === 'lg' ? 50 : 38;
  const customLogo = useBrandLogoUrl();
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [customLogo]);

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      {customLogo && !imgFailed ? (
        <div
          style={{ width: dim, height: dim }}
          className={`shrink-0 rounded-xl overflow-hidden flex items-center justify-center border ${
            light ? 'bg-white border-white/50' : 'bg-white border-rose-200'
          }`}
        >
          <img
            src={customLogo}
            alt="FRUVELLA"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-contain"
          />
        </div>
      ) : (
        <svg
          width={dim}
          height={dim}
          viewBox="0 0 80 80"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="shrink-0"
          aria-hidden="true"
        >
          <rect width="80" height="80" rx="22" fill={light ? '#FFFFFF' : '#C8102E'} />
          <path
            d="M40 23 C40 17, 42 12, 46 9"
            stroke={light ? '#78350F' : '#FDE047'}
            strokeWidth="3.5"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M41 20 C44 12, 55 10, 59 15 C54 22, 46 23, 41 20Z"
            fill={light ? '#16A34A' : '#86EFAC'}
          />
          <path
            d="M40 24 C45 20, 54 20.5, 59.5 26 C65 31.5, 65.5 44, 60.5 55 C57 62.5, 51.5 67.5, 46 66.5 C43.2 66, 41.5 64.5, 40 64.5 C38.5 64.5, 36.8 66, 34 66.5 C28.5 67.5, 23 62.5, 19.5 55 C14.5 44, 15 31.5, 20.5 26 C26 20.5, 35 20, 40 24Z"
            fill={light ? '#C8102E' : '#FFFFFF'}
          />
          <path
            d="M25 31 C22.5 35, 22 41, 23.5 46"
            stroke={light ? '#FFE4E6' : '#FCA5A5'}
            strokeWidth="3"
            strokeLinecap="round"
          />
        </svg>
      )}
      <div className="flex flex-col leading-none">
        <span
          className={`font-display font-extrabold tracking-tight whitespace-nowrap ${
            size === 'lg' ? 'text-3xl' : size === 'sm' ? 'text-lg' : 'text-xl'
          } ${light ? 'text-white' : 'text-[#C8102E]'}`}
        >
          FRUVELLA
        </span>
        <span
          className={`text-[11px] font-semibold tracking-wide mt-0.5 whitespace-nowrap ${
            light ? 'text-rose-100' : 'text-slate-600'
          }`}
        >
          ফ্রুভেলা · প্রিমিয়াম ফল
        </span>
      </div>
    </div>
  );
}

export const FRUIT_LOGO_OPTIONS: Array<{ key: string; label: string }> = [
  { key: 'yubari_melon', label: 'ইউবারি কিং মেলন লোগো' },
  { key: 'ruby_roman', label: 'রুবি রোমান আঙুর লোগো' },
  { key: 'densuke_melon', label: 'দেনসুকে ব্ল্যাক মেলন লোগো' },
  { key: 'sekai_apple', label: 'সেকাই ইচি আপেল লোগো' },
  { key: 'gold_pineapple', label: 'হেলিকন গোল্ড আনারস লোগো' },
  { key: 'sumo_citrus', label: 'ডেকোপন সুমো কমলা লোগো' },
  { key: 'miyazaki_mango', label: 'মিয়াজাকি আম লোগো' },
  { key: 'white_strawberry', label: 'সাদা জুয়েল স্ট্রবেরি লোগো' },
  { key: 'shine_muscat', label: 'শাইন মাসকাট আঙুর লোগো' },
  { key: 'dragon_kiwi', label: 'ড্রাগন ও গোল্ড কিউই লোগো' },
  { key: 'japanese_cherry', label: 'জাপানি চেরি লোগো' },
  { key: 'blueberry', label: 'ব্লুবেরি লোগো' },
  { key: 'durian', label: 'ডুরিয়ান লোগো' },
  { key: 'avocado', label: 'অ্যাভোকাডো লোগো' },
  { key: 'apple_premium', label: 'আপেল প্রিমিয়াম লোগো' },
];

const IMAGE_MAP: Record<string, string> = {
  yubari_melon: '/src/assets/images/fruit_yubari_melon_1797237943008.jpg',
  ruby_roman: '/src/assets/images/fruit_ruby_roman_1797237942414.jpg',
  densuke_melon: '/src/assets/images/fruit_densuke_melon_1797237940857.jpg',
  sekai_apple: '/src/assets/images/fruit_sekai_apple_1797237942553.jpg',
  gold_pineapple: '/src/assets/images/fruit_gold_pineapple_1797237943144.jpg',
  sumo_citrus: '/src/assets/images/fruit_sumo_citrus_1797237942270.jpg',
  miyazaki_mango: '/src/assets/images/fruit_miyazaki_mango_1796899497250.jpg',
  white_strawberry: '/src/assets/images/fruit_white_strawberry_1796899499116.jpg',
  shine_muscat: '/src/assets/images/fruit_shine_muscat_1796899497916.jpg',
  dragon_kiwi: '/src/assets/images/fruit_dragon_kiwi_1796899499502.jpg',
  dragon_fruit: '/src/assets/images/fruit_dragon_kiwi_1796899499502.jpg',
  crown_melon: '/src/assets/images/fruit_yubari_melon_1797237943008.jpg',
};

function FruitSvgArt({ imageKey, nameBn }: { imageKey: string; nameBn: string }) {
  switch (imageKey) {
    case 'apple_premium':
      return (
        <div className="w-full h-full bg-gradient-to-br from-rose-50 via-red-50 to-emerald-50 flex items-center justify-center p-2">
          <FruvellaAppleLogo size="lg" />
        </div>
      );
    case 'japanese_cherry':
      return (
        <div className="w-full h-full bg-gradient-to-br from-rose-50 via-pink-50 to-amber-50 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-sm" aria-label={nameBn}>
            <path d="M52 16 C44 30, 36 44, 34 54" stroke="#15803D" strokeWidth="3" fill="none" strokeLinecap="round" />
            <path d="M52 16 C60 28, 66 42, 66 56" stroke="#15803D" strokeWidth="3" fill="none" strokeLinecap="round" />
            <path d="M52 16 C62 11, 74 14, 72 22 C64 24, 57 21, 52 16Z" fill="#22C55E" />
            <circle cx="34" cy="64" r="16" fill="#BE123C" />
            <circle cx="29" cy="58" r="5" fill="#FB7185" fillOpacity="0.65" />
            <circle cx="65" cy="68" r="17" fill="#E11D48" />
            <circle cx="59" cy="61" r="5.5" fill="#FDA4AF" fillOpacity="0.7" />
          </svg>
        </div>
      );
    case 'blueberry':
      return (
        <div className="w-full h-full bg-gradient-to-br from-indigo-50 via-sky-50 to-emerald-50 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-sm" aria-label={nameBn}>
            <path d="M44 26 C50 18, 62 17, 68 23 C61 29, 52 29, 44 26Z" fill="#16A34A" />
            <circle cx="38" cy="54" r="18" fill="#1E3A8A" />
            <circle cx="32" cy="48" r="6" fill="#60A5FA" fillOpacity="0.45" />
            <circle cx="64" cy="52" r="17" fill="#312E81" />
            <circle cx="59" cy="46" r="5" fill="#818CF8" fillOpacity="0.45" />
            <circle cx="50" cy="68" r="19" fill="#1D4ED8" />
            <circle cx="44" cy="61" r="6.5" fill="#93C5FD" fillOpacity="0.5" />
            <path d="M46 50 L50 47 L54 50 L52 53 L48 53 Z" fill="#1E1B4B" />
          </svg>
        </div>
      );
    case 'durian':
      return (
        <div className="w-full h-full bg-gradient-to-br from-lime-50 via-amber-50 to-yellow-100 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-sm" aria-label={nameBn}>
            <path d="M50 12 L55 22 L66 16 L65 27 L78 26 L72 37 L84 42 L74 50 L84 58 L72 64 L76 76 L64 76 L61 87 L50 80 L39 87 L36 76 L24 76 L28 64 L16 58 L26 50 L16 42 L28 37 L22 26 L35 27 L34 16 L45 22 Z" fill="#65A30D" />
            <ellipse cx="50" cy="52" rx="22" ry="25" fill="#84CC16" />
            <ellipse cx="44" cy="53" rx="9" ry="13" fill="#FEF08A" />
            <ellipse cx="57" cy="55" rx="8" ry="12" fill="#FDE047" />
          </svg>
        </div>
      );
    case 'avocado':
      return (
        <div className="w-full h-full bg-gradient-to-br from-emerald-50 via-lime-50 to-amber-50 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-sm" aria-label={nameBn}>
            <path d="M38 22 C44 16, 52 24, 56 42 C60 60, 56 82, 39 82 C23 82, 20 62, 25 44 C28 32, 33 26, 38 22Z" fill="#14532D" />
            <path d="M62 24 C68 20, 75 28, 79 45 C83 63, 78 82, 62 82 C46 82, 43 64, 48 46 C51 35, 56 28, 62 24Z" fill="#65A30D" />
            <path d="M62 29 C67 26, 72 33, 75 47 C78 62, 74 77, 62 77 C50 77, 48 62, 51 47 C54 37, 58 32, 62 29Z" fill="#D9F99D" />
            <circle cx="62" cy="60" r="10.5" fill="#78350F" />
            <circle cx="59" cy="57" r="3" fill="#B45309" fillOpacity="0.6" />
          </svg>
        </div>
      );
    case 'korean_pear':
      return (
        <div className="w-full h-full bg-gradient-to-br from-amber-50 via-yellow-100 to-orange-100 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-sm" aria-label={nameBn}>
            <circle cx="52" cy="58" r="28" fill="#EAB308" />
            <circle cx="44" cy="52" r="20" fill="#FDE047" fillOpacity="0.65" />
            <path d="M52 28 C52 20, 56 16, 60 14" stroke="#78350F" strokeWidth="3.5" strokeLinecap="round" fill="none" />
            <path d="M54 22 C63 17, 72 20, 70 27 C63 29, 57 26, 54 22Z" fill="#16A34A" />
          </svg>
        </div>
      );
    case 'zespri_kiwi':
      return (
        <div className="w-full h-full bg-gradient-to-br from-lime-50 via-emerald-50 to-amber-50 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-sm" aria-label={nameBn}>
            <ellipse cx="42" cy="54" rx="24" ry="28" fill="#92400E" />
            <circle cx="60" cy="56" r="24" fill="#A16207" />
            <circle cx="60" cy="56" r="20" fill="#84CC16" />
            <ellipse cx="60" cy="56" rx="7" ry="9" fill="#FEF9C3" />
            <circle cx="51" cy="48" r="1.5" fill="#1C1917" />
            <circle cx="69" cy="48" r="1.5" fill="#1C1917" />
            <circle cx="48" cy="58" r="1.5" fill="#1C1917" />
            <circle cx="72" cy="58" r="1.5" fill="#1C1917" />
            <circle cx="54" cy="67" r="1.5" fill="#1C1917" />
            <circle cx="66" cy="67" r="1.5" fill="#1C1917" />
          </svg>
        </div>
      );
    case 'thai_mangosteen':
      return (
        <div className="w-full h-full bg-gradient-to-br from-rose-50 via-amber-50 to-emerald-50 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-sm" aria-label={nameBn}>
            <circle cx="42" cy="56" r="24" fill="#581C87" />
            <path d="M32 34 Q42 26 52 34 L46 39 L38 39 Z" fill="#15803D" />
            <circle cx="64" cy="60" r="21" fill="#6B21A8" />
            <circle cx="64" cy="60" r="16" fill="#FFFFFF" />
            <path d="M64 46 L68 58 L64 60 Z" fill="#F1F5F9" />
            <path d="M64 74 L60 62 L64 60 Z" fill="#F1F5F9" />
            <path d="M50 60 L62 56 L64 60 Z" fill="#F1F5F9" />
            <path d="M78 60 L66 64 L64 60 Z" fill="#F1F5F9" />
          </svg>
        </div>
      );
    case 'rambutan':
      return (
        <div className="w-full h-full bg-gradient-to-br from-orange-50 via-red-50 to-amber-50 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-sm" aria-label={nameBn}>
            <circle cx="50" cy="52" r="24" fill="#DC2626" />
            <path d="M26 42 L16 36 M24 54 L13 55 M28 66 L19 73 M50 28 L50 16 M74 42 L84 36 M76 54 L87 55 M72 66 L81 73 M38 30 L33 19 M62 30 L67 19 M38 74 L33 85 M62 74 L67 85" stroke="#EA580C" strokeWidth="3.2" strokeLinecap="round" />
            <circle cx="50" cy="52" r="13" fill="#FEF9C3" />
            <ellipse cx="50" cy="52" rx="6" ry="8" fill="#F8FAFC" />
          </svg>
        </div>
      );
    default:
      return (
        <div className="w-full h-full bg-gradient-to-br from-emerald-50 via-lime-50 to-amber-50 flex items-center justify-center p-3">
          <svg viewBox="0 0 100 100" className="w-full h-full" aria-label={nameBn}>
            <circle cx="50" cy="54" r="26" fill="#16A34A" />
            <circle cx="44" cy="48" r="16" fill="#4ADE80" fillOpacity="0.6" />
            <path d="M50 28 C54 18, 66 18, 68 25 C61 29, 54 28, 50 28Z" fill="#F97316" />
          </svg>
        </div>
      );
  }
}

export function FruitVisual({
  imageKey,
  customImageUrl,
  nameBn,
  className = 'w-24 h-24 rounded-2xl',
}: {
  imageKey: string;
  customImageUrl?: string | null;
  nameBn: string;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const src = customImageUrl || IMAGE_MAP[imageKey] || '';

  useEffect(() => {
    setImgFailed(false);
  }, [customImageUrl, imageKey]);

  return (
    <div
      className={`overflow-hidden shrink-0 border border-emerald-100 bg-amber-50/40 ${className}`}
    >
      {src && !imgFailed ? (
        <img
          src={src}
          alt={nameBn}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <FruitSvgArt imageKey={imageKey} nameBn={nameBn} />
      )}
    </div>
  );
}
