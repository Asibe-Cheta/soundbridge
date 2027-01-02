import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isStorageNetworkFailure,
  storageFailureDebugHint,
  storageNetworkFailureMessage,
  storageRefusedMessage,
} from '../storage-upload-errors';

test('network failures from Chrome, Safari and Firefox are recognised', () => {
  assert.equal(isStorageNetworkFailure(new TypeError('Failed to fetch')), true);
  assert.equal(isStorageNetworkFailure(new TypeError('Load failed')), true);
  assert.equal(isStorageNetworkFailure(new TypeError('NetworkError when attempting to fetch resource.')), true);
  assert.equal(isStorageNetworkFailure(new Error('Something else')), false);
  assert.equal(isStorageNetworkFailure('Failed to fetch'), false);
});

test('user messages do not blame CORS or name the bucket', () => {
  for (const msg of [
    storageNetworkFailureMessage('upload'),
    storageNetworkFailureMessage('staging'),
    storageRefusedMessage('upload'),
    storageRefusedMessage('staging'),
  ]) {
    assert.doesNotMatch(msg, /CORS|R2|soundbridge-audio|web team|preflight/i);
    assert.doesNotMatch(msg, /\u2014/);
  }
  assert.match(storageNetworkFailureMessage('upload'), /^The audio upload could not reach our storage/);
  assert.match(storageRefusedMessage('staging'), /^The audio check upload was refused/);
});

test('the console hint names the page origin and CORS as one possible cause', () => {
  const hint = storageFailureDebugHint('network', 'https://www.soundbridge.live');
  assert.match(hint, /https:\/\/www\.soundbridge\.live/);
  assert.match(hint, /CORS/);
  assert.match(storageFailureDebugHint('refused', undefined), /403/);
});
