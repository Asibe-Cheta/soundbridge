import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIDGE_SHOW,
  NEW_YEAR_PAGE_PATH,
  NEW_YEAR_PLANS,
  NEW_YEAR_PUSH_TEXT,
  profilePath,
} from '../new-year-2027';

test('push text is exactly as approved', () => {
  assert.equal(NEW_YEAR_PUSH_TEXT.title, 'We wish you a happy new year, from SoundBridge');
  assert.equal(NEW_YEAR_PUSH_TEXT.body, "100K users is one of our plans for the year, tap to see what more we've planned");
});

test('page lives where the mobile app expects campaign links', () => {
  assert.equal(NEW_YEAR_PAGE_PATH, '/campaigns/new-year-2027');
});

test('host and founder link to their profiles', () => {
  assert.equal(profilePath(BRIDGE_SHOW.host.username), '/creator/anwuliisibor');
  assert.equal(profilePath(BRIDGE_SHOW.guest.username), '/creator/justice_asibe');
});

test('copy has no em dashes or emojis', () => {
  const all = JSON.stringify({ NEW_YEAR_PUSH_TEXT, BRIDGE_SHOW, NEW_YEAR_PLANS });
  assert.doesNotMatch(all, /\u2014/);
  assert.doesNotMatch(all, /\p{Extended_Pictographic}/u);
});
