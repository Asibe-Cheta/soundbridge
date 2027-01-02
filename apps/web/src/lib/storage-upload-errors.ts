/**
 * Messages for a failed direct upload from the browser to Cloudflare R2 (signed PUT link).
 *
 * The browser gives the same bare network error for a CORS block, a dropped connection,
 * a timeout or an ad blocker, so the user message must not claim to know which one it was.
 * The technical hint goes to the console for whoever is debugging.
 */

export type StorageUploadContext = 'upload' | 'staging';

/** True when fetch threw a bare network error (no HTTP answer reached the page). */
export function isStorageNetworkFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return (
    msg.includes('load failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed')
  );
}

function label(context: StorageUploadContext): string {
  return context === 'staging' ? 'The audio check upload' : 'The audio upload';
}

/** Shown to the user when the upload never got an answer from storage. */
export function storageNetworkFailureMessage(context: StorageUploadContext): string {
  return `${label(context)} could not reach our storage. Check your internet connection and try again.`;
}

/** Shown to the user when storage answered 403. */
export function storageRefusedMessage(context: StorageUploadContext): string {
  return `${label(context)} was refused by our storage. Please try again. If it keeps happening, contact support.`;
}

/** Console hint for debugging; never shown to the user. */
export function storageFailureDebugHint(kind: 'network' | 'refused', origin: string | undefined): string {
  if (kind === 'refused') {
    return 'R2 answered 403 to the signed PUT. Usual causes: the link expired, or the file size or type differs from what was signed.';
  }
  return `R2 PUT failed with a network error from origin ${origin ?? 'unknown'}. Possible causes: connection dropped or timed out, a browser extension, or the soundbridge-audio CORS policy (Cloudflare dashboard) not allowing this origin.`;
}
