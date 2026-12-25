'use strict';
// YT-COOKIES-001: the Windows half of the saved YouTube sign-in (mirrors android YtCookieTextTest / YtCookieStoreTest).
// Values are made up; none is a real session.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseCookies, createCookieStore, createCookieAccounts, forUrl, withCookies, classifyTest, testSignIn, TEST_VIDEOS, MAX_INPUT } = require('./yt-cookies.cjs');

const now = 1_800_000_000_000;
const later = Math.trunc(now / 1000) + 86400 * 300;
const line = (domain, name, value, expires = later) => [domain, domain.startsWith('.') ? 'TRUE' : 'FALSE', '/', 'TRUE', expires, name, value].join('\t');
const netscape = (...lines) => ['# Netscape HTTP Cookie File', ...lines].join('\n');
// Stands in for safeStorage: reversible, and the stored bytes never contain the plain text.
const seal = {
  encrypt: (s) => Buffer.concat([Buffer.from([1]), Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)]),
  decrypt: (b) => { if (b[0] !== 1) throw new Error('not ours'); return Buffer.from(b.subarray(1).map((x) => x ^ 0x5a)).toString('utf8'); },
};
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ytc-'));
const paste = 'SAPISID=secret-a; SID=secret-b; PREF=f6=4';

test('a cookies.txt export keeps only YouTube cookies', () => {
  const r = parseCookies(netscape(
    line('.youtube.com', 'SAPISID', 'abc/def'),
    `#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t${later}\t__Secure-3PSID\tsid3`,
    line('.google.com', 'SID', 'google-only'),
    line('accounts.youtube.com.evil.test', 'SAPISID', 'spoof'),
  ), now);
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  assert.ok(!r.text.includes('google-only') && !r.text.includes('spoof'));
  assert.ok(r.text.includes(`#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t${later}\t__Secure-3PSID\tsid3`));
  assert.equal(r.authExpiresAt, later * 1000);
});

test('JSON exports and copied Cookie headers are accepted', () => {
  const j = parseCookies(JSON.stringify([{ domain: '.youtube.com', name: '__Secure-3PAPISID', value: 'p3', path: '/', secure: true, expirationDate: later + 0.5 }, { domain: '.google.com', name: 'NID', value: 'nope' }]), now);
  assert.equal(j.ok, true);
  assert.equal(j.count, 1);
  const h = parseCookies('Cookie: PREF=f6=4; SAPISID=aa/bb', now);
  assert.equal(h.ok, true);
  assert.ok(h.text.includes('\tPREF\tf6=4'));
});

test('a paste that cannot sign in is refused with a reason', () => {
  assert.match(parseCookies(netscape(line('.youtube.com', 'PREF', 'x')), now).error, /not signed in/);
  assert.match(parseCookies(netscape(line('.google.com', 'SAPISID', 'g')), now).error, /No YouTube cookies/);
  assert.match(parseCookies(netscape(line('.youtube.com', 'SAPISID', 'old', Math.trunc(now / 1000) - 60)), now).error, /expired/);
  assert.match(parseCookies('  ', now).error, /Paste/);
  assert.equal(parseCookies('x'.repeat(MAX_INPUT + 1), now).ok, false);
  assert.equal(parseCookies(JSON.stringify([{ domain: '.youtube.com', name: 'SAPISID', value: 'a\tb\n.youtube.com\tTRUE' }]), now).ok, false, 'a value cannot forge another cookie line');
});

test('a saved sign-in survives a new store on the same folder, sealed on disk', () => {
  const dir = tmpDir();
  const st = createCookieStore({ dir, seal, now: () => now }).save(paste);
  assert.equal(st.saved, true);
  assert.equal(st.count, 3);
  const again = createCookieStore({ dir, seal, now: () => now }).status();
  assert.equal(again.saved, true, 'a restart or an update keeps it');
  assert.ok(!fs.readFileSync(path.join(dir, 'yt-cookies.bin')).toString('latin1').includes('secret-a'));
  assert.ok(!JSON.stringify(again).includes('secret'), 'status never carries a cookie');
});

test('a refused paste keeps the sign-in already saved; removal removes it', () => {
  const s = createCookieStore({ dir: tmpDir(), seal, now: () => now });
  s.save(paste);
  assert.match(s.save('PREF=only').error, /not signed in/);
  assert.equal(s.status().saved, true);
  assert.equal(s.clear().saved, false);
});

test('a run gets a private file for YouTube links only, deleted afterwards, keeping refreshed cookies', () => {
  const s = createCookieStore({ dir: tmpDir(), seal, now: () => now });
  assert.equal(s.openFor('https://music.youtube.com/watch?v=x'), null, 'nothing saved: no file');
  s.save(paste);
  assert.equal(s.openFor('https://soundcloud.com/a/b'), null, 'another source never gets the sign-in');
  const run = s.openFor('https://music.youtube.com/watch?v=x');
  assert.ok(fs.readFileSync(run.path, 'utf8').includes('\tSAPISID\tsecret-a'));
  fs.writeFileSync(run.path, `# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t${later}\tSAPISID\tsecret-new\n.google.com\tTRUE\t/\tTRUE\t${later}\tNID\tother\n`);
  s.close(run, true);
  assert.equal(fs.existsSync(run.path), false);
  const next = s.openFor('https://youtu.be/x');
  const text = fs.readFileSync(next.path, 'utf8');
  assert.ok(text.includes('secret-new') && !text.includes('other'));
  s.close(next, false);
});

test('a run never undoes a removal made meanwhile, nor drops the sign-in', () => {
  const s = createCookieStore({ dir: tmpDir(), seal, now: () => now });
  s.save(paste);
  const lost = s.openFor('https://youtu.be/x');
  fs.writeFileSync(lost.path, `.youtube.com\tTRUE\t/\tTRUE\t${later}\tPREF\tx\n`);
  s.close(lost, true);
  assert.equal(s.status().saved, true, 'a refreshed file without a sign-in is not stored');
  const run = s.openFor('https://youtu.be/x');
  s.clear();
  fs.writeFileSync(run.path, `.youtube.com\tTRUE\t/\tTRUE\t${later}\tSAPISID\tback\n`);
  s.close(run, true);
  assert.equal(s.status().saved, false);
});

test('an unreadable file says so and is never handed to yt-dlp', () => {
  const dir = tmpDir();
  const s = createCookieStore({ dir, seal, now: () => now });
  s.save(paste);
  fs.writeFileSync(path.join(dir, 'yt-cookies.bin'), Buffer.from([9, 9]));
  const st = s.status();
  assert.equal(st.saved, false);
  assert.ok(st.problem);
  assert.equal(s.openFor('https://youtu.be/x'), null);
});

test('--cookies goes before the URL separator', () => {
  assert.deepEqual(withCookies(['-f', 'x', '--', 'https://youtu.be/a'], 'C:/c.txt'), ['-f', 'x', '--cookies', 'C:/c.txt', '--', 'https://youtu.be/a']);
  assert.deepEqual(withCookies(['a', '--', 'u'], null), ['a', '--', 'u']);
  assert.equal(forUrl('https://music.youtube.com/watch?v=1'), true);
  assert.equal(forUrl('https://youtube.com.evil.test/watch?v=1'), false);
});

// YT-COOKIES-TEST-001: export shapes beyond the plain ones, and the Test sign-in button's verdicts.
test('Windows line endings, tabs turned into spaces and other JSON exporters all read', () => {
  const crlf = netscape(line('.youtube.com', 'SAPISID', 'a/b'), line('.youtube.com', 'PREF', 'x')).replace(/\n/g, '\r\n') + '\r\n';
  const a = parseCookies(crlf, now);
  assert.equal(a.count, 2);
  assert.ok(!a.text.includes('\r'));
  assert.equal(parseCookies(netscape(line('.youtube.com', 'SAPISID', 'a/b')).replace(/\t/g, '   '), now).count, 1);
  assert.equal(parseCookies(line('.youtube.com', 'SAPISID', 'a/b').replace(/\t/g, ' '), now).count, 1);
  const pw = parseCookies(JSON.stringify({ cookies: [{ name: 'SAPISID', value: 'p', domain: '.youtube.com', path: '/', expires: later }, { name: 'PREF', value: 'x', domain: '.youtube.com', expires: -1 }] }), now);
  assert.equal(pw.count, 2);
  assert.equal(pw.authExpiresAt, later * 1000);
  assert.equal(parseCookies(JSON.stringify([{ name: '__Secure-3PAPISID', value: 's', domain: '.youtube.com', expiry: later }]), now).count, 1);
});

const rotated = 'WARNING: [youtube] The provided YouTube account cookies are no longer valid. They have likely been rotated in the browser as a security measure.\nERROR: [youtube] Tq92D6wQ1mg: Sign in to confirm your age. This video may be inappropriate for some users.\n';

test('yt-dlp\'s words become one verdict', () => {
  assert.equal(classifyTest(false, rotated), 'rotated');
  assert.equal(classifyTest(false, 'ERROR: [youtube] x: Sign in to confirm your age.'), 'age_unverified');
  assert.equal(classifyTest(false, 'ERROR: [youtube] x: Sign in to confirm you’re not a bot.'), 'bot');
  assert.equal(classifyTest(false, 'ERROR: [youtube] x: Video unavailable'), 'gone');
  assert.equal(classifyTest(false, 'ERROR: Unable to download webpage: getaddrinfo failed'), 'network');
  assert.equal(classifyTest(true, 'Tq92D6wQ1mg\n'), 'works');
});

test('the test runs yt-dlp with a private copy of the sign-in and keeps what YouTube refreshed', async () => {
  const s = createCookieStore({ dir: tmpDir(), seal, now: () => now });
  assert.equal((await testSignIn(s, async () => ({ code: 0, output: '' }))).verdict, 'none');
  s.save(paste);
  const seen = [];
  const r = await testSignIn(s, async (args) => {
    seen.push(args);
    const file = args[args.indexOf('--cookies') + 1];
    assert.ok(fs.readFileSync(file, 'utf8').includes('secret-a'));
    fs.writeFileSync(file, `# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t${later}\tSAPISID\trefreshed\n`);
    return { code: 0, output: 'Tq92D6wQ1mg\n' };
  }, () => now);
  assert.equal(r.ok, true);
  assert.equal(r.tested_at, now);
  assert.deepEqual(seen[0].slice(-2), ['--', TEST_VIDEOS[0]]);
  assert.ok(!seen[0].includes('--extractor-args'), 'the default clients, as signed-in playback');
  assert.equal(fs.existsSync(seen[0][seen[0].indexOf('--cookies') + 1]), false, 'the private copy is deleted');
  const run = s.openFor('https://youtu.be/x');
  assert.ok(fs.readFileSync(run.path, 'utf8').includes('refreshed'));
  s.close(run, false);
});

test('rotated cookies are reported, a vanished test video tries the next, and nothing is stored from a failure', async () => {
  const s = createCookieStore({ dir: tmpDir(), seal, now: () => now });
  s.save(paste);
  const urls = [];
  const r = await testSignIn(s, async (args) => {
    urls.push(args.at(-1));
    const file = args[args.indexOf('--cookies') + 1];
    fs.writeFileSync(file, `.youtube.com\tTRUE\t/\tTRUE\t${later}\tSAPISID\tbad\n`);
    return urls.length === 1 ? { code: 1, output: 'ERROR: [youtube] x: Video unavailable' } : { code: 1, output: rotated };
  });
  assert.deepEqual(urls, TEST_VIDEOS);
  assert.equal(r.verdict, 'rotated');
  assert.match(r.message, /private \(incognito\) window/);
  const run = s.openFor('https://youtu.be/x');
  assert.ok(fs.readFileSync(run.path, 'utf8').includes('secret-a'));
  s.close(run, false);
});

test('YT-SIGNIN-FAST-001: a signed-in run keeps yt-dlp\'s challenge cache; an anonymous one does not', () => {
  const args = ['--ignore-config', '--no-cache-dir', '-f', 'x', '--', 'https://www.youtube.com/watch?v=abc'];
  const signed = withCookies(args, 'C:/c.txt', 'node:C:/jPlay.exe', 'C:/cache');
  assert.ok(!signed.includes('--no-cache-dir'));
  assert.deepEqual(signed.slice(signed.indexOf('--cache-dir'), signed.indexOf('--cache-dir') + 2), ['--cache-dir', 'C:/cache']);
  assert.ok(signed.indexOf('--cookies') < signed.indexOf('--'));
  assert.deepEqual(withCookies(args, null, 'node:x', 'C:/cache'), args);
  assert.ok(withCookies(args, 'C:/c.txt', null, null).includes('--no-cache-dir'));
});

test('account-keyed sign-ins persist independently and any one can be removed', () => {
  const dir = tmpDir();
  const store = createCookieAccounts({ dir, seal, now: () => now });
  assert.equal(store.save('SAPISID=legacy-one').saved, true);
  store.setActive('accountA1');
  assert.equal(store.save('SAPISID=alpha-one; SID=alpha', 'accountA1').saved, true);
  assert.equal(store.save('SAPISID=bravo-two; SID=bravo', 'accountB2').saved, true);
  assert.ok(store.statuses().accounts.accountA1.saved && store.statuses().accounts.accountB2.saved);
  const reopened = createCookieAccounts({ dir, seal, now: () => now });
  assert.equal(reopened.active(), 'accountA1');
  assert.equal(reopened.status('accountA1').saved, true);
  assert.equal(reopened.status('accountB2').saved, true);
  const run = reopened.openFor('https://www.youtube.com/watch?v=abc');
  assert.ok(run && fs.readFileSync(run.path, 'utf8').includes('alpha-one'));
  reopened.close(run, false);
  reopened.clear('accountA1');
  assert.equal(reopened.status('accountA1').saved, false);
  assert.equal(reopened.status('accountB2').saved, true);
  assert.equal(reopened.status().saved, false, 'an active removed account does not silently fall back');
  reopened.setActive(null);
  assert.equal(reopened.status().saved, true, 'the legacy sign-in is still intact');
});
