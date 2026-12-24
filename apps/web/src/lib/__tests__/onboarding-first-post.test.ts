import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFirstPostPublisher, type FetchJson } from '@/src/lib/onboarding-first-post';

const USER = '11111111-1111-4111-8111-111111111111';
const INPUT = { userId: USER, content: 'Hello SoundBridge, first post here!', imageUrl: null };

type Mode = {
  /** POST: 'ok' creates and answers success; 'lost' creates but the answer never arrives;
   *  'rejected' creates nothing and answers success:false. */
  post: Array<'ok' | 'lost' | 'rejected'>;
  /** GET recent posts: 'ok' answers the list; 'down' fails. */
  list: Array<'ok' | 'down'>;
};

/** A fake server holding the user's real posts, answering the way fetchJsonWithAuth does ({ data, error }). */
function fakeServer(mode: Mode) {
  const posts: Array<{ content: string; created_at: string }> = [];
  let postCalls = 0;
  let listCalls = 0;
  const fetchJson: FetchJson = async (url, options) => {
    if (options?.method === 'POST' && url === '/api/posts') {
      const m = mode.post[postCalls++] ?? 'ok';
      const body = JSON.parse(String(options.body));
      if (m === 'rejected') return { data: null, error: 'Content is required' };
      posts.push({ content: body.content, created_at: new Date().toISOString() });
      if (m === 'lost') throw new Error('network error');
      return { data: { success: true, data: { id: `p${posts.length}` } }, error: null };
    }
    if (url.startsWith(`/api/posts/user/${USER}`)) {
      const m = mode.list[listCalls++] ?? 'ok';
      if (m === 'down') throw new Error('network error');
      return { data: { success: true, data: { posts: [...posts].reverse() } }, error: null };
    }
    return { data: null, error: 'unexpected' };
  };
  return { fetchJson, posts, calls: () => ({ postCalls, listCalls }) };
}

test('the first post is created once, and the screen\'s later retry does not post again', async () => {
  const server = fakeServer({ post: ['ok'], list: [] });
  const publish = createFirstPostPublisher(server.fetchJson);
  assert.equal(await publish(INPUT), true);
  assert.equal(await publish(INPUT), true); // the delayed retry in FirstPostStep
  assert.equal(server.posts.length, 1);
  assert.equal(server.calls().postCalls, 1);
});

test('answer lost after the server created the post: the retry finds it and does not post again', async () => {
  const server = fakeServer({ post: ['lost'], list: [] });
  const publish = createFirstPostPublisher(server.fetchJson);
  assert.equal(await publish(INPUT), false);
  assert.equal(await publish(INPUT), true);
  assert.equal(server.posts.length, 1);
  assert.equal(server.calls().postCalls, 1);
});

test('a retry that cannot check for the earlier post does not post', async () => {
  // First check works (nothing there), post is created but the answer is lost; the retry's check fails.
  const server = fakeServer({ post: ['lost'], list: ['ok', 'down'] });
  const publish = createFirstPostPublisher(server.fetchJson);
  assert.equal(await publish(INPUT), false);
  assert.equal(await publish(INPUT), false);
  assert.equal(server.posts.length, 1);
  assert.equal(server.calls().postCalls, 1);
});

test('first attempt still posts if the check is unavailable', async () => {
  const server = fakeServer({ post: ['ok'], list: ['down'] });
  const publish = createFirstPostPublisher(server.fetchJson);
  assert.equal(await publish(INPUT), true);
  assert.equal(server.posts.length, 1);
});

test('a post the server really refused can be retried, and still ends with exactly one post', async () => {
  const server = fakeServer({ post: ['rejected', 'ok'], list: [] });
  const publish = createFirstPostPublisher(server.fetchJson);
  assert.equal(await publish(INPUT), false);
  assert.equal(await publish(INPUT), true);
  assert.equal(await publish(INPUT), true);
  assert.equal(server.posts.length, 1);
});

test('two taps at the same time make one post', async () => {
  const server = fakeServer({ post: ['ok'], list: [] });
  const publish = createFirstPostPublisher(server.fetchJson);
  const [a, b] = await Promise.all([publish(INPUT), publish(INPUT)]);
  assert.deepEqual([a, b], [true, true]);
  assert.equal(server.posts.length, 1);
});
