'use client';

import Link from 'next/link';
import React, { useEffect, useState } from 'react';
import { BarChart3, Lock } from 'lucide-react';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';

type AnalyticsPayload = {
  notifications_sent: number;
  notifications_opened: number;
  event_page_views: number;
  bookmarks_count: number;
  shares_link_count: number;
  shares_card_count: number;
  ticket_sales_count: number;
  ticket_sales_revenue: number;
  ticket_sales_by_currency?: SalesByCurrency[];
  open_rate_percent: number;
  notification_to_view_rate_percent: number;
  page_to_purchase_rate_percent: number;
  shares_total: number;
  views_by_city: Record<string, number> | null;
  views_by_genre_match: Record<string, number> | null;
  peak_view_hour: number | null;
  notification_open_rate: number | null;
};

type EventAnalyticsPanelProps = {
  eventId: string;
  tier: 'free' | 'premium' | 'unlimited';
  compact?: boolean;
};

function MetricCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 p-4 min-w-0">
      <div className="text-xs text-gray-400 mb-1 break-words">{label}</div>
      <div className="text-xl font-semibold text-white">{value}</div>
    </div>
  );
}

type SalesByCurrency = { currency: string; paid: number; organiser: number };

const money = ({ currency, amount }: { currency: string; amount: number }) =>
  Number(amount).toLocaleString('en-GB', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' });

/** One line: label on the left, number on the right. Long labels wrap instead of spilling out. */
function MetricRow({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <div className="min-w-0">
        <div className="text-sm text-gray-200 break-words">{label}</div>
        {sub ? <div className="text-xs text-gray-400 mt-0.5 break-words">{sub}</div> : null}
      </div>
      <div className="shrink-0 text-right text-base font-semibold text-white tabular-nums">{value}</div>
    </div>
  );
}

function MetricGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-purple-300/80 mb-1">{title}</div>
      <div className="divide-y divide-white/5">{children}</div>
    </div>
  );
}

export function EventAnalyticsPanel({ eventId, tier, compact = false }: EventAnalyticsPanelProps) {
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchWithSupabaseAuth(`/api/events/${eventId}/analytics`);
        const json = await res.json();
        if (!cancelled && res.ok) setData(json.data);
      } catch {
        /* ignore */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  if (tier === 'free') {
    return (
      <div className="rounded-xl border border-purple-500/30 bg-purple-950/30 p-6 text-center">
        <Lock className="mx-auto mb-3 text-purple-300" size={28} />
        <h3 className="text-lg font-semibold text-white mb-2">See how your event is performing</h3>
        <p className="text-sm text-gray-300 mb-4 max-w-md mx-auto">
          Reach, ticket sales, notification opens and more. Available on Premium and Unlimited.
        </p>
        <Link href="/pricing" className="btn-primary inline-flex items-center gap-2">
          Access Premium
        </Link>
      </div>
    );
  }

  // Quiet placeholder of the same size, so nothing jumps and there is no spinner.
  if (loading) {
    return <div className="rounded-xl border border-white/10 bg-white/5 h-64 animate-pulse" aria-label="Loading event performance" />;
  }

  const d: AnalyticsPayload = data ?? {
    notifications_sent: 0,
    notifications_opened: 0,
    event_page_views: 0,
    bookmarks_count: 0,
    shares_link_count: 0,
    shares_card_count: 0,
    ticket_sales_count: 0,
    ticket_sales_revenue: 0,
    open_rate_percent: 0,
    notification_to_view_rate_percent: 0,
    page_to_purchase_rate_percent: 0,
    shares_total: 0,
    views_by_city: null,
    views_by_genre_match: null,
    peak_view_hour: null,
    notification_open_rate: null,
  };

  return (
    <div className={compact ? 'space-y-4' : 'space-y-6'}>
      <div className="flex items-center gap-2 text-pink-400">
        <BarChart3 size={20} />
        <h3 className="font-semibold text-white">Event performance</h3>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/5 p-4 space-y-4">
        <MetricGroup title="Reach">
          <MetricRow label="Notifications sent" value={d.notifications_sent} />
          <MetricRow label="Notifications opened" value={d.notifications_opened} sub={`${d.open_rate_percent}% open rate`} />
          <MetricRow label="Page views" value={d.event_page_views} />
        </MetricGroup>
        <MetricGroup title="Engagement">
          <MetricRow label="Bookmarks" value={d.bookmarks_count} />
          <MetricRow label="Shares" value={d.shares_total} sub={`${d.shares_link_count} by link · ${d.shares_card_count} by card`} />
        </MetricGroup>
        <MetricGroup title="Ticket sales">
          <MetricRow label="Tickets sold" value={d.ticket_sales_count} sub="Refunded tickets are not counted" />
          {(d.ticket_sales_by_currency ?? []).map((s) => (
            <React.Fragment key={s.currency}>
              <MetricRow label="Paid by buyers" value={money({ currency: s.currency, amount: s.paid })} />
              <MetricRow label="Your share" value={money({ currency: s.currency, amount: s.organiser })} sub="After the platform fee" />
            </React.Fragment>
          ))}
        </MetricGroup>
      </div>

      {tier === 'unlimited' && (
        <div className="space-y-4 border-t border-white/10 pt-4">
          <h4 className="text-sm font-semibold text-purple-200">Advanced insights</h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <MetricCard label="Notification → page view" value={`${d.notification_to_view_rate_percent}%`} />
            <MetricCard label="Page → purchase" value={`${d.page_to_purchase_rate_percent}%`} />
            {d.peak_view_hour != null && (
              <MetricCard label="Peak view hour" value={`${d.peak_view_hour}:00`} />
            )}
          </div>

          {d.views_by_city && Object.keys(d.views_by_city).length > 0 && (
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <p className="text-xs uppercase text-gray-400 mb-2">Views by city</p>
              <ul className="space-y-1 text-sm text-gray-200">
                {Object.entries(d.views_by_city).map(([city, count]) => (
                  <li key={city} className="flex justify-between">
                    <span>{city}</span>
                    <span>{count}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {d.views_by_genre_match && Object.keys(d.views_by_genre_match).length > 0 && (
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <p className="text-xs uppercase text-gray-400 mb-2">Views by genre match</p>
              <ul className="space-y-1 text-sm text-gray-200">
                {Object.entries(d.views_by_genre_match).map(([genre, count]) => (
                  <li key={genre} className="flex justify-between">
                    <span>{genre}</span>
                    <span>{count}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
