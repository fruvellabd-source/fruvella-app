import { createRoot } from 'react-dom/client';
import AdminApp from './AdminApp.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { initLiveVersionSync } from './lib/liveVersionSync.ts';
import './index.css';

initLiveVersionSync();

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <AdminApp />
  </ErrorBoundary>
);
