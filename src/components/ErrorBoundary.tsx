import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'অপ্রত্যাশিত ত্রুটি ঘটেছে।',
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('FRUVELLA ErrorBoundary caught:', error, errorInfo);
  }

  handleClearCacheAndRestart = async () => {
    try {
      const keysToRemove = [
        'fruvella_customer_token',
        'fruvella_admin_token',
        'fruvella_agent_token',
        'fruvella_guest_support_id',
        'fruvella_api_base_url',
      ];
      for (const k of keysToRemove) {
        window.localStorage.removeItem(k);
      }
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith('fruvella_support_cache_')) {
          window.localStorage.removeItem(key);
        }
      }
      window.sessionStorage.clear();
      if ('caches' in window) {
        const names = await window.caches.keys();
        await Promise.all(names.map((n) => window.caches.delete(n)));
      }
    } catch {
      // ignore
    }
    window.location.href = window.location.pathname;
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-100 flex items-center justify-center p-5">
          <div className="max-w-sm w-full bg-white rounded-3xl shadow-xl border border-rose-200 p-6 text-center space-y-4">
            <h2 className="text-lg font-extrabold text-[#C8102E]">সিস্টেম পুনরুদ্ধার প্রয়োজন</h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              আপনার সদস্য অ্যাকাউন্ট নিরাপদ আছে। অনুগ্রহ করে পেজটি রিলোড করে আবার চেষ্টা করুন।
            </p>
            <div className="space-y-2 pt-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="w-full py-3 rounded-full bg-[#C8102E] text-white font-bold text-sm shadow hover:bg-rose-700 transition-colors"
              >
                পুনরায় চালু করুন
              </button>
              <button
                type="button"
                onClick={this.handleClearCacheAndRestart}
                className="w-full py-2.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs transition-colors"
              >
                ক্যাশ তথ্য মুছে নতুন করে শুরু করুন
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
