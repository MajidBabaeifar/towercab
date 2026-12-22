import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isExternalLink, isOwnUrl } from '../desktop/guard.mjs';

test("desktop: the window keeps to tcb's own address", () => {
  const base = 'http://127.0.0.1:7420/?token=t';
  assert.equal(isOwnUrl(base, 'http://127.0.0.1:7420/#/WI-3/outputs'), true);
  assert.equal(isOwnUrl(base, 'http://127.0.0.1:7421/'), false);
  assert.equal(isOwnUrl(base, 'https://github.com/x/y/pull/1'), false);
  assert.equal(isOwnUrl(base, 'file:///etc/passwd'), false);
  assert.equal(isOwnUrl('http://example.com/', 'http://example.com/'), false);
  assert.equal(isExternalLink('https://github.com/x/y/pull/1'), true);
  assert.equal(isExternalLink('file:///etc/passwd'), false);
});
