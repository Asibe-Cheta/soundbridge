import { JWT } from 'google-auth-library';

export const parsePeriod = (period: string | null) => {
  switch (period) {
    case '7d':
      return { startDate: '7daysAgo', endDate: 'today' };
    case '30d':
      return { startDate: '30daysAgo', endDate: 'today' };
    case '90d':
      return { startDate: '90daysAgo', endDate: 'today' };
    case '1y':
      return { startDate: '365daysAgo', endDate: 'today' };
    default:
      return { startDate: '30daysAgo', endDate: 'today' };
  }
};

const toNumber = (value?: string) => {
  if (!value) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export type GaData =
  | { enabled: false; reason: string }
  | {
      enabled: true;
      activeUsers: number;
      sessions: number;
      pageViews: number;
      avgSessionDuration: number;
      engagementRate: number;
      topPages: { path: string; views: number }[];
      topSources: { source: string; sessions: number }[];
      topCountries: { country: string; users: number }[];
      devices: { device: string; users: number }[];
      series: { date: string; activeUsers: number; sessions: number; pageViews: number }[];
      period: { startDate: string; endDate: string };
    };

/**
 * Only the page/screen-visit shaped fields of GaData -- no activeUsers/
 * sessions/engagement totals that could be read as revenue-adjacent KPIs,
 * no raw numbers beyond what's already aggregate here. Used by the
 * product_viewer-safe web-visits endpoint; admin/analytics keeps the full
 * GaData shape alongside its (unsafe-for-product_viewer) revenue data.
 */
export type WebVisitsPayload =
  | { enabled: false; reason: string }
  | {
      enabled: true;
      topPages: { path: string; views: number }[];
      topSources: { source: string; sessions: number }[];
      topCountries: { country: string; users: number }[];
      devices: { device: string; users: number }[];
      series: { date: string; activeUsers: number; sessions: number; pageViews: number }[];
      period: { startDate: string; endDate: string };
    };

export function pickWebVisitsFields(ga: GaData): WebVisitsPayload {
  if (!ga.enabled) return ga;
  return {
    enabled: true,
    topPages: ga.topPages,
    topSources: ga.topSources,
    topCountries: ga.topCountries,
    devices: ga.devices,
    series: ga.series,
    period: ga.period,
  };
}

export async function fetchGaData(startDate: string, endDate: string): Promise<GaData> {
  const gaPropertyId = process.env.GA_PROPERTY_ID;
  const gaServiceAccountEmail = process.env.GA_SERVICE_ACCOUNT_EMAIL;
  const gaPrivateKeyRaw = process.env.GA_SERVICE_ACCOUNT_PRIVATE_KEY;
  const gaPrivateKey = gaPrivateKeyRaw ? gaPrivateKeyRaw.replace(/\\n/g, '\n') : null;

  if (!gaPropertyId || !gaServiceAccountEmail || !gaPrivateKey) {
    return { enabled: false, reason: 'GA configuration missing' };
  }

  const authClient = new JWT({
    email: gaServiceAccountEmail,
    key: gaPrivateKey,
    scopes: ['https://www.googleapis.com/auth/analytics.readonly'],
  });
  const accessToken = await authClient.getAccessToken();
  if (!accessToken?.token) {
    throw new Error('Failed to obtain GA access token');
  }

  const baseUrl = `https://analyticsdata.googleapis.com/v1beta/properties/${gaPropertyId}:runReport`;
  const headers = {
    Authorization: `Bearer ${accessToken.token}`,
    'Content-Type': 'application/json',
  };

  const summaryResponse = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      metrics: [
        { name: 'activeUsers' },
        { name: 'sessions' },
        { name: 'screenPageViews' },
        { name: 'averageSessionDuration' },
        { name: 'engagementRate' },
      ],
    }),
  });

  const summaryData = await summaryResponse.json();
  if (!summaryResponse.ok) {
    throw new Error(summaryData?.error?.message || 'GA summary request failed');
  }

  const metricValues = summaryData?.rows?.[0]?.metricValues || [];

  const topPagesResponse = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'pagePath' }],
      metrics: [{ name: 'screenPageViews' }],
      orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
      limit: 10,
    }),
  });

  const topPagesData = await topPagesResponse.json();
  if (!topPagesResponse.ok) {
    throw new Error(topPagesData?.error?.message || 'GA top pages request failed');
  }

  const topPages = (topPagesData?.rows || []).map((row: any) => ({
    path: row?.dimensionValues?.[0]?.value || '',
    views: toNumber(row?.metricValues?.[0]?.value),
  }));

  const trafficSourcesResponse = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'sessionSourceMedium' }],
      metrics: [{ name: 'sessions' }],
      orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
      limit: 10,
    }),
  });

  const trafficSourcesData = await trafficSourcesResponse.json();
  if (!trafficSourcesResponse.ok) {
    throw new Error(trafficSourcesData?.error?.message || 'GA traffic sources request failed');
  }

  const topSources = (trafficSourcesData?.rows || []).map((row: any) => ({
    source: row?.dimensionValues?.[0]?.value || 'unknown',
    sessions: toNumber(row?.metricValues?.[0]?.value),
  }));

  const geoResponse = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'country' }],
      metrics: [{ name: 'activeUsers' }],
      orderBys: [{ metric: { metricName: 'activeUsers' }, desc: true }],
      limit: 10,
    }),
  });

  const geoData = await geoResponse.json();
  if (!geoResponse.ok) {
    throw new Error(geoData?.error?.message || 'GA geo request failed');
  }

  const topCountries = (geoData?.rows || []).map((row: any) => ({
    country: row?.dimensionValues?.[0]?.value || 'Unknown',
    users: toNumber(row?.metricValues?.[0]?.value),
  }));

  const deviceResponse = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'deviceCategory' }],
      metrics: [{ name: 'activeUsers' }],
      orderBys: [{ metric: { metricName: 'activeUsers' }, desc: true }],
      limit: 5,
    }),
  });

  const deviceData = await deviceResponse.json();
  if (!deviceResponse.ok) {
    throw new Error(deviceData?.error?.message || 'GA device request failed');
  }

  const devices = (deviceData?.rows || []).map((row: any) => ({
    device: row?.dimensionValues?.[0]?.value || 'unknown',
    users: toNumber(row?.metricValues?.[0]?.value),
  }));

  const seriesResponse = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'date' }],
      metrics: [{ name: 'activeUsers' }, { name: 'sessions' }, { name: 'screenPageViews' }],
      orderBys: [{ dimension: { dimensionName: 'date' }, desc: false }],
      limit: 1000,
    }),
  });

  const seriesData = await seriesResponse.json();
  if (!seriesResponse.ok) {
    throw new Error(seriesData?.error?.message || 'GA series request failed');
  }

  const series = (seriesData?.rows || []).map((row: any) => {
    const rawDate = row?.dimensionValues?.[0]?.value || '';
    const formattedDate =
      rawDate.length === 8
        ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
        : rawDate;
    return {
      date: formattedDate,
      activeUsers: toNumber(row?.metricValues?.[0]?.value),
      sessions: toNumber(row?.metricValues?.[1]?.value),
      pageViews: toNumber(row?.metricValues?.[2]?.value),
    };
  });

  return {
    enabled: true,
    activeUsers: toNumber(metricValues[0]?.value),
    sessions: toNumber(metricValues[1]?.value),
    pageViews: toNumber(metricValues[2]?.value),
    avgSessionDuration: toNumber(metricValues[3]?.value),
    engagementRate: toNumber(metricValues[4]?.value),
    topPages,
    topSources,
    topCountries,
    devices,
    series,
    period: { startDate, endDate },
  };
}
