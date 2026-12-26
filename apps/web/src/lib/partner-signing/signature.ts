/**
 * A drawn signature is a list of strokes; each stroke is a list of points.
 * Points are fractions of the signature box (0 to 1 across, 0 to 1 down), so
 * the drawing does not depend on the screen size it was made on. The box is
 * always SIGNATURE_ASPECT times wider than it is tall.
 *
 * The server never trusts a picture sent by the browser: it checks these
 * points, then draws the stored SVG and the PDF from them itself.
 */
export type SignaturePoint = [number, number];
export type SignatureStrokes = SignaturePoint[][];

export const SIGNATURE_ASPECT = 2.5;
/** Reference box used to measure how much was drawn. */
const REF_W = 500;
const REF_H = REF_W / SIGNATURE_ASPECT;

const MAX_STROKES = 100;
const MAX_POINTS = 5000;
/** Less ink than this (in reference pixels) is a dot or a slip, not a signature. */
export const MIN_INK_LENGTH = 40;

export function inkLength(strokes: SignatureStrokes): number {
  let total = 0;
  for (const stroke of strokes) {
    for (let i = 1; i < stroke.length; i++) {
      const dx = (stroke[i][0] - stroke[i - 1][0]) * REF_W;
      const dy = (stroke[i][1] - stroke[i - 1][1]) * REF_H;
      total += Math.hypot(dx, dy);
    }
  }
  return total;
}

/** True when there is enough drawn to count as a signature. Used by the Sign button and the server. */
export function hasEnoughInk(strokes: SignatureStrokes): boolean {
  return inkLength(strokes) >= MIN_INK_LENGTH;
}

export type SignatureCheck = { ok: true; strokes: SignatureStrokes } | { ok: false; error: string };

/** Checks untrusted input from the browser and returns a cleaned copy. */
export function checkSignature(input: unknown): SignatureCheck {
  const fail = { ok: false as const, error: 'Please draw your signature in the box.' };
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_STROKES) return fail;

  let points = 0;
  const strokes: SignatureStrokes = [];
  for (const rawStroke of input) {
    if (!Array.isArray(rawStroke) || rawStroke.length === 0) return fail;
    const stroke: SignaturePoint[] = [];
    for (const p of rawStroke) {
      if (!Array.isArray(p) || p.length !== 2) return fail;
      const [x, y] = p;
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return fail;
      if (x < 0 || x > 1 || y < 0 || y > 1) return fail;
      stroke.push([Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000]);
      points++;
      if (points > MAX_POINTS) return fail;
    }
    strokes.push(stroke);
  }
  if (!hasEnoughInk(strokes)) return fail;
  return { ok: true, strokes };
}

/** An SVG drawing of the strokes, made on the server from checked points only. */
export function strokesToSvg(strokes: SignatureStrokes): string {
  const paths = strokes
    .map((stroke) => {
      const d = stroke
        .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${(x * REF_W).toFixed(1)} ${(y * REF_H).toFixed(1)}`)
        .join(' ');
      // A single point is drawn as a tiny line so it still shows.
      return stroke.length === 1 ? `<path d="${d} l0.1 0"/>` : `<path d="${d}"/>`;
    })
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${REF_W} ${REF_H}" width="${REF_W}" height="${REF_H}">` +
    `<g fill="none" stroke="#111827" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`
  );
}
