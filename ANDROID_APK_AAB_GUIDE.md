# FRUVELLA — Android Studio থেকে Signed APK এবং Play Store AAB তৈরির ধাপে ধাপে গাইড

এই প্রজেক্টে Capacitor (`android/` ফোল্ডার, `capacitor.config.json`, `capacitor.admin.config.json`) এবং PWABuilder (`twa-manifest.json`, `twa-admin-manifest.json`) ফাইলগুলো আগে থেকেই প্রস্তুত করে রাখা হয়েছে। আপনার কম্পিউটারে **Android Studio** থাকলে নিচের পদ্ধতি দুটির যেকোনো একটি দিয়ে সরাসরি **Signed APK** (ফোনে ইনস্টলের জন্য) ও **Play Store `.aab` (Android App Bundle)** তৈরি করতে পারবেন।

---

## পদ্ধতি ১: Capacitor + Android Studio (সবচেয়ে নির্ভুল ও নেটিভ কন্ট্রোল)

### ধাপ ১: প্রয়োজনীয় সফটওয়্যার নিশ্চিত করুন
1. আপনার কম্পিউটারে **Node.js (v20+)** এবং **Android Studio** (Android SDK সহ) ইনস্টল থাকতে হবে।
2. প্রজেক্ট ফোল্ডার ডাউনলোড/ক্লোন করে টার্মিনালে যান এবং প্যাকেজ ইনস্টল করুন:
   ```bash
   npm install
   ```

### ধাপ ২: Member App (`FRUVELLA`) Android বিল্ড করুন
1. লাইভ সার্ভারের API লিংকসহ ওয়েব বান্ডেল তৈরি ও সিঙ্ক করুন:
   ```bash
   VITE_API_BASE_URL=https://fruvella.xyz npm run build
   npx cap sync android
   ```
   *(Windows PowerShell হলে: `$env:VITE_API_BASE_URL="https://fruvella.xyz"; npm run build; npx cap sync android`)*
2. Android Studio দিয়ে `android/` প্রজেক্ট খুলুন:
   ```bash
   npx cap open android
   ```
3. Android Studio-তে Gradle Sync শেষ হওয়া পর্যন্ত অপেক্ষা করুন।
4. **Signed APK** অথবা **Play Store AAB** তৈরি করুন:
   - মেনু থেকে যান: **Build → Generate Signed Bundle / APK...**
   - Play Store-এর জন্য **Android App Bundle (.aab)** সিলেক্ট করুন; অথবা সরাসরি ফোনে ইনস্টল করার জন্য **APK** সিলেক্ট করুন → **Next**।
   - প্রথমবার হলে **Create new...** চেপে একটি `.jks` Keystore ফাইল তৈরি করুন (Keystore Password, Alias এবং Alias Password নিরাপদে সংরক্ষণ করুন — Play Store আপডেটের জন্য এটি ভবিষ্যতেও লাগবে)।
   - **release** build variant সিলেক্ট করে **Finish** চাপুন।
   - কিছুক্ষণের মধ্যেই তৈরি ফাইল পাবেন:
     - **APK:** `android/app/release/app-release.apk`
     - **AAB (Play Store):** `android/app/release/app-release.aab`

### ধাপ ৩: স্বতন্ত্র Admin App (`FRUVELLA Admin`) আলাদা APK/AAB তৈরি
1. `capacitor.admin.config.json` ইতিমধ্যেই আলাদা Package ID (`xyz.fruvella.admin`) দিয়ে কনফিগার করা আছে।
2. আলাদা Admin Android প্রজেক্ট তৈরি করতে `capacitor.config.json` সাময়িকভাবে `capacitor.admin.config.json` দিয়ে কপি করে বা নতুন ফোল্ডারে নিয়ে একইভাবে:
   - অ্যাপের এন্ট্রি `admin.html` / `/admin` রেখে `npx cap sync android` চালান, তারপর Android Studio-তে **Build → Generate Signed Bundle / APK...** থেকে আলাদা `FRUVELLA Admin` `.apk` / `.aab` বের করুন।

---

## পদ্ধতি ২: PWABuilder দিয়ে সরাসরি (Android Studio ছাড়াই দ্রুত APK/AAB)

যেহেতু `https://fruvella.xyz` ইতিমধ্যেই সম্পূর্ণ **PWA Manifest + Service Worker + Icons** সহ কনফিগার করা:

1. প্রথমে প্রজেক্টটি `https://fruvella.xyz`-এ Publish / Deploy করুন।
2. ব্রাউজারে যান: **https://www.pwabuilder.com/**
3. **Member App**-এর জন্য লিখুন: `https://fruvella.xyz` (অথবা **Admin App**-এর জন্য: `https://fruvella.xyz/admin`) এবং **Start** চাপুন।
4. **Package For Stores** → **Android** → **Generate Package** চাপুন।
5. ডাউনলোড করা ZIP ফাইলের ভেতরেই:
   - Play Store-এ আপলোডের জন্য `.aab` ফাইল
   - সরাসরি ফোনে ইনস্টলের জন্য Signed `.apk` ফাইল
   - Keystore ও `assetlinks.json` ফাইল পেয়ে যাবেন।
6. (`assetlinks.json` পেলে সেটি প্রজেক্টের `public/.well-known/assetlinks.json` ফোল্ডারে রাখলে অ্যাপ ওপেন করার সময় Chrome-এর ঠিকানা বার দেখাবে না।)
