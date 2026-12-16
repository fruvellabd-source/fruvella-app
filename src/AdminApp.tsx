import React, { useEffect } from 'react';
import { apiFetch } from './api.ts';
import { AdminPortal } from './components/AdminPortal.tsx';
import { setBrandLogoUrl } from './components/FruitVisual.tsx';

export default function AdminApp() {
  useEffect(() => {
    let active = true;
    apiFetch<{ settings?: Record<string, string> }>('/api/config/live', {}, null)
      .then((cfg) => {
        if (active && cfg.settings) {
          setBrandLogoUrl(cfg.settings.custom_logo_url || '');
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return (
    <AdminPortal
      standalone
      onBackToCustomer={() => {
        window.location.assign('/');
      }}
    />
  );
}
