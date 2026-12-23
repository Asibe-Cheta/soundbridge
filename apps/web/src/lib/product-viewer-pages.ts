/**
 * The pages product_viewer may open: the 6 v1 pages, growth-retention
 * and engagement from v2, and Security (SB-5: to set up their own admin code). Single source of truth, used by both the /admin
 * landing page (app/admin/page.tsx) and AdminSidebar's role-aware nav
 * filtering, so the two can never drift apart.
 */
export const PRODUCT_VIEWER_PAGES = [
  {
    href: '/admin/community-invites',
    label: 'Community Invites',
    description: "Who's been invited to the community and their status.",
  },
  {
    href: '/admin/curated-opportunities',
    label: 'Curated Opportunities',
    description: 'Open mics, venues, and industry news shown to creators.',
  },
  {
    href: '/admin/event-promotion',
    label: 'Events Promotion',
    description: 'Notification and feed-card engagement on events.',
  },
  {
    href: '/admin/events',
    label: 'Events',
    description: 'All events on the platform and their analytics.',
  },
  {
    href: '/admin/live-streams',
    label: 'Live Streams',
    description: "Who's gone live, past and present.",
  },
  {
    href: '/admin/surveys/notifications',
    label: 'Surveys',
    description: 'Notifications-interest survey results.',
  },
  {
    href: '/admin/product/growth-retention',
    label: 'Growth & Retention',
    description: 'Sign-ups, where they came from, and D1/D7/D30 retention.',
  },
  {
    href: '/admin/product/engagement',
    label: 'Engagement',
    description: 'Upload, follow, listen, and tip counts, plus the onboarding funnel.',
  },
  {
    href: '/admin/security',
    label: 'Security',
    description: 'Your authenticator app for admin codes.',
  },
] as const;

export const PRODUCT_VIEWER_HREFS: ReadonlySet<string> = new Set(PRODUCT_VIEWER_PAGES.map((p) => p.href));
