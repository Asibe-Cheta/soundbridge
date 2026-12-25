import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHRISTMAS_PUSH, dueNow, localTimeToUtc, planSends, pushMessage, zoneForCountry, type Candidate,
} from '../christmas-push-2026';

const valid = (t: string) => /^ExponentPushToken\[.+\]$/.test(t);
const c = (over: Partial<Candidate>): Candidate => ({
  userId: 'u', token: 'ExponentPushToken[a]', country: 'Nigeria', deleted: false, optedOut: false, alreadySent: false, ...over,
});

test('10:00 local on 25 Dec converts to the right UTC time', () => {
  assert.equal(localTimeToUtc('2026-12-25', 10, 'Africa/Lagos').toISOString(), '2026-12-25T09:00:00.000Z');
  assert.equal(localTimeToUtc('2026-12-25', 10, 'Europe/London').toISOString(), '2026-12-25T10:00:00.000Z');
  assert.equal(localTimeToUtc('2026-12-25', 10, 'America/New_York').toISOString(), '2026-12-25T15:00:00.000Z');
  assert.equal(localTimeToUtc('2026-12-25', 10, 'Asia/Tokyo').toISOString(), '2026-12-25T01:00:00.000Z');
});

test('country → zone, unknown or missing falls back to Lagos', () => {
  assert.deepEqual(zoneForCountry('United Kingdom'), { zone: 'Europe/London', mapped: true });
  assert.deepEqual(zoneForCountry(' nigeria '), { zone: 'Africa/Lagos', mapped: true });
  assert.deepEqual(zoneForCountry(null), { zone: 'Africa/Lagos', mapped: false });
  assert.deepEqual(zoneForCountry('Atlantis'), { zone: 'Africa/Lagos', mapped: false });
});

test('only valid, not deleted, not opted out, not already sent; one push per device', () => {
  const { planned, excluded } = planSends([
    c({ userId: 'ok' }),
    c({ userId: 'none', token: null }),
    c({ userId: 'bad', token: 'nope' }),
    c({ userId: 'gone', token: 'ExponentPushToken[g]', deleted: true }),
    c({ userId: 'off', token: 'ExponentPushToken[o]', optedOut: true }),
    c({ userId: 'dup', token: 'ExponentPushToken[a]' }), // same phone as 'ok'
    c({ userId: 'done', token: 'ExponentPushToken[d]', alreadySent: true }),
    c({ userId: 'done-dup', token: 'ExponentPushToken[d]' }), // same phone as an already-greeted account
  ], valid);
  assert.deepEqual(planned.map((p) => p.userId), ['ok']);
  assert.deepEqual(excluded, {
    no_push_token: 1, invalid_push_token: 1, deleted_account: 1, opted_out: 1, duplicate_device: 2, already_sent: 1,
  });
});

test('due only after their 10:00 and before the end of 25 Dec in their zone', () => {
  const { planned } = planSends([
    c({ userId: 'ng', token: 'ExponentPushToken[1]', country: 'Nigeria' }),
    c({ userId: 'uk', token: 'ExponentPushToken[2]', country: 'United Kingdom' }),
    c({ userId: 'us', token: 'ExponentPushToken[3]', country: 'United States' }),
  ], valid);
  const ids = (iso: string) => dueNow(planned, new Date(iso)).map((p) => p.userId);
  assert.deepEqual(ids('2026-12-25T08:59:00Z'), []);
  assert.deepEqual(ids('2026-12-25T09:00:00Z'), ['ng']);
  assert.deepEqual(ids('2026-12-25T10:30:00Z'), ['ng', 'uk']);
  assert.deepEqual(ids('2026-12-25T15:00:00Z'), ['ng', 'uk', 'us']);
  // 26 Dec in Lagos starts 23:00 UTC on the 25th: no Christmas greeting on Boxing Day.
  assert.deepEqual(ids('2026-12-25T23:30:00Z'), ['uk', 'us']);
  assert.deepEqual(ids('2026-12-26T00:30:00Z'), ['us']);
});

test('the message carries the exact title and body and opens the app', () => {
  const m = pushMessage('ExponentPushToken[x]');
  assert.equal(m.title, 'The bells are ringing');
  assert.equal(m.body, "The choirs are singing. Merry Christmas! In 2027 we're on the road to 100,000 users, and you're on it. Justice");
  assert.equal(m.data.type, 'campaign');
  assert.equal(m.data.campaignId, CHRISTMAS_PUSH.campaignId);
});
