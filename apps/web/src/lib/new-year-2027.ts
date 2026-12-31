/**
 * New Year 2027: one place for the page copy, the push text and the links,
 * so the web page, the push and the mobile brief never drift apart.
 */

export const NEW_YEAR_CAMPAIGN_ID = 'new-year-2027';
export const NEW_YEAR_PAGE_PATH = `/campaigns/${NEW_YEAR_CAMPAIGN_ID}`;

export const NEW_YEAR_PUSH_TEXT = {
  title: 'We wish you a happy new year, from SoundBridge',
  body: "100K users is one of our plans for the year, tap to see what more we've planned",
} as const;

export const BRIDGE_SHOW = {
  youtubeUrl: 'https://youtu.be/qFXc8JbkTng?si=iD60XhZ0dGDE2hBq',
  image: '/images/bridge-show-episode-1.jpg',
  premiere: 'Premieres on YouTube on 1 January 2027 at 6 p.m. in Nigeria (5 p.m. in the UK)',
  host: { name: 'Anwuli Isibor', username: 'anwuliisibor' },
  guest: { name: 'Justice Asibe', username: 'justice_asibe' },
} as const;

/** Web profile link. Always /creator/<username>, which works for every account. */
export function profilePath(username: string): string {
  return `/creator/${encodeURIComponent(username)}`;
}

export type PlanItem = { title: string; body: string };

export const NEW_YEAR_PLANS: PlanItem[] = [
  {
    title: '100,000 users',
    body: 'Our first big goal for 2027 is to welcome 100,000 people to SoundBridge. Every artist you invite and every fan you bring gets us there faster.',
  },
  {
    title: 'Supporting the artists you love',
    body: 'We will show people simple ways to give to musicians and to music, so the artists you love can make more projects and their music can reach and help more people, today and for the next generation.',
  },
  {
    title: 'Event promotion made easy',
    body: 'Promoting and organising an event should not be hard. We will make it the easiest thing to do on SoundBridge, and hosting your event here stays free, as it has always been.',
  },
  {
    title: 'Free rides to events',
    body: 'We have partnered with our first transport company, with the announcement coming very soon. More partners will follow, starting in Nigeria and growing to the UK, the US, Canada, Ghana and beyond, so fans who support artists can get free rides to events hosted on SoundBridge.',
  },
  {
    title: 'Better tools for music professionals',
    body: 'Find gigs, meet other professionals, get career advice, and have your SoundBridge profile show up on Google as your professional page, so every musician has a professional presence online. Professional photos are coming too.',
  },
  {
    title: 'A real community',
    body: 'More shows, music competitions and partnerships with other events, so SoundBridge feels like a family.',
  },
  {
    title: 'Artists earning',
    body: 'This is the year artists start earning on SoundBridge, and we will keep growing that into next year, with their music put in front of people who want to support them.',
  },
  {
    title: 'Building faster',
    body: 'We are working towards our first investment round as early as we can, so we can build all of this faster.',
  },
  {
    title: 'Something new for video',
    body: 'In the years ahead we will bring a new kind of video to SoundBridge. It will not look like other social media, because SoundBridge is not other social media.',
  },
];
