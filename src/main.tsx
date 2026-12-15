import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { initPwaInstallCapture } from './hooks/usePWAInstall.ts';
import { initLiveVersionSync } from './lib/liveVersionSync.ts';
import './index.css';

initPwaInstallCapture();
initLiveVersionSync();

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
