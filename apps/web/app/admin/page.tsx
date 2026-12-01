'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import ProtectedRoute from '@/src/components/auth/ProtectedRoute';
import { useTheme } from '@/src/contexts/ThemeContext';
import { useAdminRole } from '@/src/hooks/useAdminRole';
import { resolveAdminLandingAction } from '@/src/lib/admin-landing';
import { PRODUCT_VIEWER_PAGES } from '@/src/lib/product-viewer-pages';

export default function AdminLandingPage() {
  const { theme } = useTheme();
  const router = useRouter();
  const { role, loading, error } = useAdminRole();

  const action = loading ? 'loading' : resolveAdminLandingAction(role, Boolean(error));

  useEffect(() => {
    if (action === 'redirect_dashboard') router.replace('/admin/dashboard');
    if (action === 'redirect_home') router.replace('/');
  }, [action, router]);

  const mutedText = theme === 'dark' ? 'text-gray-400' : 'text-gray-500';
  const headingText = theme === 'dark' ? 'text-white' : 'text-gray-900';
  const cardClass = `block rounded-xl border p-4 transition-opacity hover:opacity-80 ${
    theme === 'dark' ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'
  }`;

  return (
    <ProtectedRoute>
      <div className="max-w-3xl mx-auto p-6 space-y-6">
        <div>
          <h1 className={`text-2xl font-bold ${headingText}`}>Product dashboard</h1>
          <p className={`text-sm mt-1 ${mutedText}`}>Read-only pages you have access to.</p>
        </div>

        {action === 'show_product_pages' ? (
          <div className="space-y-3">
            {PRODUCT_VIEWER_PAGES.map((p) => (
              <a key={p.href} href={p.href} className={cardClass}>
                <p className={`font-semibold ${headingText}`}>{p.label}</p>
                <p className={`text-sm mt-1 ${mutedText}`}>{p.description}</p>
              </a>
            ))}
          </div>
        ) : (
          <p className={mutedText}>{action === 'loading' ? 'Loading…' : 'Redirecting…'}</p>
        )}
      </div>
    </ProtectedRoute>
  );
}
