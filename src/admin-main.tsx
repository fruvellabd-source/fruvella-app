import { createRoot } from 'react-dom/client';
import AdminApp from './AdminApp.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { initPwaInstallCapture } from './hooks/usePWAInstall.ts';
import { initLiveVersionSync } from './lib/liveVersionSync.ts';
import './index.css';

initPwaInstallCapture();
initLiveVersionSync({ swPath: '/admin-sw.js', swScope: '/admin' });

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <AdminApp />
  </ErrorBoundary>
);
