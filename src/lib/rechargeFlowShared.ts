export type RechargeFlowStage =
  | 'idle'
  | 'awaiting_account_phone'
  | 'awaiting_sender_number'
  | 'awaiting_trx_id'
  | 'awaiting_tx_screenshot'
  | 'awaiting_home_screenshot'
  | 'awaiting_record_screenshot';

export interface RechargeFlowState {
  stage: RechargeFlowStage;
  account_phone?: string;
  sender_number?: string;
  trx_id?: string;
  tx_screenshot_url?: string;
  tx_screenshot_hash?: string;
  home_screenshot_url?: string;
  home_screenshot_hash?: string;
  record_screenshot_url?: string;
  record_screenshot_hash?: string;
  updated_at?: string;
}

export const RECHARGE_MISSING_TRIGGER =
  /(?:রিচার্জ|টপ\s*-?\s*আপ|টাকা\s*পাঠ|recharge|top\s*-?\s*up|deposit|send\s*money).{0,60}(?:যোগ\s*(?:হয়|হয়|হোয়)?\s*(?:নাই|না|নি)|আসে\s*(?:নাই|না|নি)|পাই\s*(?:নাই|না|নি)|add\s*(?:hoy|hoi|hoye)?\s*(?:nai|na|ni)|jog\s*(?:hoy|hoi)?\s*(?:nai|na|ni)|ase\s*(?:nai|na|ni)|aseni|paini|মিসিং|missing|পেন্ডিং|pending|সমস্যা)|(?:যোগ\s*(?:হয়|হয়)\s*(?:নাই|নি)|jog\s*hoy\s*nai|add\s*hoy\s*nai).{0,40}(?:রিচার্জ|টপ\s*-?\s*আপ|recharge|top\s*-?\s*up|টাকা)/i;

const CANCEL_RECHARGE_FLOW_PATTERN = /^(?:বাতিল|cancel|বাদ দিন|বন্ধ করো|বন্ধ|stop|exit)$/i;

export function normalizeBdPhoneShared(raw: string): string | null {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (/^8801[3-9]\d{8}$/.test(digits)) return digits.slice(2);
  if (/^01[3-9]\d{8}$/.test(digits)) return digits;
  return null;
}

export function extractPhonesFromText(text: string): string[] {
  const cleaned = String(text || '').replace(/[\s\-+]/g, '');
  const matches = cleaned.match(/(?:88)?(01[3-9]\d{8})/g) || [];
  const unique: string[] = [];
  for (const m of matches) {
    const norm = normalizeBdPhoneShared(m);
    if (norm && !unique.includes(norm)) unique.push(norm);
  }
  return unique;
}

export function extractTrxIdFromText(text: string): string | null {
  const raw = String(text || '').trim();
  if (!raw) return null;

  // Prefer explicit TrxID labels first
  const labeled = raw.match(/(?:trx\s*id|trx|tx\s*id|ট্রানজেকশন\s*(?:আইডি)?|আইডি)\s*[:=\-#]?\s*([A-Za-z0-9]{4,32})/i);
  if (labeled && !/^01[3-9]\d{8}$/.test(labeled[1])) {
    return labeled[1].toUpperCase();
  }

  // Otherwise scan tokens that look like transaction IDs (alphanumeric >= 4 chars, not a BD mobile number or pure short label)
  const stripped = raw.replace(/(?:\+?88)?01[3-9][\d\s\-]{8,11}/g, ' ');
  const tokens = stripped.match(/\b[A-Za-z0-9]{4,32}\b/g) || [];
  const skipWords = new Set(['TRXID', 'BKASH', 'NAGAD', 'TOPUP', 'RECHARGE', 'FRUVELLA', 'HOME', 'PAGE', 'DONE', 'OKAY', 'HELP', 'PLEASE']);
  for (const tok of tokens) {
    const upper = tok.toUpperCase();
    if (skipWords.has(upper)) continue;
    if (/^01[3-9]\d{8}$/.test(upper)) continue;
    // Prefer tokens with at least one letter + digit, or length >= 6
    if ((/[A-Z]/.test(upper) && /\d/.test(upper)) || upper.length >= 6 || /^\d{4,12}$/.test(upper)) {
      return upper;
    }
  }
  return null;
}

export interface AdvanceRechargeInput {
  state: RechargeFlowState | null | undefined;
  isGuest: boolean;
  memberRegisteredPhone?: string | null;
  userMessage: string;
  media?: {
    mediaUrl?: string | null;
    mediaType?: string | null;
    imageHash?: string | null;
  } | null;
}

export interface AdvanceRechargeOutput {
  handled: boolean;
  nextState: RechargeFlowState;
  replyBn?: string;
  readyToVerify?: boolean;
  needsAgent?: boolean;
  topicKey?: string;
}

export function advanceRechargeFlow(input: AdvanceRechargeInput): AdvanceRechargeOutput {
  const cur: RechargeFlowState = input.state && input.state.stage ? { ...input.state } : { stage: 'idle' };
  const msg = String(input.userMessage || '').trim();
  const isImageAttached = Boolean(input.media?.mediaUrl && input.media?.mediaType === 'image');
  const imageHash = String(input.media?.imageHash || '').trim();
  const regPhone = input.memberRegisteredPhone ? normalizeBdPhoneShared(input.memberRegisteredPhone) : null;

  if (cur.stage !== 'idle' && CANCEL_RECHARGE_FLOW_PATTERN.test(msg)) {
    return {
      handled: true,
      nextState: { stage: 'idle', updated_at: new Date().toISOString() },
      replyBn: 'রিচার্জ যাচাই প্রক্রিয়া বাতিল করা হয়েছে। অন্য যেকোনো সহায়তার জন্য প্রশ্ন করতে পারেন।',
      topicKey: 'recharge_cancelled',
    };
  }

  const isTrigger = RECHARGE_MISSING_TRIGGER.test(msg);
  if (cur.stage === 'idle' && !isTrigger) {
    return { handled: false, nextState: cur };
  }

  // Starting or restarting recharge flow
  if (cur.stage === 'idle' || (isTrigger && !isImageAttached && cur.stage === 'awaiting_account_phone')) {
    if (input.isGuest || !regPhone) {
      return {
        handled: true,
        nextState: { stage: 'idle', updated_at: new Date().toISOString() },
        replyBn:
          'রিচার্জ সমস্যা সমাধানের জন্য অনুগ্রহ করে প্রথমে আপনার নিবন্ধিত অ্যাকাউন্টে লগইন করুন। লগইন ছাড়া বা সঠিক প্রমাণ ছাড়া কোনো অ্যাকাউন্ট সমাধান দেওয়া হয় না।',
        topicKey: 'recharge_login_required',
      };
    }

    const phones = extractPhonesFromText(msg);
    if (phones.length > 0) {
      const matchedAcct = phones.find((p) => p === regPhone);
      if (!matchedAcct) {
        return {
          handled: true,
          nextState: { stage: 'awaiting_account_phone', updated_at: new Date().toISOString() },
          replyBn:
            'প্রদত্ত মোবাইল নাম্বারটি আপনার লগইন করা অ্যাকাউন্টের সাথে মেলেনি। যাচাইয়ের জন্য আপনার নিজের FRUVELLA অ্যাকাউন্ট নাম্বারটি (01XXXXXXXXX) দিন।',
          topicKey: 'recharge_account_mismatch',
        };
      }
      return {
        handled: true,
        nextState: {
          stage: 'awaiting_sender_number',
          account_phone: matchedAcct,
          updated_at: new Date().toISOString(),
        },
        replyBn:
          '১/৫: আপনার অ্যাকাউন্ট যাচাই হয়েছে। যে বিকাশ বা নগদ নাম্বার থেকে টাকা পাঠিয়েছেন, সেই ১১ সংখ্যার নাম্বারটি লিখুন।',
        topicKey: 'recharge_step_sender',
      };
    }

    return {
      handled: true,
      nextState: { stage: 'awaiting_account_phone', updated_at: new Date().toISOString() },
      replyBn:
        'আপনার রিচার্জ সমস্যা সমাধানের জন্য প্রথমে আপনার নিজের FRUVELLA অ্যাকাউন্টের ১১ সংখ্যার মোবাইল নাম্বারটি লিখুন।',
      topicKey: 'recharge_step_account',
    };
  }

  if (input.isGuest || !regPhone) {
    return {
      handled: true,
      nextState: { stage: 'idle', updated_at: new Date().toISOString() },
      replyBn: 'রিচার্জ যাচাই সম্পন্ন করতে আপনার সদস্য অ্যাকাউন্টে লগইন থাকা প্রয়োজন।',
      topicKey: 'recharge_login_required',
    };
  }

  // Step 0: Account Phone Verification (Proof Rule 1)
  if (cur.stage === 'awaiting_account_phone') {
    const phones = extractPhonesFromText(msg);
    if (phones.length === 0) {
      return {
        handled: true,
        nextState: cur,
        replyBn: 'অনুগ্রহ করে আপনার FRUVELLA অ্যাকাউন্টের ১১ সংখ্যার মোবাইল নাম্বারটি (01XXXXXXXXX) লিখুন।',
        topicKey: 'recharge_step_account',
      };
    }
    if (!phones.includes(regPhone)) {
      return {
        handled: true,
        nextState: cur,
        replyBn:
          'এই নাম্বারটি আপনার বর্তমান অ্যাকাউন্টের সাথে মিলছে না। নিজের সঠিক অ্যাকাউন্ট নাম্বার ছাড়া সমাধান দেওয়া সম্ভব নয়।',
        topicKey: 'recharge_account_mismatch',
      };
    }
    const nextState: RechargeFlowState = {
      ...cur,
      account_phone: regPhone,
      stage: 'awaiting_sender_number',
      updated_at: new Date().toISOString(),
    };
    return {
      handled: true,
      nextState,
      replyBn:
        '১/৫: অ্যাকাউন্ট নাম্বার সঠিক হয়েছে। এবার আপনি যে নাম্বার থেকে টাকা পাঠিয়েছেন, সেই ১১ সংখ্যার নাম্বারটি লিখুন।',
      topicKey: 'recharge_step_sender',
    };
  }

  // Step 1/5: Sender Number
  if (cur.stage === 'awaiting_sender_number') {
    const phones = extractPhonesFromText(msg);
    if (phones.length === 0) {
      return {
        handled: true,
        nextState: cur,
        replyBn: '১/৫: অনুগ্রহ করে যে নাম্বার থেকে টাকা পাঠিয়েছেন, সেই ১১ সংখ্যার মোবাইল নাম্বারটি লিখুন।',
        topicKey: 'recharge_step_sender',
      };
    }
    const senderNum = phones[0];
    const maybeTrx = extractTrxIdFromText(msg);
    if (maybeTrx) {
      const nextState: RechargeFlowState = {
        ...cur,
        sender_number: senderNum,
        trx_id: maybeTrx,
        stage: 'awaiting_tx_screenshot',
        updated_at: new Date().toISOString(),
      };
      return {
        handled: true,
        nextState,
        replyBn:
          '৩/৫: প্রেরকের নাম্বার ও ট্রানজেকশন আইডি পাওয়া গেছে। এবার টাকা পাঠানোর লেনদেনের স্ক্রিনশটটি (ছবি) পাঠান।',
        topicKey: 'recharge_step_tx_img',
      };
    }
    const nextState: RechargeFlowState = {
      ...cur,
      sender_number: senderNum,
      stage: 'awaiting_trx_id',
      updated_at: new Date().toISOString(),
    };
    return {
      handled: true,
      nextState,
      replyBn: '২/৫: এবার আপনার লেনদেনের ট্রানজেকশন আইডি (TrxID) লিখুন।',
      topicKey: 'recharge_step_trx',
    };
  }

  // Step 2/5: Transaction ID
  if (cur.stage === 'awaiting_trx_id') {
    const trx = extractTrxIdFromText(msg);
    if (!trx || trx.length < 4) {
      return {
        handled: true,
        nextState: cur,
        replyBn: '২/৫: সঠিক ট্রানজেকশন আইডি (TrxID) লিখুন (কমপক্ষে ৪ অক্ষর)।',
        topicKey: 'recharge_step_trx',
      };
    }
    const nextState: RechargeFlowState = {
      ...cur,
      trx_id: trx,
      stage: 'awaiting_tx_screenshot',
      updated_at: new Date().toISOString(),
    };
    return {
      handled: true,
      nextState,
      replyBn: '৩/৫: এবার টাকা পাঠানোর লেনদেনের স্ক্রিনশট (ছবি) নিচের ছবি আইকনে চাপ দিয়ে পাঠান।',
      topicKey: 'recharge_step_tx_img',
    };
  }

  // Step 3/5: Transaction Screenshot
  if (cur.stage === 'awaiting_tx_screenshot') {
    if (!isImageAttached || !input.media?.mediaUrl) {
      return {
        handled: true,
        nextState: cur,
        replyBn: '৩/৫: অনুগ্রহ করে নিচের ছবি/ভিডিও আইকন থেকে টাকা পাঠানোর লেনদেনের স্ক্রিনশট (ছবি) পাঠান।',
        topicKey: 'recharge_step_tx_img',
      };
    }
    if (!imageHash) {
      return {
        handled: true,
        nextState: cur,
        replyBn: 'ছবিটি সঠিকভাবে যাচাই করা যায়নি। অনুগ্রহ করে লেনদেনের স্পষ্ট স্ক্রিনশট পুনরায় পাঠান।',
        topicKey: 'recharge_step_tx_img',
      };
    }
    const nextState: RechargeFlowState = {
      ...cur,
      tx_screenshot_url: input.media.mediaUrl,
      tx_screenshot_hash: imageHash,
      stage: 'awaiting_home_screenshot',
      updated_at: new Date().toISOString(),
    };
    return {
      handled: true,
      nextState,
      replyBn: '৪/৫: ধন্যবাদ। এবার FRUVELLA অ্যাপের হোম পেজের স্ক্রিনশটটি পাঠান।',
      topicKey: 'recharge_step_home_img',
    };
  }

  // Step 4/5: App Home Page Screenshot
  if (cur.stage === 'awaiting_home_screenshot') {
    if (!isImageAttached || !input.media?.mediaUrl) {
      return {
        handled: true,
        nextState: cur,
        replyBn: '৪/৫: অনুগ্রহ করে FRUVELLA অ্যাপের হোম পেজের স্ক্রিনশট (ছবি) পাঠান।',
        topicKey: 'recharge_step_home_img',
      };
    }
    if (!imageHash) {
      return {
        handled: true,
        nextState: cur,
        replyBn: 'ছবিটি যাচাই করা যায়নি। অনুগ্রহ করে অ্যাপের হোম পেজের স্ক্রিনশট পুনরায় পাঠান।',
        topicKey: 'recharge_step_home_img',
      };
    }
    if (cur.tx_screenshot_hash && imageHash === cur.tx_screenshot_hash) {
      return {
        handled: true,
        nextState: cur,
        replyBn:
          'এই স্ক্রিনশটটি লেনদেনের স্ক্রিনশটের সাথে এক—একই স্ক্রিনশট দ্বিতীয়বার গ্রহণযোগ্য নয়। অনুগ্রহ করে অ্যাপের হোম পেজের আলাদা স্ক্রিনশট পাঠান।',
        topicKey: 'recharge_duplicate_screenshot',
      };
    }
    const nextState: RechargeFlowState = {
      ...cur,
      home_screenshot_url: input.media.mediaUrl,
      home_screenshot_hash: imageHash,
      stage: 'awaiting_record_screenshot',
      updated_at: new Date().toISOString(),
    };
    return {
      handled: true,
      nextState,
      replyBn: '৫/৫: সবশেষে অ্যাপের রিচার্জ রেকর্ডের স্ক্রিনশটটি পাঠান।',
      topicKey: 'recharge_step_record_img',
    };
  }

  // Step 5/5: Recharge Record Screenshot
  if (cur.stage === 'awaiting_record_screenshot') {
    if (!isImageAttached || !input.media?.mediaUrl) {
      return {
        handled: true,
        nextState: cur,
        replyBn: '৫/৫: অনুগ্রহ করে অ্যাপের রিচার্জ রেকর্ডের স্ক্রিনশট (ছবি) পাঠান।',
        topicKey: 'recharge_step_record_img',
      };
    }
    if (!imageHash) {
      return {
        handled: true,
        nextState: cur,
        replyBn: 'ছবিটি যাচাই করা যায়নি। অনুগ্রহ করে রিচার্জ রেকর্ডের স্ক্রিনশট পুনরায় পাঠান।',
        topicKey: 'recharge_step_record_img',
      };
    }
    if (
      (cur.tx_screenshot_hash && imageHash === cur.tx_screenshot_hash) ||
      (cur.home_screenshot_hash && imageHash === cur.home_screenshot_hash)
    ) {
      return {
        handled: true,
        nextState: cur,
        replyBn:
          'একই স্ক্রিনশট পুনরায় দেওয়া যাবে না। অনুগ্রহ করে অ্যাপের রিচার্জ রেকর্ডের আসল স্ক্রিনশট পাঠান।',
        topicKey: 'recharge_duplicate_screenshot',
      };
    }
    const finalState: RechargeFlowState = {
      ...cur,
      record_screenshot_url: input.media.mediaUrl,
      record_screenshot_hash: imageHash,
      updated_at: new Date().toISOString(),
    };
    return {
      handled: true,
      nextState: finalState,
      readyToVerify: true,
      topicKey: 'recharge_verify_ready',
    };
  }

  return { handled: false, nextState: cur };
}
