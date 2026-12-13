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

  componentDidCatch(error: Error) {
    console.error('FRUVELLA ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-100 flex items-center justify-center p-5">
          <div className="max-w-sm w-full bg-white rounded-3xl shadow-xl border border-rose-200 p-6 text-center space-y-4">
            <h2 className="text-lg font-extrabold text-[#C8102E]">সিস্টেম পুনরুদ্ধার প্রয়োজন</h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              আপনার সদস্য অ্যাকাউন্ট নিরাপদ আছে। অনুগ্রহ করে পেজটি রিলোড করে আবার চেষ্টা করুন।
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-3 rounded-full bg-[#C8102E] text-white font-bold text-sm"
            >
              পুনরায় চালু করুন
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
