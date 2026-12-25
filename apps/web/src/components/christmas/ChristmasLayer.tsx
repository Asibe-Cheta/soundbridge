'use client';

import React, { Suspense, lazy, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { X } from 'lucide-react';
import {
  CHRISTMAS_GREETING, GREETING_SEEN_KEY, SNOW_OFF_KEY, isInChristmasWindow, shouldShowGreeting, shouldShowSnow,
} from '@/src/lib/christmas';

// Separate chunk: only downloaded when snow is actually shown.
const Snowfall = lazy(() => import('./Snowfall'));

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function writeFlag(key: string, on: boolean) {
  try {
    if (on) window.localStorage.setItem(key, '1');
    else window.localStorage.removeItem(key);
  } catch {
    // Private mode: the choice just won't be remembered.
  }
}

/**
 * Christmas snow + one-time greeting. Renders nothing (and runs nothing else) outside
 * CHRISTMAS_WINDOW. Checks run in the browser after load, so the server HTML is unchanged.
 */
export function ChristmasLayer({ now }: { now?: Date } = {}) {
  const pathname = usePathname();
  const [inWindow, setInWindow] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(true);
  const [snowOff, setSnowOff] = useState(true);
  const [greetingSeen, setGreetingSeen] = useState(true);

  useEffect(() => {
    if (!isInChristmasWindow(now ?? new Date())) return;
    setInWindow(true);
    setSnowOff(readFlag(SNOW_OFF_KEY));
    setGreetingSeen(readFlag(GREETING_SEEN_KEY));
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    setReducedMotion(mq ? mq.matches : false);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq?.addEventListener?.('change', onChange);
    return () => mq?.removeEventListener?.('change', onChange);
  }, [now]);

  if (!inWindow) return null;

  const at = now ?? new Date();
  const showSnow = shouldShowSnow({ now: at, pathname, reducedMotion, snowOff });
  const showGreeting = shouldShowGreeting({ now: at, pathname, seen: greetingSeen });
  // The snow switch is offered wherever snow could appear (not on excluded pages, not with reduced motion).
  const offerSnowToggle = shouldShowSnow({ now: at, pathname, reducedMotion, snowOff: false });

  const toggleSnow = () => {
    writeFlag(SNOW_OFF_KEY, !snowOff);
    setSnowOff(!snowOff);
  };
  const dismissGreeting = () => {
    writeFlag(GREETING_SEEN_KEY, true);
    setGreetingSeen(true);
  };

  return (
    <>
      {showSnow ? (
        <Suspense fallback={null}>
          <Snowfall />
        </Suspense>
      ) : null}

      {showGreeting ? (
        <div
          role="dialog"
          aria-label={CHRISTMAS_GREETING.title}
          style={{
            position: 'fixed', left: '16px', bottom: '96px', zIndex: 60, maxWidth: '320px',
            background: 'linear-gradient(135deg, rgba(31,17,51,0.97), rgba(55,18,40,0.97))',
            border: '1px solid rgba(236,72,153,0.45)', borderRadius: '14px', padding: '14px 16px',
            boxShadow: '0 10px 30px rgba(0,0,0,0.35)', color: 'white',
          }}
        >
          <button
            type="button"
            onClick={dismissGreeting}
            aria-label="Close greeting"
            style={{ position: 'absolute', top: '8px', right: '8px', background: 'none', border: 'none', color: 'rgba(255,255,255,0.7)', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
          <p style={{ margin: '0 20px 6px 0', fontWeight: 700, fontSize: '15px', color: '#F9A8D4' }}>🔔 {CHRISTMAS_GREETING.title}</p>
          <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.5, color: 'rgba(255,255,255,0.88)' }}>{CHRISTMAS_GREETING.body}</p>
        </div>
      ) : null}

      {offerSnowToggle && !showGreeting ? (
        <button
          type="button"
          onClick={toggleSnow}
          aria-pressed={!snowOff}
          style={{
            position: 'fixed', left: '16px', bottom: '96px', zIndex: 40,
            background: 'rgba(17,17,27,0.75)', border: '1px solid rgba(236,72,153,0.35)', borderRadius: '9999px',
            color: 'rgba(255,255,255,0.85)', fontSize: '12px', padding: '6px 12px', cursor: 'pointer',
          }}
        >
          {snowOff ? '❄ Turn on snow' : '❄ Turn off snow'}
        </button>
      ) : null}
    </>
  );
}
