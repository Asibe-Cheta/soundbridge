'use client';

import React, { useEffect, useState } from 'react';
import ProtectedRoute from '@/src/components/auth/ProtectedRoute';
import { useTheme } from '@/src/contexts/ThemeContext';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';

// Confirmed 2026-12-01: app_session_log has 29,277 rows (2026-06-01 to
// today) and admin_retention_metrics() returns real, non-zero cohorts
// (D1 19.4%, D7 13.4%, D30 8.8% -- see chat). Safe to show.
const SHOW_RETENTION = true;

type GrowthTrendPayload = {
  series: { date: string; cumulative: number; new_today: number }[];
  stats: { totalToday: number; thisMonth: number; dailyAverage: number };
};

type CountryDistributionPayload = {
  success: true;
  totalProfiles: number;
  withCountry: number;
  withoutCountry: number;
  breakdown: { country: string; count: number; percent: number }[];
};

type SignupsByWeekPayload = {
  byInstitution: { institution: string; week: string; count: number }[];
  byPartnerLink: { referralCode: string; week: string; count: number }[];
};

type RetentionPayload = {
  windows: { window_days: number; cohort_size: number; retained_count: number; retention_rate: number }[];
};

function useJson<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(url));

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchWithSupabaseAuth(url);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
        if (!cancelled) setData(json as T);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);

  return { data, error, loading };
}

export default function AdminGrowthRetentionPage() {
  const { theme } = useTheme();
  const growth = useJson<GrowthTrendPayload>('/api/admin/user-growth-trend');
  const country = useJson<CountryDistributionPayload>('/api/admin/users/country-distribution');
  const signups = useJson<SignupsByWeekPayload>('/api/admin/partners/signups-by-week');
  const retention = useJson<RetentionPayload>(
    SHOW_RETENTION ? '/api/admin/retention' : '',
  );

  const sectionClass = `rounded-xl border ${theme === 'dark' ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'} p-6`;
  const headingText = theme === 'dark' ? 'text-white' : 'text-gray-900';
  const mutedText = theme === 'dark' ? 'text-gray-400' : 'text-gray-500';
  const cellText = theme === 'dark' ? 'text-gray-200' : 'text-gray-800';
  const borderColor = theme === 'dark' ? 'border-gray-700' : 'border-gray-200';

  return (
    <ProtectedRoute>
      <div className="max-w-5xl mx-auto p-6 space-y-6">
        <div>
          <h1 className={`text-2xl font-bold ${headingText}`}>Growth &amp; retention</h1>
          <p className={`text-sm mt-1 ${mutedText}`}>Sign-ups, where they came from, and who comes back.</p>
        </div>

        <div className={sectionClass}>
          <h2 className={`text-base font-semibold mb-4 ${headingText}`}>User growth</h2>
          {growth.loading ? (
            <p className={mutedText}>Loading…</p>
          ) : growth.error ? (
            <p className="text-red-400">Error: {growth.error}</p>
          ) : growth.data ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <StatCard theme={theme} label="Total sign-ups" value={growth.data.stats.totalToday} />
                <StatCard theme={theme} label="This month" value={growth.data.stats.thisMonth} />
                <StatCard theme={theme} label="Daily average" value={growth.data.stats.dailyAverage} />
              </div>
              <DayTable theme={theme} rows={growth.data.series.slice(-30)} valueLabel="New sign-ups" valueKey="new_today" />
            </>
          ) : null}
        </div>

        <div className={sectionClass}>
          <h2 className={`text-base font-semibold mb-4 ${headingText}`}>By country</h2>
          {country.loading ? (
            <p className={mutedText}>Loading…</p>
          ) : country.error ? (
            <p className="text-red-400">Error: {country.error}</p>
          ) : country.data ? (
            <table className="w-full text-sm">
              <thead>
                <tr className={`text-left border-b ${borderColor}`}>
                  <th className={`py-2 font-medium uppercase text-xs tracking-wide ${mutedText}`}>Country</th>
                  <th className={`py-2 font-medium uppercase text-xs tracking-wide ${mutedText}`}>Users</th>
                  <th className={`py-2 font-medium uppercase text-xs tracking-wide ${mutedText}`}>% of known</th>
                </tr>
              </thead>
              <tbody>
                {country.data.breakdown.slice(0, 20).map((row) => (
                  <tr key={row.country} className={`border-b ${borderColor}`}>
                    <td className={`py-2 ${cellText}`}>{row.country}</td>
                    <td className={`py-2 ${cellText}`}>{row.count}</td>
                    <td className={`py-2 ${cellText}`}>{row.percent}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>

        <div className={sectionClass}>
          <h2 className={`text-base font-semibold mb-4 ${headingText}`}>Sign-ups by partner link (by week)</h2>
          {signups.loading ? (
            <p className={mutedText}>Loading…</p>
          ) : signups.error ? (
            <p className="text-red-400">Error: {signups.error}</p>
          ) : signups.data ? (
            <>
              <p className={`text-xs font-medium uppercase tracking-wide mb-2 ${mutedText}`}>By partner referral code</p>
              <WeekTable theme={theme} rows={signups.data.byPartnerLink} labelKey="referralCode" />
              <p className={`text-xs font-medium uppercase tracking-wide mt-6 mb-2 ${mutedText}`}>By institution</p>
              <WeekTable theme={theme} rows={signups.data.byInstitution} labelKey="institution" />
            </>
          ) : null}
        </div>

        {SHOW_RETENTION && (
          <div className={sectionClass}>
            <h2 className={`text-base font-semibold mb-4 ${headingText}`}>Retention (D1 / D7 / D30)</h2>
            {retention.loading ? (
              <p className={mutedText}>Loading…</p>
            ) : retention.error ? (
              <p className="text-red-400">Error: {retention.error}</p>
            ) : retention.data ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {retention.data.windows.map((w) => (
                  <StatCard
                    key={w.window_days}
                    theme={theme}
                    label={`D${w.window_days} (${w.cohort_size} eligible)`}
                    value={`${w.retention_rate}%`}
                  />
                ))}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </ProtectedRoute>
  );
}

function StatCard({ theme, label, value }: { theme: string; label: string; value: number | string }) {
  return (
    <div className={`rounded-xl border p-4 ${theme === 'dark' ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'}`}>
      <p className={`text-xs font-medium uppercase tracking-wide ${theme === 'dark' ? 'text-gray-400' : 'text-gray-500'}`}>
        {label}
      </p>
      <p className={`text-2xl font-semibold mt-2 ${theme === 'dark' ? 'text-white' : 'text-gray-900'}`}>{value}</p>
    </div>
  );
}

function DayTable({
  theme,
  rows,
  valueLabel,
  valueKey,
}: {
  theme: string;
  rows: Record<string, any>[];
  valueLabel: string;
  valueKey: string;
}) {
  const cellText = theme === 'dark' ? 'text-gray-200' : 'text-gray-800';
  const headText = theme === 'dark' ? 'text-gray-400' : 'text-gray-500';
  const borderColor = theme === 'dark' ? 'border-gray-700' : 'border-gray-200';

  if (rows.length === 0) {
    return <p className={theme === 'dark' ? 'text-gray-500 text-sm' : 'text-gray-400 text-sm'}>No data yet.</p>;
  }

  return (
    <table className="w-full text-sm">
      <thead>
        <tr className={`text-left border-b ${borderColor}`}>
          <th className={`py-2 font-medium uppercase text-xs tracking-wide ${headText}`}>Date</th>
          <th className={`py-2 font-medium uppercase text-xs tracking-wide ${headText}`}>{valueLabel}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.date} className={`border-b ${borderColor}`}>
            <td className={`py-2 ${cellText}`}>{row.date}</td>
            <td className={`py-2 ${cellText}`}>{row[valueKey]}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function WeekTable({
  theme,
  rows,
  labelKey,
}: {
  theme: string;
  rows: { week: string; count: number; [key: string]: any }[];
  labelKey: string;
}) {
  const cellText = theme === 'dark' ? 'text-gray-200' : 'text-gray-800';
  const headText = theme === 'dark' ? 'text-gray-400' : 'text-gray-500';
  const borderColor = theme === 'dark' ? 'border-gray-700' : 'border-gray-200';

  if (rows.length === 0) {
    return <p className={theme === 'dark' ? 'text-gray-500 text-sm' : 'text-gray-400 text-sm'}>No data yet.</p>;
  }

  return (
    <table className="w-full text-sm">
      <thead>
        <tr className={`text-left border-b ${borderColor}`}>
          <th className={`py-2 font-medium uppercase text-xs tracking-wide ${headText}`}>Week of</th>
          <th className={`py-2 font-medium uppercase text-xs tracking-wide ${headText}`}>Source</th>
          <th className={`py-2 font-medium uppercase text-xs tracking-wide ${headText}`}>Sign-ups</th>
        </tr>
      </thead>
      <tbody>
        {rows.slice(0, 30).map((row, i) => (
          <tr key={`${row.week}-${row[labelKey]}-${i}`} className={`border-b ${borderColor}`}>
            <td className={`py-2 ${cellText}`}>{row.week}</td>
            <td className={`py-2 ${cellText}`}>{row[labelKey]}</td>
            <td className={`py-2 ${cellText}`}>{row.count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
