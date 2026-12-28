'use client';

import { useCallback, useEffect, useRef } from 'react';
import { SIGNATURE_ASPECT, type SignaturePoint, type SignatureStrokes } from '@/src/lib/partner-signing/signature';

type Props = {
  strokes: SignatureStrokes;
  onChange: (strokes: SignatureStrokes) => void;
  disabled?: boolean;
  label?: string;
};

const INK = '#111827';

/**
 * Draw-your-signature box. Pointer events cover finger, stylus and mouse.
 * While drawing, the page does not scroll: `touch-action: none` on the box,
 * plus a non-passive touchmove listener for older iOS Safari.
 * Points are stored as fractions of the box, so resizing (rotating a phone)
 * just redraws the same signature at the new size.
 */
export function SignaturePad({ strokes, onChange, disabled = false, label = 'Signature' }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<SignatureStrokes>(strokes);
  const activePointer = useRef<number | null>(null);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of strokesRef.current) {
      if (stroke.length === 1) {
        ctx.beginPath();
        ctx.arc(stroke[0][0] * w, stroke[0][1] * h, 1.25, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      stroke.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x * w, y * h) : ctx.lineTo(x * w, y * h)));
      ctx.stroke();
    }
  }, []);

  // Outside changes (for example Clear) replace what is drawn.
  useEffect(() => {
    if (activePointer.current === null) {
      strokesRef.current = strokes;
      redraw();
    }
  }, [strokes, redraw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => redraw()) : null;
    observer?.observe(canvas);
    const stopScroll = (e: TouchEvent) => e.preventDefault();
    canvas.addEventListener('touchstart', stopScroll, { passive: false });
    canvas.addEventListener('touchmove', stopScroll, { passive: false });
    redraw();
    return () => {
      observer?.disconnect();
      canvas.removeEventListener('touchstart', stopScroll);
      canvas.removeEventListener('touchmove', stopScroll);
    };
  }, [redraw]);

  const toPoint = (e: { clientX: number; clientY: number }): SignaturePoint => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return [clamp((e.clientX - rect.left) / rect.width), clamp((e.clientY - rect.top) / rect.height)];
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || activePointer.current !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    activePointer.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    strokesRef.current = [...strokesRef.current, [toPoint(e)]];
    redraw();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointer.current !== e.pointerId) return;
    e.preventDefault();
    const native = e.nativeEvent as PointerEvent;
    const events = typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [];
    const points = (events.length > 0 ? events : [native]).map(toPoint);
    const all = strokesRef.current;
    const current = all[all.length - 1];
    current.push(...points);
    redraw();
  };

  const finish = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointer.current !== e.pointerId) return;
    activePointer.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    onChange(strokesRef.current.map((s) => [...s]));
  };

  const clear = () => {
    strokesRef.current = [];
    redraw();
    onChange([]);
  };

  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      <div
        className="relative w-full overflow-hidden rounded-lg border-2 border-dashed border-[hsl(var(--border))] bg-white"
        style={{ aspectRatio: String(SIGNATURE_ASPECT) }}
      >
        <canvas
          ref={canvasRef}
          aria-label={`${label}: draw with your finger, a stylus or a mouse`}
          role="img"
          className="absolute inset-0 h-full w-full cursor-crosshair select-none"
          style={{ touchAction: 'none' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finish}
          onPointerCancel={finish}
          onContextMenu={(e) => e.preventDefault()}
        />
        {strokes.length === 0 && (
          <span className="pointer-events-none absolute inset-x-0 bottom-3 text-center text-xs text-gray-400">
            Sign here with your finger, a stylus or a mouse
          </span>
        )}
        <span className="pointer-events-none absolute inset-x-4 bottom-8 border-b border-gray-200" />
      </div>
      {/* Below the box on the left: the site's floating cookie button sits bottom right on phones. */}
      <button
        type="button"
        onClick={clear}
        disabled={disabled || strokes.length === 0}
        className="mt-2 rounded-lg border border-[hsl(var(--border))] px-4 py-2 text-sm font-medium disabled:opacity-40"
      >
        Clear signature
      </button>
    </div>
  );
}
