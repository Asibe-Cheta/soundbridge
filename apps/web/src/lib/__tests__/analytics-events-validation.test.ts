import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedEvent,
  looksLikeEmailOrPhone,
  sanitizeLabel,
  sanitizeProperties,
  sanitizeAnalyticsEvent,
} from '../analytics-events-validation';

// Rule 1: server-side allow-list of category/action.
test('isAllowedEvent accepts the documented Vote campaign events', () => {
  assert.equal(isAllowedEvent('User Action', 'vote_notification_tapped'), true);
  assert.equal(isAllowedEvent('User Action', 'vote_now_tapped'), true);
  assert.equal(isAllowedEvent('User Action', 'vote_link_copied'), true);
  assert.equal(isAllowedEvent('User Action', 'vote_link_shared'), true);
});

test('isAllowedEvent accepts Screen View/view and Upload/started', () => {
  assert.equal(isAllowedEvent('Screen View', 'view'), true);
  assert.equal(isAllowedEvent('Upload', 'started'), true);
});

test('isAllowedEvent rejects an unknown action under a known category', () => {
  assert.equal(isAllowedEvent('User Action', 'something_made_up'), false);
});

test('isAllowedEvent rejects an unknown category entirely', () => {
  assert.equal(isAllowedEvent('Not A Real Category', 'view'), false);
});

test('isAllowedEvent rejects non-string category or action (e.g. a client sending the wrong type)', () => {
  assert.equal(isAllowedEvent(123, 'view'), false);
  assert.equal(isAllowedEvent('Screen View', null), false);
  assert.equal(isAllowedEvent(undefined, undefined), false);
});

// Rule 2: label length + properties key allow-list.
test('sanitizeLabel truncates to 64 characters', () => {
  const long = 'x'.repeat(100);
  assert.equal(sanitizeLabel(long)?.length, 64);
});

test('sanitizeLabel returns null for a non-string label', () => {
  assert.equal(sanitizeLabel(42), null);
  assert.equal(sanitizeLabel(undefined), null);
  assert.equal(sanitizeLabel(null), null);
});

test('sanitizeProperties keeps only the known keys (pushNumber, source)', () => {
  const result = sanitizeProperties({ pushNumber: 2, source: 'push_notification', secretField: 'drop-me' });
  assert.deepEqual(result, { pushNumber: 2, source: 'push_notification' });
});

test('sanitizeProperties drops everything for a non-object input', () => {
  assert.deepEqual(sanitizeProperties('not an object'), {});
  assert.deepEqual(sanitizeProperties(null), {});
  assert.deepEqual(sanitizeProperties(['array', 'not', 'object']), {});
});

// Rule 3: strip values that look like an email or phone number.
test('looksLikeEmailOrPhone detects an email address', () => {
  assert.equal(looksLikeEmailOrPhone('someone@example.com'), true);
  assert.equal(looksLikeEmailOrPhone('plain text label'), false);
});

test('looksLikeEmailOrPhone detects a phone-number-shaped string', () => {
  assert.equal(looksLikeEmailOrPhone('+44 7911 123456'), true);
  assert.equal(looksLikeEmailOrPhone('07911123456'), true);
  assert.equal(looksLikeEmailOrPhone('push_notification'), false);
});

test('sanitizeLabel strips a label that looks like an email, even after truncation', () => {
  assert.equal(sanitizeLabel('someone@example.com'), null);
});

test('sanitizeProperties drops a known-key value that looks like an email or phone number', () => {
  const result = sanitizeProperties({ source: 'someone@example.com', pushNumber: 1 });
  assert.deepEqual(result, { pushNumber: 1 });
});

// Rule 4 (user_id from session, not body) is enforced in the route itself,
// not here -- sanitizeAnalyticsEvent deliberately has no user_id field to
// override: see analytics-events-validation.test.ts's SanitizedAnalyticsEvent
// shape and the route, which spreads { user_id: user.id, ...sanitized }.
test('sanitizeAnalyticsEvent never reads a client-supplied user_id', () => {
  const result = sanitizeAnalyticsEvent({
    category: 'User Action',
    action: 'vote_now_tapped',
    user_id: 'attacker-supplied-id',
  });
  assert.equal(result !== null && 'user_id' in result, false);
});

// End-to-end sanitizeAnalyticsEvent behaviour.
test('sanitizeAnalyticsEvent returns null for a disallowed category/action', () => {
  assert.equal(sanitizeAnalyticsEvent({ category: 'User Action', action: 'nonsense' }), null);
});

test('sanitizeAnalyticsEvent returns null for a non-object input', () => {
  assert.equal(sanitizeAnalyticsEvent('not an event'), null);
  assert.equal(sanitizeAnalyticsEvent(null), null);
});

test('sanitizeAnalyticsEvent builds a clean row for a valid Vote campaign event', () => {
  const result = sanitizeAnalyticsEvent({
    category: 'User Action',
    action: 'vote_notification_tapped',
    label: 'ignored for this action but still sanitised',
    value: 1,
    properties: { pushNumber: 2, source: 'push_notification', extra: 'drop-me' },
    timestamp: '2026-10-22T10:00:00.000Z',
  });

  assert.deepEqual(result, {
    category: 'User Action',
    action: 'vote_notification_tapped',
    label: 'ignored for this action but still sanitised',
    value: 1,
    properties: { pushNumber: 2, source: 'push_notification' },
    client_timestamp: '2026-10-22T10:00:00.000Z',
  });
});

test('sanitizeAnalyticsEvent drops a PII-shaped label and property without dropping the whole event', () => {
  const result = sanitizeAnalyticsEvent({
    category: 'Screen View',
    action: 'view',
    label: 'someone@example.com',
    properties: { source: '+44 7911 123456' },
  });

  assert.notEqual(result, null);
  assert.equal(result?.label, null);
  assert.deepEqual(result?.properties, {});
});
