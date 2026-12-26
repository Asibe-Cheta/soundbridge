import type { Metadata } from 'next';
import { SignClient } from './SignClient';

export const metadata: Metadata = {
  title: 'Sign agreement',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <div className="min-h-screen bg-[hsl(var(--background))] text-[hsl(var(--foreground))]">
      <div className="mx-auto max-w-2xl px-4 py-6 sm:px-6 sm:py-10">
        <SignClient token={token} />
      </div>
    </div>
  );
}
