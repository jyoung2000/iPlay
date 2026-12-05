'use strict';
// YT-SIGNIN-001: the pure half of the in-app YouTube sign-in window. Values are made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fromSession, signedIn, allowedPage, chromeAgent, withoutClientHints, FIREFOX_AGENT, START } = require('./yt-sign-in.cjs');

const now = 1_800_000_000_000;
const later = now / 1000 + 86400 * 300;
const c = (domain, name, extra = {}) => ({ domain, name, value: `v-${name}`, path: '/', secure: true, httpOnly: false, session: false, expirationDate: later, hostOnly: !domain.startsWith('.'), ...extra });

test('a signed-in session becomes the cookies.txt jPlay stores, youtube.com only', () => {
  const session = [c('.youtube.com', 'SAPISID'), c('.youtube.com', '__Secure-3PSID', { httpOnly: true }), c('www.youtube.com', 'VISITOR', { session: true, expirationDate: undefined }), c('.google.com', 'SID'), c('accounts.google.com', 'LSID')];
  assert.equal(signedIn(session), true);
  const r = fromSession(session, now);
  assert.equal(r.ok, true);
  assert.equal(r.count, 3);
  assert.ok(!r.text.includes('v-SID\n') && !r.text.includes('LSID'), 'Google account cookies stay out');
  assert.ok(r.text.includes('#HttpOnly_.youtube.com\tTRUE\t/\tTRUE'));
  assert.ok(r.text.includes('www.youtube.com\tFALSE\t/'), 'a host-only cookie keeps its host');
});

test('not signed in yet: no sign-in cookie on youtube.com', () => {
  assert.equal(signedIn([c('.youtube.com', 'PREF'), c('.google.com', 'SAPISID')]), false);
});

test('the window only navigates Google and YouTube pages over https', () => {
  for (const u of [START, 'https://accounts.google.co.uk/x', 'https://www.youtube.com/', 'https://consent.youtube.com/m', 'https://ssl.gstatic.com/a.js', 'https://myaccount.google.com/']) assert.equal(allowedPage(u), true, u);
  for (const u of ['http://accounts.google.com/', 'https://evil.com/?google.com', 'https://google.com.evil.test/', 'https://youtube.com.evil.test/', 'javascript:alert(1)', 'file:///c:/x']) assert.equal(allowedPage(u), false, u);
});

test('the window presents itself as plain Chrome', () => {
  const ua = chromeAgent('142.0.7444.59');
  assert.match(ua, /Chrome\/142\.0\.0\.0 Safari\/537\.36$/);
  assert.ok(!/Electron|jPlay/.test(ua));
});

test('the sign-in window presents as Firefox and sends no Chromium client hints (Google refused embedded Chromium)', () => {
  assert.match(FIREFOX_AGENT, /Firefox\/\d+/);
  assert.ok(!/Chrome|Electron|jPlay/.test(FIREFOX_AGENT));
  assert.deepEqual(withoutClientHints({ 'sec-ch-ua': '"Chromium";v="142"', 'Sec-CH-UA-Platform': 'Windows', Accept: '*/*', 'User-Agent': 'x' }), { Accept: '*/*', 'User-Agent': 'x' });
});
