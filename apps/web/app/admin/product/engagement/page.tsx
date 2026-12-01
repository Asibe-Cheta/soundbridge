'use client';

import React, { useEffect, useState } from 'react';
import ProtectedRoute from '@/src/components/auth/ProtectedRoute';
import { useTheme } from '@/src/contexts/ThemeContext';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';

type DayCount = { date: string; count: number };

type FunnelStage = { key: string; label: string; count: number };

type OnboardingFunnel = {
  totalProfiles: number;
  completed: number;
  completedSharePercent: number;
  notCompleted: number;
  hiddenMobileCompletions: number;
  stages: FunnelStage[];
  unmapped: { value: string; count: number }[];
};

type EngagementPayload = {
  success: true;
  uploadsPerDay: DayCount[];
  creatorsUploaded: number;
  totalCreators: number;
  followsPerDay: DayCount[];
  listensPerDay: DayCount[];
  ticketCheckInsPerDay: DayCount[];
  completedTipsPerDay: DayCount[];
  activeUsersLast28Days: number;
  onboardingFunnel: OnboardingFunnel;
};

type WebVisitsPayload = {
  period: string;
  webVisits:
    | { enabled: false; reason: string }
    | {
        enabled: true;
        topPages: { path: string; views: number }[];
        topSources: { source: string; sessions: number }[];
        topCountries: { country: string; users: number }[];
        devices: { device: string; users: number }[];
      };
};

function useJson<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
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

export default function AdminProductEngagementPage() {
  const { theme } = useTheme();
  const engagement = useJson<EngagementPayload>('/api/admin/product/engagement');
  const webVisits = useJson<WebVisitsPayload>('/api/admin/product/web-visits');

  const sectionClass = `rounded-xl border ${theme === 'dark' ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'} p-6`;
  const headingText = theme === 'dark' ? 'text-white' : 'text-gray-900';
  const mutedText = theme === 'dark' ? 'text-gray-400' : 'text-gray-500';

  return (
    <ProtectedRoute>
      <div className="max-w-5xl mx-auto p-6 space-y-6">
        <div>
          <h1 className={`text-2xl font-bold ${headingText}`}>Engagement</h1>
          <p className={`text-sm mt-1 ${mutedText}`}>
            Aggregate counts only -- no amounts, messages or user identities.
          </p>
        </div>

        <div className={sectionClass}>
          <h2 className={`text-base font-semibold mb-4 ${headingText}`}>Last 30 days</h2>
          {engagement.loading ? (
            <p className={mutedText}>Loading…</p>
          ) : engagement.error ? (
            <p className="text-red-400">Error: {engagement.error}</p>
          ) : engagement.data ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <StatCard
                  theme={theme}
                  label="Creators who have uploaded"
                  value={`${engagement.data.creatorsUploaded} / ${engagement.data.totalCreators}`}
                />
                <StatCard theme={theme} label="Active users (28 days)" value={engagement.data.activeUsersLast28Days} />
                <StatCard
                  theme={theme}
                  label="Uploads (30d)"
                  value={engagement.data.uploadsPerDay.reduce((s, d) => s + d.count, 0)}
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <DaySeries theme={theme} title="Uploads per day" rows={engagement.data.uploadsPerDay} />
                <DaySeries theme={theme} title="Follows per day" rows={engagement.data.followsPerDay} />
                <DaySeries theme={theme} title="Listens per day" rows={engagement.data.listensPerDay} />
                <DaySeries theme={theme} title="Ticket check-ins per day" rows={engagement.data.ticketCheckInsPerDay} />
                <DaySeries theme={theme} title="Completed tips (count) per day" rows={engagement.data.completedTipsPerDay} />
              </div>
            </>
          ) : null}
        </div>

        <div className={sectionClass}>
          <h2 className={`text-base font-semibold mb-4 ${headingText}`}>Onboarding funnel</h2>
          <p className={`text-xs mb-4 ${mutedText}`}>
            "Completed" counts onboarding_completed = true OR onboarding_step = 'completed' -- mobile never writes
            the literal 'completed' step value, only the boolean, so the step column alone used to undercount it.
            "Role / user-type selection" is also the column's default value for every new signup, so that bucket
            means never advanced past the default, not necessarily a drop-off there specifically. Web and mobile
            step names that mean the same thing are folded together; any step name matching neither current app is
            listed separately below as unmapped/legacy.
          </p>
          {engagement.loading ? (
            <p className={mutedText}>Loading…</p>
          ) : engagement.error ? (
            <p className="text-red-400">Error: {engagement.error}</p>
          ) : engagement.data ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
                <StatCard theme={theme} label="Total profiles" value={engagement.data.onboardingFunnel.totalProfiles} />
                <StatCard theme={theme} label="Completed" value={engagement.data.onboardingFunnel.completed} />
                <StatCard
                  theme={theme}
                  label="Completed share"
                  value={`${engagement.data.onboardingFunnel.completedSharePercent}%`}
                />
                <StatCard
                  theme={theme}
                  label="Hidden completions (flag true, step ≠ 'completed')"
                  value={engagement.data.onboardingFunnel.hiddenMobileCompletions}
                />
              </div>
              <FunnelBars theme={theme} stages={engagement.data.onboardingFunnel.stages} />
              {engagement.data.onboardingFunnel.unmapped.length > 0 && (
                <div className="mt-6">
                  <p className={`text-xs font-medium uppercase tracking-wide mb-2 ${mutedText}`}>
                    Unmapped / legacy step names
                  </p>
                  <SimpleList
                    theme={theme}
                    title=""
                    rows={engagement.data.onboardingFunnel.unmapped.map((u) => ({ label: u.value, value: u.count }))}
                  />
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className={sectionClass}>
          <h2 className={`text-base font-semibold mb-4 ${headingText}`}>Web page visits</h2>
          {webVisits.loading ? (
            <p className={mutedText}>Loading…</p>
          ) : webVisits.error ? (
            <p className="text-red-400">Error: {webVisits.error}</p>
          ) : webVisits.data && webVisits.data.webVisits.enabled ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <SimpleList
                theme={theme}
                title="Top pages"
                rows={webVisits.data.webVisits.topPages.map((p) => ({ label: p.path, value: p.views }))}
              />
              <SimpleList
                theme={theme}
                title="Top sources"
                rows={webVisits.data.webVisits.topSources.map((s) => ({ label: s.source, value: s.sessions }))}
              />
              <SimpleList
                theme={theme}
                title="Top countries"
                rows={webVisits.data.webVisits.topCountries.map((c) => ({ label: c.country, value: c.users }))}
              />
              <SimpleList
                theme={theme}
                title="Devices"
                rows={webVisits.data.webVisits.devices.map((d) => ({ label: d.device, value: d.users }))}
              />
            </div>
          ) : (
            <p className={mutedText}>
              {webVisits.data && !webVisits.data.webVisits.enabled ? webVisits.data.webVisits.reason : 'Not available.'}
            </p>
          )}
        </div>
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

function DaySeries({ theme, title, rows }: { theme: string; title: string; rows: DayCount[] }) {
  const headingText = theme === 'dark' ? 'text-white' : 'text-gray-900';
  const mutedText = theme === 'dark' ? 'text-gray-400' : 'text-gray-500';
  const cellText = theme === 'dark' ? 'text-gray-200' : 'text-gray-800';
  const borderColor = theme === 'dark' ? 'border-gray-700' : 'border-gray-200';

  return (
    <div>
      <h3 className={`text-sm font-semibold mb-2 ${headingText}`}>{title}</h3>
      {rows.length === 0 ? (
        <p className={`text-sm ${mutedText}`}>No data yet.</p>
      ) : (
        <table className="w-full text-sm">
          <tbody>
            {rows.slice(-14).map((row) => (
              <tr key={row.date} className={`border-b ${borderColor}`}>
                <td className={`py-1 ${cellText}`}>{row.date}</td>
                <td className={`py-1 text-right ${cellText}`}>{row.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function FunnelBars({ theme, stages }: { theme: string; stages: FunnelStage[] }) {
  const rowText = theme === 'dark' ? 'text-gray-200' : 'text-gray-800';
  const barTrack = theme === 'dark' ? 'bg-gray-700' : 'bg-gray-100';
  const max = stages.reduce((m, s) => Math.max(m, s.count), 0);

  return (
    <div className="space-y-2">
      {stages.map((stage) => (
        <div key={stage.key} className="flex items-center gap-3">
          <span className={`w-80 shrink-0 text-sm ${rowText}`}>{stage.label}</span>
          <div className={`flex-1 h-2 rounded-full overflow-hidden ${barTrack}`}>
            <div
              className="h-full rounded-full bg-gradient-to-r from-primary-red to-accent-pink"
              style={{ width: `${max > 0 ? (stage.count / max) * 100 : 0}%` }}
            />
          </div>
          <span className={`w-14 text-right text-sm font-medium ${rowText}`}>{stage.count}</span>
        </div>
      ))}
    </div>
  );
}

function SimpleList({
  theme,
  title,
  rows,
}: {
  theme: string;
  title: string;
  rows: { label: string; value: number }[];
}) {
  const headingText = theme === 'dark' ? 'text-white' : 'text-gray-900';
  const mutedText = theme === 'dark' ? 'text-gray-400' : 'text-gray-500';
  const cellText = theme === 'dark' ? 'text-gray-200' : 'text-gray-800';
  const borderColor = theme === 'dark' ? 'border-gray-700' : 'border-gray-200';

  return (
    <div>
      {title && <h3 className={`text-sm font-semibold mb-2 ${headingText}`}>{title}</h3>}
      {rows.length === 0 ? (
        <p className={`text-sm ${mutedText}`}>No data yet.</p>
      ) : (
        <table className="w-full text-sm">
          <tbody>
            {rows.slice(0, 10).map((row, i) => (
              <tr key={`${row.label}-${i}`} className={`border-b ${borderColor}`}>
                <td className={`py-1 ${cellText}`}>{row.label}</td>
                <td className={`py-1 text-right ${cellText}`}>{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
