export interface AdminDebitNoticeInput {
  walletType: 'wallet_balance' | 'topup_wallet_balance';
  amount: number;
  beforeBalance: number;
  afterBalance: number;
  now?: Date;
}

export interface AdminDebitNoticeOutput {
  titleBn: string;
  bodyBn: string;
  walletLabel: 'টপআপ' | 'ওয়ালেট';
  dateTimeBn: string;
  amountFormatted: string;
  beforeFormatted: string;
  afterFormatted: string;
}

export const ADMIN_DEBIT_NOTICE_TITLE_BN = 'ব্যালেন্স থেকে টাকা কাটা হয়েছে';

export function formatDebitAmountBn(val: number): string {
  const num = Math.max(0, Math.round((Number(val) || 0) * 100) / 100);
  if (Number.isInteger(num)) return String(num);
  return num.toFixed(2).replace(/\.?0+$/, '');
}

export function formatDebitDateTimeBn(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('bn-BD', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  } catch {
    return date.toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' });
  }
}

export function buildAdminDebitNotice(input: AdminDebitNoticeInput): AdminDebitNoticeOutput {
  const walletLabel: 'টপআপ' | 'ওয়ালেট' =
    input.walletType === 'topup_wallet_balance' ? 'টপআপ' : 'ওয়ালেট';
  const amountFormatted = formatDebitAmountBn(input.amount);
  const beforeFormatted = formatDebitAmountBn(input.beforeBalance);
  const afterFormatted = formatDebitAmountBn(input.afterBalance);
  const dateTimeBn = formatDebitDateTimeBn(input.now || new Date());

  const bodyBn = `প্রিয় সদস্য,
আপনার অ্যাকাউন্টের হিসাব যাচাই করার সময় দেখা গেছে, আপনার ${walletLabel} ব্যালেন্সে অতিরিক্ত ৳${amountFormatted} যোগ হয়েছিল, যা আপনার পাওনা ছিল না। তাই অ্যাডমিন আপনার ব্যালেন্স থেকে ৳${amountFormatted} কেটে হিসাব ঠিক করে দিয়েছেন।
তারিখ ও সময়: ${dateTimeBn}
কাটার আগে ব্যালেন্স: ৳${beforeFormatted}
কাটার পরে ব্যালেন্স: ৳${afterFormatted}

এই কাটা টাকার বিবরণ আপনার লেনদেনের হিস্ট্রিতেও পাবেন।
আপনার যদি মনে হয় এটা ভুল হয়েছে, তাহলে গ্রাহক সেবায় মেসেজ দিন। আমরা আপনার অ্যাকাউন্ট আবার যাচাই করে জানাব।
আমাদের সাথে থাকার জন্য ধন্যবাদ।`;

  return {
    titleBn: ADMIN_DEBIT_NOTICE_TITLE_BN,
    bodyBn,
    walletLabel,
    dateTimeBn,
    amountFormatted,
    beforeFormatted,
    afterFormatted,
  };
}
