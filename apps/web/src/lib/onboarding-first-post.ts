/**
 * Publishes the onboarding "first post" at most once.
 *
 * fetchJsonWithAuth returns { data, error }, where data is the parsed JSON body. The old screen
 * read `res.success` (always undefined), treated every post as failed and posted again
 * 2 seconds later, which created duplicate first posts.
 *
 * Rules:
 * - Once a post is confirmed, every later call answers true without posting.
 * - Calls made while one is in flight share it (no parallel posts).
 * - Before posting, it checks the user's recent posts for this exact text; if it is there
 *   (e.g. an earlier request reached the server but its answer was lost), it does not post.
 * - On a retry, if that check cannot be done, it does not post: a retry never risks a second post.
 */

export type FetchJson = (url: string, options?: RequestInit) => Promise<{ data: unknown; error: string | null }>;

export type FirstPostInput = { userId: string; content: string; imageUrl: string | null };

/** How far back an identical post counts as "already posted". */
export const ALREADY_POSTED_WINDOW_MS = 15 * 60 * 1000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** POST /api/posts answers { success: true, ... } when the post was created. */
export function postCreated(body: unknown): boolean {
  return isRecord(body) && body.success === true;
}

/** GET /api/posts/user/:id answers { success, data: { posts: [...] } }. Null when the answer is unusable. */
export function recentPostContents(body: unknown, now: number): string[] | null {
  if (!isRecord(body) || body.success !== true || !isRecord(body.data) || !Array.isArray(body.data.posts)) return null;
  const contents: string[] = [];
  for (const p of body.data.posts) {
    if (!isRecord(p) || typeof p.content !== 'string') continue;
    const at = typeof p.created_at === 'string' ? Date.parse(p.created_at) : NaN;
    if (Number.isFinite(at) && now - at <= ALREADY_POSTED_WINDOW_MS) contents.push(p.content.trim());
  }
  return contents;
}

export function createFirstPostPublisher(fetchJson: FetchJson, now: () => number = Date.now) {
  let created = false;
  let sentBefore = false;
  let inFlight: Promise<boolean> | null = null;

  /** true = already there, false = not there, null = could not tell. */
  async function alreadyPosted(input: FirstPostInput): Promise<boolean | null> {
    try {
      const res = await fetchJson(`/api/posts/user/${encodeURIComponent(input.userId)}?limit=5`, { method: 'GET' });
      const contents = recentPostContents(res.data, now());
      if (contents === null) return null;
      return contents.includes(input.content.trim());
    } catch {
      return null;
    }
  }

  async function attempt(input: FirstPostInput): Promise<boolean> {
    const found = await alreadyPosted(input);
    if (found === true) {
      created = true;
      return true;
    }
    if (found === null && sentBefore) return false; // retry, and we cannot rule out a first post

    sentBefore = true;
    try {
      const res = await fetchJson('/api/posts', {
        method: 'POST',
        body: JSON.stringify({
          content: input.content,
          visibility: 'public',
          post_type: 'update',
          ...(input.imageUrl ? { image_urls: [input.imageUrl] } : {}),
        }),
      });
      if (postCreated(res.data)) created = true;
      return created;
    } catch {
      return false;
    }
  }

  return function publish(input: FirstPostInput): Promise<boolean> {
    if (created) return Promise.resolve(true);
    if (inFlight) return inFlight;
    inFlight = attempt(input).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}
