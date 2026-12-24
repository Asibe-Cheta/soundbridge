import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import React from 'react';

// The pages' JSX compiles to React.createElement outside Next.js.
Object.assign(globalThis, { React });

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon',
  NEXT_PUBLIC_SITE_URL: 'https://soundbridge.live',
});

const TRACK_ID = '11111111-1111-4111-8111-111111111111';
const MISSING_ID = '99999999-9999-4999-8999-999999999999';
const COVER = 'https://cdn.example.test/covers/song.jpg';

// The real audio_tracks columns the previews read. Asking for any other column fails,
// exactly as PostgREST does (that is what broke the previews: cover_image_url).
const TRACK_COLUMNS = new Set(['id', 'title', 'description', 'duration', 'cover_art_url', 'genre', 'updated_at']);
const TRACK = {
  id: TRACK_ID, title: 'Midnight Song', description: null, duration: 200, cover_art_url: COVER,
  genre: 'afrobeats', updated_at: '2026-12-01T00:00:00Z',
  creator: { username: 'ada', display_name: 'Ada Artist', avatar_url: 'https://cdn.example.test/ada.jpg', bio: null },
};

function selectedColumns(select: string): string[] {
  // Top-level columns only; drop the embedded creator:profiles!fk(...) part.
  return select.replace(/\w+:\w+![\w_]+\([^)]*\)/g, '').split(',').map((c) => c.trim()).filter(Boolean);
}

async function setup() {
  const headersPath = require.resolve('next/headers');
  const fake = new Module(headersPath);
  fake.filename = headersPath;
  fake.loaded = true;
  fake.exports = { cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }) };
  require.cache[headersPath] = fake;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/audio_tracks') {
      const bad = selectedColumns(url.searchParams.get('select') ?? '').find((c) => !TRACK_COLUMNS.has(c));
      if (bad) {
        return Response.json({ code: '42703', message: `column audio_tracks.${bad} does not exist` }, { status: 400 });
      }
      if (url.searchParams.get('id') === `eq.${TRACK_ID}`) return Response.json(TRACK);
      return Response.json({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }, { status: 406 });
    }
    return Response.json(null);
  }) as typeof fetch;

  const track = await import('../../../app/track/[trackId]/page');
  const drop = await import('../../../app/drop/[id]/page');
  return { track, drop };
}

test('track link preview: a real track shows its title, artist and cover image', async () => {
  const { track } = await setup();
  const meta = await track.generateMetadata({ params: { trackId: TRACK_ID } });
  assert.equal(meta.title, 'Midnight Song by Ada Artist — SoundBridge');
  assert.equal(meta.openGraph?.title, 'Midnight Song by Ada Artist — SoundBridge');
  assert.deepEqual(meta.openGraph?.images, [{ url: COVER, width: 1200, height: 1200, alt: 'Midnight Song cover art' }]);
  assert.deepEqual(meta.twitter?.images, [COVER]);
});

test('track link preview: a track that does not exist still says not found', async () => {
  const { track } = await setup();
  const meta = await track.generateMetadata({ params: { trackId: MISSING_ID } });
  assert.deepEqual(meta, { title: 'Track Not Found - SoundBridge' });
});

test('drop link preview: a real track shows its title, artist and cover image', async () => {
  const { drop } = await setup();
  const meta = await drop.generateMetadata({ params: { id: TRACK_ID } });
  assert.equal(meta.title, 'Midnight Song by Ada Artist — SoundBridge');
  assert.deepEqual(meta.openGraph?.images, [{ url: COVER, alt: 'Midnight Song cover art' }]);
  assert.deepEqual(meta.twitter?.images, [COVER]);
});

test('drop page: a real track renders instead of a 404', async () => {
  const { drop } = await setup();
  const page = await drop.default({ params: { id: TRACK_ID } });
  assert.ok(page, 'renders a page');
});

test('drop: a track that does not exist still gives not-found metadata and a 404', async () => {
  const { drop } = await setup();
  const meta = await drop.generateMetadata({ params: { id: MISSING_ID } });
  assert.equal(meta.title, 'Drop Not Found — SoundBridge');
  await assert.rejects(drop.default({ params: { id: MISSING_ID } }), (err: unknown) => {
    const digest = (err as { digest?: string }).digest ?? '';
    return digest.includes('404') || digest === 'NEXT_NOT_FOUND';
  });
});
