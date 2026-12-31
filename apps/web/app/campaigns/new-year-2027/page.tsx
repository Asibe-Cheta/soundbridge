import type { Metadata } from 'next';
import Link from 'next/link';
import Image from 'next/image';
import { PlayCircle, Sparkles } from 'lucide-react';
import { Footer } from '@/src/components/layout/Footer';
import { BRIDGE_SHOW, NEW_YEAR_PLANS, profilePath } from '@/src/lib/new-year-2027';

export const metadata: Metadata = {
  title: 'Happy New Year from SoundBridge | Our plans for 2027',
  description:
    'Welcome to 2027. Watch the first episode of The Bridge Show and see what SoundBridge has planned this year, starting with 100,000 users.',
  openGraph: {
    title: 'Happy New Year from SoundBridge',
    description: 'The Bridge Show, Episode 1, and our plans for 2027.',
    images: [{ url: BRIDGE_SHOW.image, width: 1280, height: 720 }],
  },
};

const card = {
  background: 'rgba(255, 255, 255, 0.05)',
  border: '1px solid rgba(255, 255, 255, 0.1)',
  borderRadius: '16px',
  padding: '1.5rem',
} as const;

const profileLink = { color: '#F472B6', fontWeight: 600, textDecoration: 'none' } as const;

export default function NewYear2027Page() {
  const { host, guest } = BRIDGE_SHOW;
  return (
    <div style={{ backgroundColor: '#000000', minHeight: '100vh' }}>
      <main style={{ padding: '2rem 1.25rem', paddingBottom: '7rem', maxWidth: '880px', margin: '0 auto' }}>
        <section style={{ textAlign: 'center', marginBottom: '2.5rem' }}>
          <Sparkles size={40} style={{ color: '#EC4899', margin: '0 auto 0.75rem' }} aria-hidden />
          <h1
            style={{
              fontWeight: 800,
              fontSize: 'clamp(2rem, 6vw, 3rem)',
              lineHeight: 1.15,
              background: 'linear-gradient(45deg, #DC2626, #EC4899)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
              backgroundClip: 'text',
              margin: '0 0 1rem',
            }}
          >
            Happy New Year from SoundBridge
          </h1>
          <p style={{ color: 'rgba(255, 255, 255, 0.85)', fontSize: '1.125rem', lineHeight: 1.6, maxWidth: '640px', margin: '0 auto' }}>
            Welcome to 2027. We are happy to be here with you. 100,000 users is one of our plans for the year, and
            here is what more we have planned.
          </p>
        </section>

        <section style={{ ...card, padding: 0, overflow: 'hidden', marginBottom: '2.5rem' }}>
          <a href={BRIDGE_SHOW.youtubeUrl} target="_blank" rel="noopener noreferrer" aria-label="Watch The Bridge Show, Episode 1, on YouTube" style={{ display: 'block', position: 'relative' }}>
            <Image
              src={BRIDGE_SHOW.image}
              alt={`The Bridge Show, Episode 1: ${guest.name} with host ${host.name}`}
              width={1280}
              height={720}
              priority
              style={{ width: '100%', height: 'auto', display: 'block' }}
            />
          </a>
          <div style={{ padding: '1.5rem' }}>
            <p style={{ color: '#FBBF24', fontWeight: 700, fontSize: '0.8rem', letterSpacing: '0.08em', margin: '0 0 0.5rem' }}>
              NEW SHOW
            </p>
            <h2 style={{ color: 'white', fontSize: '1.6rem', fontWeight: 800, margin: '0 0 0.5rem' }}>The Bridge Show, Episode 1</h2>
            <p style={{ color: 'rgba(255, 255, 255, 0.7)', margin: '0 0 1rem' }}>{BRIDGE_SHOW.premiere}.</p>
            <p style={{ color: 'rgba(255, 255, 255, 0.85)', lineHeight: 1.7, margin: '0 0 1rem' }}>
              We are starting the year with our own show. In the first episode, our host{' '}
              <Link href={profilePath(host.username)} style={profileLink}>
                {host.name} (@{host.username})
              </Link>{' '}
              sits down with our founder,{' '}
              <Link href={profilePath(guest.username)} style={profileLink}>
                {guest.name} (@{guest.username})
              </Link>
              . He shares who he is, why he built SoundBridge, and the vision for where we are going.
            </p>
            <p style={{ color: 'rgba(255, 255, 255, 0.85)', lineHeight: 1.7, margin: '0 0 1.25rem' }}>
              The Bridge Show is where we talk about the real problems in the music industry and show how SoundBridge fixes
              them. We will interview artists, hear from audiences, and have fun too: critiquing songs you send in and
              rewarding artists whose songs we love, with prizes from us or from well-known artists who join us as guests.
            </p>
            <a
              href={BRIDGE_SHOW.youtubeUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.5rem',
                background: 'linear-gradient(45deg, #DC2626, #EC4899)',
                color: 'white',
                fontWeight: 700,
                padding: '0.8rem 1.4rem',
                borderRadius: '9999px',
                textDecoration: 'none',
              }}
            >
              <PlayCircle size={20} aria-hidden />
              Watch on YouTube
            </a>
          </div>
        </section>

        <section style={{ marginBottom: '2.5rem' }}>
          <h2 style={{ color: 'white', fontSize: '1.6rem', fontWeight: 800, textAlign: 'center', margin: '0 0 1.5rem' }}>
            What we have planned for 2027
          </h2>
          <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '1rem' }}>
            {NEW_YEAR_PLANS.map((plan, i) => (
              <li key={plan.title} style={{ ...card, display: 'flex', gap: '1rem', alignItems: 'flex-start' }}>
                <span
                  aria-hidden
                  style={{
                    flex: '0 0 auto',
                    width: '2rem',
                    height: '2rem',
                    borderRadius: '9999px',
                    background: 'rgba(236, 72, 153, 0.15)',
                    color: '#F472B6',
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {i + 1}
                </span>
                <div>
                  <h3 style={{ color: 'white', fontSize: '1.1rem', fontWeight: 700, margin: '0 0 0.35rem' }}>{plan.title}</h3>
                  <p style={{ color: 'rgba(255, 255, 255, 0.78)', lineHeight: 1.65, margin: 0 }}>{plan.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section style={{ ...card, textAlign: 'center', background: 'linear-gradient(135deg, rgba(220,38,38,0.12), rgba(236,72,153,0.12))' }}>
          <h2 style={{ color: 'white', fontSize: '1.4rem', fontWeight: 800, margin: '0 0 0.75rem' }}>Tell people about SoundBridge</h2>
          <p style={{ color: 'rgba(255, 255, 255, 0.85)', lineHeight: 1.7, margin: '0 auto 1.25rem', maxWidth: '600px' }}>
            Upload your music, host your events here, and support the artists you love. Keep spreading the word. We are
            building a family, and you are part of it.
          </p>
          <p style={{ color: 'white', fontWeight: 700, margin: '0 0 0.25rem' }}>Welcome to 2027. Jesus is glorified.</p>
          <p style={{ color: 'rgba(255, 255, 255, 0.7)', margin: 0 }}>
            <Link href={profilePath(guest.username)} style={profileLink}>
              {guest.name}
            </Link>
            , Founder, SoundBridge
          </p>
        </section>
      </main>
      <Footer />
    </div>
  );
}
