import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import '../src/styles/themes.css';
import { AudioPlayerProvider } from "@/src/contexts/AudioPlayerContext";
import { GlobalAudioPlayerGate } from "@/src/components/audio/GlobalAudioPlayerGate";
import { CookieConsentScripts } from "@/src/components/privacy/CookieConsentScripts";
import { CookieConsentToast } from "@/src/components/privacy/CookieConsentToast";
import { AuthProvider } from "@/src/contexts/AuthContext";
import { OnlinePresenceProvider } from "@/src/contexts/OnlinePresenceContext";
import { ThemeProvider } from "@/src/contexts/ThemeContext";
import { OnboardingProvider } from "@/src/contexts/OnboardingContext";
import { OnboardingManager } from "@/src/components/onboarding/OnboardingManager";
import { CommunityWelcomeGate } from "@/src/components/community/CommunityWelcomeGate";
import Navbar from "@/src/components/layout/Navbar";
import { ChristmasLayer } from "@/src/components/christmas/ChristmasLayer";
import { StructuredData, organizationStructuredData, websiteStructuredData } from "@/src/components/seo/StructuredData";
import { getSiteUrl } from '@/src/lib/site-url';
import ErrorBoundary from "@/src/components/ErrorBoundary";
import { GlobalErrorHandler } from "@/src/components/GlobalErrorHandler";
import { UserBehaviourSessionTracker } from "@/src/components/behaviour/UserBehaviourSessionTracker";
import { FeatureNudgeGate } from "@/src/components/feature-nudges/FeatureNudgeGate";

const inter = Inter({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-inter',
});

export const metadata: Metadata = {
  title: {
    default: 'SoundBridge - Connect Through Music',
    template: '%s | SoundBridge'
  },
  description: 'Join SoundBridge to connect with music creators, discover amazing events, and be part of a vibrant music community. Upload your music, create events, hire professional services, and collaborate with artists worldwide.',
  keywords: [
    'music platform',
    'music creators',
    'music collaboration',
    'music events',
    'music community',
    'afrobeats',
    'uk drill',
    'highlife',
    'jazz',
    'hip hop',
    'r&b',
    'pop music',
    'electronic music',
    'music discovery',
    'artist collaboration',
    'music networking',
    'music upload',
    'podcast platform',
    'music streaming',
    'service provider',
    'music services',
    'sound engineering',
    'music lessons',
    'music photography',
    'music videography',
    'music production services',
    'mixing and mastering',
    'session musicians',
    'event management',
    'music professionals',
    'freelance music services',
    'hire music professionals'
  ],
  authors: [{ name: 'SoundBridge Team' }],
  creator: 'SoundBridge',
  publisher: 'SoundBridge',
  formatDetection: {
    email: false,
    address: false,
    telephone: false,
  },
  metadataBase: new URL(getSiteUrl()),
  alternates: {
    canonical: '/',
  },
  openGraph: {
    title: 'SoundBridge - Connect Through Music',
    description: 'Join SoundBridge to connect with music creators, discover amazing events, hire professional services, and be part of a vibrant music community.',
    url: getSiteUrl(),
    siteName: 'SoundBridge',
    images: [
      {
        url: '/images/og-image.jpg',
        width: 1200,
        height: 630,
        alt: 'SoundBridge - Music Community Platform',
        type: 'image/jpeg',
      },
    ],
    locale: 'en_US',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'SoundBridge - Connect Through Music',
    description: 'Join SoundBridge to connect with music creators, discover amazing events, hire professional services, and be part of a vibrant music community.',
    images: ['/images/og-image.jpg'],
    creator: '@soundbridge',
    site: '@soundbridge',
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_VERIFICATION,
    yandex: process.env.NEXT_PUBLIC_YANDEX_VERIFICATION,
    yahoo: process.env.NEXT_PUBLIC_YAHOO_VERIFICATION,
  },
  category: 'music',
  classification: 'Music Platform',
  referrer: 'origin-when-cross-origin',
  applicationName: 'SoundBridge',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'SoundBridge',
  },
  other: {
    'msapplication-TileColor': '#DC2626',
    'msapplication-config': '/browserconfig.xml',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#DC2626' },
    { media: '(prefers-color-scheme: dark)', color: '#DC2626' }
  ],
  colorScheme: 'light dark',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={inter.variable}>
      <head>
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/manifest.json" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://aunxdbqukbxyyiusaeqi.supabase.co" />
        
        {/* Structured Data */}
        <StructuredData type="organization" data={organizationStructuredData} />
        <StructuredData type="website" data={websiteStructuredData} />
      </head>
      <body className={inter.className}>
        <GlobalErrorHandler />
        <ErrorBoundary>
          <ThemeProvider>
            <AuthProvider>
              <UserBehaviourSessionTracker />
              <OnlinePresenceProvider>
                <OnboardingProvider>
                  <AudioPlayerProvider>
                    <Navbar />
                    {children}
                    <GlobalAudioPlayerGate />
                    <OnboardingManager />
                    <FeatureNudgeGate />
                    <CommunityWelcomeGate />
                    <CookieConsentToast />
                    <ChristmasLayer />
                    <CookieConsentScripts />
                  </AudioPlayerProvider>
                </OnboardingProvider>
              </OnlinePresenceProvider>
            </AuthProvider>
          </ThemeProvider>
        </ErrorBoundary>
      </body>
    </html>
  );
}
