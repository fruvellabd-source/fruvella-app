import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

export type AppLang = 'bn' | 'en';

export const LANG_STORAGE_KEY = 'fruvella_lang';

export function readStoredLang(): AppLang {
  try {
    return window.localStorage.getItem(LANG_STORAGE_KEY) === 'en' ? 'en' : 'bn';
  } catch {
    return 'bn';
  }
}

export function writeStoredLang(next: AppLang) {
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, next);
    window.dispatchEvent(new CustomEvent('fruvella-lang-change', { detail: next }));
  } catch {
    // ignore storage errors
  }
}

interface LangContextValue {
  lang: AppLang;
  isBn: boolean;
  setLang: (next: AppLang) => void;
  toggleLang: () => void;
}

const LangContext = createContext<LangContextValue>({
  lang: 'bn',
  isBn: true,
  setLang: () => {},
  toggleLang: () => {},
});

export function LangProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<AppLang>(readStoredLang);

  const setLang = useCallback((next: AppLang) => {
    setLangState(next);
    writeStoredLang(next);
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => {
      const next: AppLang = prev === 'bn' ? 'en' : 'bn';
      writeStoredLang(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const onCustom = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail === 'bn' || detail === 'en') {
        setLangState(detail);
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === LANG_STORAGE_KEY && (e.newValue === 'bn' || e.newValue === 'en')) {
        setLangState(e.newValue);
      }
    };
    window.addEventListener('fruvella-lang-change', onCustom);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('fruvella-lang-change', onCustom);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return (
    <LangContext.Provider value={{ lang, isBn: lang === 'bn', setLang, toggleLang }}>
      {children}
    </LangContext.Provider>
  );
}

export function useLang(): LangContextValue {
  return useContext(LangContext);
}

const BN_CATEGORY_EN: Record<string, string> = {
  'সব ফল': 'All Fruits',
  'এক্সোটিক ট্রপিক্যাল': 'Exotic Tropical',
  'জাপানি প্রিমিয়াম': 'Japanese Premium',
  'জাপানি প্রিমিয়াম': 'Japanese Premium',
  'ইউরোপ ও দ্বীপ ফল': 'Europe & Island Fruits',
  'জাপানি রয়্যাল ফল': 'Japanese Royal Fruits',
  'জাপানি রয়াল ফল': 'Japanese Royal Fruits',
};

export function translateCategory(cat: string, isBn: boolean): string {
  if (isBn) return cat;
  return BN_CATEGORY_EN[cat.trim()] || cat;
}

const BN_TICKET_STATUS_EN: Record<string, string> = {
  ai_active: 'AI Support Active',
  new_request: 'New Request',
  agent_requested: 'Waiting for Agent',
  agent_active: 'Agent Replied',
  waiting_member: 'Member Reply Needed',
  resolution_proposed: 'Resolution Proposed',
  resolved: 'Resolved',
};

export function translateTicketStatus(status: string, isBn: boolean): string {
  if (!isBn) return BN_TICKET_STATUS_EN[status] || 'Active';
  const bn: Record<string, string> = {
    ai_active: 'সক্রিয় AI সহায়তা',
    new_request: 'নতুন অনুরোধ',
    agent_requested: 'অপেক্ষমাণ (এজেন্ট)',
    agent_active: 'এজেন্ট উত্তর দিয়েছেন',
    waiting_member: 'সদস্যের উত্তর প্রয়োজন',
    resolution_proposed: 'সমাধান প্রস্তাবিত',
    resolved: 'সমাধান হয়েছে',
  };
  return bn[status] || 'সক্রিয়';
}

/**
 * Translates backend/Firebase Bangla messages cleanly when English mode is active,
 * preserving error codes like [permission-denied], currency values (৳...), IDs, and numbers.
 */
export function localizeMessage(raw: string | undefined | null, isBn: boolean): string {
  const msg = String(raw || '').trim();
  if (!msg || isBn) return msg;

  // Exact or common pattern replacements
  const exactMap: Array<[RegExp, string]> = [
    [/অনুগ্রহ করে লগইন করুন।?/g, 'Please log in first.'],
    [/সিস্টেম রক্ষণাবেক্ষণ চলছে। কিছুক্ষণ পর চেষ্টা করুন।?/g, 'System is under maintenance. Please try again later.'],
    [/বর্তমানে নতুন পণ্য সংগ্রহ সাময়িকভাবে বন্ধ রয়েছে।?/g, 'Product purchases are temporarily paused.'],
    [/সদস্য অ্যাকাউন্ট পাওয়া যায়নি।?/g, 'Member account not found.'],
    [/আপনার ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই। অনুগ্রহ করে প্রথমে টপ-আপ করুন।?/g, 'Insufficient wallet balance. Please top up first.'],
    [/অর্ডার সংরক্ষণ ব্যর্থ হয়েছে।?/g, 'Failed to save order.'],
    [/পণ্য সংগ্রহ খুঁজে পাওয়া যায়নি।?/g, 'Order not found.'],
    [/অর্ডার বা সদস্য পাওয়া যায়নি।?/g, 'Order or member not found.'],
    [/২৪ ঘণ্টা পূর্ণ হওয়ার আগে কখনোই টাকা গ্রহণ করা যাবে না।?/g, 'Daily profit cannot be claimed before 24 hours have passed.'],
    [/এই পণ্যটি ইতিমধ্যে সম্পন্ন বা বন্ধ রয়েছে।?/g, 'This product order is already completed or closed.'],
    [/এই পণ্যের সব দিনের লভ্যাংশ ইতিমধ্যে গ্রহণ করা হয়েছে।?/g, 'All daily payouts for this product have already been claimed.'],
    [/অর্থ গ্রহণ ব্যর্থ হয়েছে।?/g, 'Claim failed.'],
    [/সাপ্তাহিক বোনাস শুধুমাত্র প্রতি বুধবার সংগ্রহ করা যায়।?/g, 'Weekly salary bonus can only be claimed on Wednesdays.'],
    [/নতুন নিয়ম অনুযায়ী /g, 'Per updated rules, '],
    [/সংযোগে বেশি সময় লাগছে, অনুগ্রহ করে আবার চেষ্টা করুন।?/g, 'Connection is taking too long. Please try again.'],
    [/সার্ভার এখন ব্যস্ত আছে, একটু পরে আবার চেষ্টা করুন।?/g, 'Server is busy right now. Please try again shortly.'],
    [/ইন্টারনেট সংযোগ বিচ্ছিন্ন রয়েছে। অনুগ্রহ করে সংযোগ চালু করে আবার চেষ্টা করুন।?/g, 'Internet connection is offline. Please reconnect and try again.'],
    [/ব্যর্থ হয়েছে, আবার চেষ্টা করুন/g, 'Failed, please try again'],
    [/সফল হয়েছে/g, 'Success'],
    [/পণ্য অর্ডার সফলভাবে সম্পন্ন হয়েছে।?/g, 'Product order completed successfully.'],
    [/দৈনিক আয় যুক্ত হয়েছে।?/g, 'Daily income added to your wallet.'],
    [/বিকাশ\/নগদ অ্যাকাউন্ট যুক্ত করুন।?/g, 'Please link your bKash or Nagad account first.'],
    [/আপনার মূল ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই।?/g, 'Insufficient balance in your main wallet.'],
    [/এই টাকা উঠাতে হলে আপনাকে আগে পণ্য কিনতে হবে। তারপর থেকে আপনার জন্য উত্তোলন সবসময়ের জন্য চালু হয়ে যাবে। ধন্যবাদ/g, 'To withdraw funds, please purchase a product first. Withdrawals will remain enabled permanently afterward. Thank you.'],
    [/উইথড্র অনুরোধ জমা হয়েছে।?/g, 'Withdrawal request submitted.'],
    [/ট্রানজ্যাকশন আইডি সংশোধন করা হয়েছে।?/g, 'Transaction ID updated successfully.'],
    [/টার্গেট বোনাস যুক্ত হয়েছে।?/g, 'Target bonus added to your wallet.'],
    [/অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে\.\.\.?/g, 'Please wait, the previous request is still processing...'],
    [/অনুলিপি \(Copy\) করা হয়েছে!?/g, 'Copied to clipboard!'],
    [/দয়া করে পেমেন্ট স্ক্রিনশট দিন।?/g, 'Please attach your payment screenshot.'],
    [/সঠিক অ্যাকাউন্টধারীর নাম লিখুন।?/g, 'Please enter a valid account holder name.'],
    [/সঠিক ১১ সংখ্যার bKash বা Nagad নম্বর লিখুন।?/g, 'Please enter a valid 11-digit bKash or Nagad number.'],
    [/৬ সংখ্যার বৈধ OTP কোড লিখুন।?/g, 'Please enter a valid 6-digit OTP code.'],
    [/বর্তমান পাসওয়ার্ড লিখুন।?/g, 'Please enter your current password.'],
    [/নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।?/g, 'New password must be at least 6 characters long.'],
    [/সম্পন্ন হয়েছে।?/g, 'Completed successfully.'],
    [/৬ সংখ্যার ২ মিনিটের OTP তৈরি হয়েছে।?/g, 'A 6-digit OTP valid for 2 minutes has been generated.'],
    [/AI OTP তৈরি করা যায়নি।?/g, 'Could not generate AI OTP.'],
    [/ইন্টারনেট সংযোগ ফিরেছে — ডেটা স্বয়ংক্রিয়ভাবে সিঙ্ক হয়েছে!?/g, 'Internet connection restored — data synced automatically!'],
    [/এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।?/g, 'This account has been deleted. Please register a new account.'],
    [/আপনার অ্যাকাউন্টটি ডিলিট করা হয়েছে বা পাওয়া যায়নি।?/g, 'Your account was deleted or could not be found.'],
    [/আপনার লগইন সেশন যাচাই করা যায়নি। অনুগ্রহ করে আবার লগইন করুন।?/g, 'Could not verify your login session. Please log in again.'],
    [/২৪ ঘণ্টা পূর্ণ হওয়ার আগে/g, 'before 24 hours complete'],
    [/পরবর্তী অর্থ ২৪ ঘণ্টা পর পাবেন।?/g, 'Next payout will be available after 24 hours.'],
    [/পণ্যের সব দিন সম্পন্ন হয়েছে।?/g, 'All product days are now completed.'],
    [/২৪ ঘণ্টা পর পরবর্তী লভ্যাংশ পাবেন।?/g, 'Your next payout unlocks after 24 hours.'],
    [/সফলভাবে ওয়ালেটে গ্রহণ করা হয়েছে!/g, 'successfully claimed to wallet!'],
    [/গৃহীত হয়েছে/g, 'claimed'],
    [/সংগ্রহ সম্পন্ন এবং/g, 'purchase completed and'],
    [/আপগ্রেড বোনাস যুক্ত হয়েছে!/g, 'upgrade bonus added!'],
    [/সফলভাবে সংগ্রহ করা হয়েছে।?/g, 'purchased successfully.'],
    [/১ম পণ্য/g, '1st product'],
    [/২য় পণ্য কেনা থেকে আপগ্রেড বোনাস পাবেন।?/g, 'Upgrade bonus applies starting from your 2nd product.'],
    [/এই পণ্যটি সর্বোচ্চ (\d+)টি করে কেনা যাবে।?/g, 'Maximum purchase limit for this product is $1 unit(s).'],
    [/রিচার্জ অনুরোধ \(([^)]+)\) জমা হয়েছে।?/g, 'Top-up request ($1) submitted.'],
    [/অ্যাডমিনের নির্দেশনায়/g, 'By admin notice,'],
    [/২৪ থেকে ৪৮ ঘণ্টা/g, '24 to 48 hours'],
    [/ক্যাপচা লোড করা যায়নি।?/g, 'Could not load verification code.'],
    [/মোবাইল নম্বর এবং পাসওয়ার্ড দিন।?/g, 'Please enter your phone number and password.'],
    [/ক্যাপচা কোড লোড হয়নি। অনুগ্রহ করে ক্যাপচা রিফ্রেশ করে আবার চেষ্টা করুন।?/g, 'Verification code not loaded. Please refresh and try again.'],
    [/ক্যাপচা কোডটি সঠিকভাবে লিখুন।?/g, 'Please enter the verification code.'],
    [/ক্যাপচা ভুল হয়েছে।?/g, 'Incorrect verification code.'],
    [/ভুল মোবাইল নম্বর বা পাসওয়ার্ড।?/g, 'Invalid phone number or password.'],
    [/মোবাইল নম্বর বা পাসওয়ার্ড সঠিক নয়।?/g, 'Invalid phone number or password.'],
    [/অনুগ্রহ করে আপনার সঠিক নাম লিখুন।?/g, 'Please enter a valid full name.'],
    [/সঠিক ১১ সংখ্যার মোবাইল নম্বর (?:দিন|লিখুন)।?/g, 'Please enter a valid 11-digit mobile number.'],
    [/পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।?/g, 'Password must be at least 6 characters long.'],
    [/এই মোবাইল নম্বরে ইতিমধ্যে অ্যাকাউন্ট আছে। একাধিক অ্যাকাউন্ট অনুমোদিত নয়।?/g, 'An account already exists with this mobile number. Multiple accounts are not allowed.'],
    [/এই মোবাইল নম্বরে ইতিমধ্যে অ্যাকাউন্ট আছে। অনুগ্রহ করে লগইন করুন।?/g, 'An account already exists with this mobile number. Please sign in.'],
    [/Firebase অ্যাকাউন্ট তৈরি করা যায়নি। আবার চেষ্টা করুন।?/g, 'Could not create account. Please try again.'],
    [/লগইন সম্পন্ন করা যায়নি। অনুগ্রহ করে মোবাইল নম্বর, পাসওয়ার্ড ও ক্যাপচা যাচাই করে আবার চেষ্টা করুন।?/g, 'Could not sign in. Please check your phone number, password, and verification code.'],
    [/সদস্য প্রোফাইল \(members\/[^)]+\) পড়ার অনুমতি পাওয়া যায়নি/g, 'Permission denied reading member profile'],
    [/সদস্য প্রোফাইল লোড করা যায়নি/g, 'Could not load member profile'],
    [/অনুগ্রহ করে ইন্টারনেট সংযোগ যাচাই করে আবার চেষ্টা করুন।?/g, 'Please check your internet connection and try again.'],
    [/আপনার Firebase অ্যাকাউন্ট সেশন যাচাই করা যায়নি[^।]*।?/g, 'Could not verify your account session. Please reset your password or contact Customer Support.'],
    [/মোবাইল নম্বর ও অ্যাকাউন্টের নাম যাচাই করা যায়নি।?/g, 'Could not verify mobile number and account name.'],
    [/নতুন পাসওয়ার্ড ও নিশ্চিত পাসওয়ার্ড মিলছে না।?/g, 'New password and confirm password do not match.'],
    [/পাসওয়ার্ড ও নিশ্চিত পাসওয়ার্ড মিলছে না।?/g, 'Passwords do not match.'],
    [/পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে!?/g, 'Password changed successfully!'],
    [/নতুন পাসওয়ার্ড সেট সম্পন্ন হয়েছে।?/g, 'New password has been set.'],
    [/বর্তমান পাসওয়ার্ড সঠিক নয়।?/g, 'Current password is incorrect.'],
    [/অ্যাডমিন থেকে প্রাপ্ত ৬ সংখ্যার সঠিক OTP কোড লিখুন।?/g, 'Please enter the valid 6-digit Admin OTP code.'],
    [/OTP সঠিক নয় অথবা মেয়াদ শেষ হয়ে গেছে।?/g, 'Invalid or expired OTP code.'],
    [/পেমেন্ট অ্যাকাউন্ট যুক্ত করা হয়েছে।?/g, 'Payment account linked successfully.'],
    [/পেমেন্ট অ্যাকাউন্ট পরিবর্তনের অনুরোধ জমা হয়েছে।?/g, 'Payment account change request submitted.'],
    [/দয়া করে TrxID দিন/g, 'Please enter your TrxID.'],
    [/দয়া করে পেমেন্ট স্ক্রিনশট দিন, স্ক্রিনশট ছাড়া টাকা যোগ হবে না/g, 'Please attach a payment screenshot; balance cannot be added without it.'],
    [/স্ক্রিনশট প্রসেস করা যায়নি অথবা ফাইলটি অনেক বড়।?/g, 'Could not process screenshot or file is too large.'],
    [/বার্তাটি আপনার ডিভাইসে সংরক্ষিত আছে — সংযোগ পাওয়া মাত্র স্বয়ংক্রিয়ভাবে পাঠানো হবে।?/g, 'Message saved on your device — it will be sent automatically once connected.'],
    [/পণ্য খুঁজে পাওয়া যায়নি।?/g, 'Product not found.'],
    [/এই পণ্যটি বর্তমানে বন্ধ রয়েছে।?/g, 'This product is currently unavailable.'],
    [/পণ্যটি স্টকে নেই।?/g, 'This product is out of stock.'],
  ];

  let out = msg;
  for (const [pattern, rep] of exactMap) {
    out = out.replace(pattern, rep);
  }
  return out;
}
