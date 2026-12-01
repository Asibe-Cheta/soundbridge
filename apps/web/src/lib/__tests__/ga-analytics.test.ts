import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePeriod, pickWebVisitsFields, type GaData } from '../ga-analytics';

test('parsePeriod maps known periods to GA date range strings', () => {
  assert.deepEqual(parsePeriod('7d'), { startDate: '7daysAgo', endDate: 'today' });
  assert.deepEqual(parsePeriod('90d'), { startDate: '90daysAgo', endDate: 'today' });
  assert.deepEqual(parsePeriod('1y'), { startDate: '365daysAgo', endDate: 'today' });
});

test('parsePeriod defaults to 30d for null or an unknown value', () => {
  assert.deepEqual(parsePeriod(null), { startDate: '30daysAgo', endDate: 'today' });
  assert.deepEqual(parsePeriod('nonsense'), { startDate: '30daysAgo', endDate: 'today' });
});

test('pickWebVisitsFields passes a disabled result through unchanged', () => {
  const disabled: GaData = { enabled: false, reason: 'GA configuration missing' };
  assert.deepEqual(pickWebVisitsFields(disabled), disabled);
});

test('pickWebVisitsFields drops activeUsers/sessions/pageViews/avgSessionDuration/engagementRate, keeping only page-visit shaped fields', () => {
  const full: GaData = {
    enabled: true,
    activeUsers: 1234,
    sessions: 5678,
    pageViews: 9999,
    avgSessionDuration: 42.5,
    engagementRate: 0.6,
    topPages: [{ path: '/discover', views: 100 }],
    topSources: [{ source: 'google / organic', sessions: 50 }],
    topCountries: [{ country: 'United Kingdom', users: 20 }],
    devices: [{ device: 'mobile', users: 80 }],
    series: [{ date: '2026-11-01', activeUsers: 10, sessions: 12, pageViews: 30 }],
    period: { startDate: '30daysAgo', endDate: 'today' },
  };

  const picked = pickWebVisitsFields(full);

  assert.deepEqual(picked, {
    enabled: true,
    topPages: full.topPages,
    topSources: full.topSources,
    topCountries: full.topCountries,
    devices: full.devices,
    series: full.series,
    period: full.period,
  });

  const serialized = JSON.stringify(picked);
  assert.equal(serialized.includes('1234'), false, 'activeUsers must not leak through');
  assert.equal(serialized.includes('5678'), false, 'sessions must not leak through');
  assert.equal(serialized.includes('9999'), false, 'pageViews total must not leak through');
});
