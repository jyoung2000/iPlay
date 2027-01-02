'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./linked-audio.test.cjs');
const { randomBytes } = require('node:crypto');
const cookieOf = (response) => (response.headers.getSetCookie?.()[0] || response.headers.get('set-cookie') || '').split(';')[0];

async function profile(t, lifecycle = {}) {
  const base = await fixture(t, null, lifecycle);
  const home = await fetch(base + '/', { headers: { 'X-jPlay': 'guest' } });
  const guest = cookieOf(home);
  const password=randomBytes(18).toString('base64url');
  const reg = await fetch(base + '/hub/account', {
    method: 'POST', headers: { 'X-jPlay': 'guest', Origin: base, 'Content-Type': 'application/json', Cookie: guest },
    body: JSON.stringify({ action: 'register', name: 'Accounts tester', email: randomBytes(7).toString('hex') + '@example.test', password }),
  });
  const { mode } = await reg.json();
  const cookie = cookieOf(reg);
  const post = (route, body) => fetch(base + route, {
    method: 'POST', headers: { 'X-JPlay': mode, Origin: base, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  return { base, post, cookie, mode, password };
}

test('profile YouTube accounts route persists unlimited accounts, revisions, selection, auto-switch and removal', async (t) => {
  const { base, post } = await profile(t);
  const list = await post('/hub/youtube-accounts', { action: 'list' });
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), { rev: 0, accounts: [], tombstones: [], activeId: null, autoSwitch: true, spread: false, lastAutoSwitch: null });

  let snap = await (await post('/hub/youtube-accounts', { action: 'add', rev: 0, label: 'First' })).json();
  assert.equal(snap.rev, 1);
  assert.equal(snap.activeId, snap.accounts[0].id);
  const ids = [snap.accounts[0].id];
  for (let i = 2; i <= 8; i++) {
    snap = await (await post('/hub/youtube-accounts', { action: 'add', rev: snap.rev, label: `Account ${i}` })).json();
    ids.push(snap.accounts.at(-1).id);
  }
  assert.equal(snap.accounts.length, 8, 'no fixed account cap');
  assert.ok(!JSON.stringify(snap).match(/cookie|token|secret/i));

  const conflict = await post('/hub/youtube-accounts', { action: 'add', rev: 1, label: 'Stale' });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).snapshot.rev, snap.rev);

  const selected = await post('/hub/youtube-accounts', { action: 'select', rev: snap.rev, accountId: ids[4] });
  assert.equal(selected.status, 200);
  snap = await selected.json();
  assert.equal(snap.activeId, ids[4]);

  const off = await (await post('/hub/youtube-accounts', { action: 'auto-switch', rev: snap.rev, enabled: false })).json();
  assert.equal(off.autoSwitch, false);
  const blocked = await post('/hub/youtube-accounts', { action: 'switch', rev: off.rev, fromAccountId: ids[4], toAccountId: ids[5] });
  assert.equal(blocked.status, 400);
  const on = await (await post('/hub/youtube-accounts', { action: 'auto-switch', rev: off.rev, enabled: true })).json();
  const split = await (await post('/hub/youtube-accounts', { action: 'spread', rev: on.rev, enabled: true })).json();
  assert.equal(split.spread, true);
  const noSplit = await (await post('/hub/youtube-accounts', { action: 'spread', rev: split.rev, enabled: false })).json();
  assert.equal(noSplit.spread, false);
  const labelled = await (await post('/hub/youtube-accounts', { action: 'rename', rev: noSplit.rev, accountId: ids[4], label: 'Main', email: 'main@example.com' })).json();
  assert.equal(labelled.accounts.find((a) => a.id === ids[4]).label, 'Main');
  assert.equal(labelled.accounts.find((a) => a.id === ids[4]).email, 'main@example.com');
  const switched = await (await post('/hub/youtube-accounts', { action: 'switch', rev: labelled.rev, fromAccountId: ids[4], toAccountId: ids[5], platform: 'android', reason: 'rate-limited' })).json();
  assert.equal(switched.activeId, ids[5]);
  assert.equal(switched.lastAutoSwitch.from, ids[4]);
  assert.equal(switched.lastAutoSwitch.to, ids[5]);

  const health = await (await post('/hub/youtube-accounts', {
    action: 'health', rev: switched.rev, accountId: ids[5], platform: 'android', state: 'temporarily_unavailable', scope: 'account', cooldownUntil: Date.now() + 60_000,
  })).json();
  assert.equal(health.accounts.find((a) => a.id === ids[5]).health.android.state, 'temporarily_unavailable');
  assert.ok(health.accounts.find((a) => a.id === ids[5]).health.android.cooldownUntil > Date.now());

  const removed = await (await post('/hub/youtube-accounts', { action: 'remove', rev: health.rev, accountId: ids[5] })).json();
  assert.equal(removed.accounts.length, 7);
  assert.equal(removed.tombstones.at(-1).id, ids[5]);
  assert.notEqual(removed.activeId, ids[5], 'removal picks a remaining active account');
  assert.ok(removed.accounts.some((a) => a.id === ids[4]), 'other accounts remain');
  assert.ok(removed.accounts.some((a) => a.id === ids[7]));

  const guest = await fetch(base + '/hub/youtube-accounts', { method: 'POST', headers: { 'X-JPlay': 'guest', Origin: base, 'Content-Type': 'application/json' }, body: '{"action":"list"}' });
  assert.ok([401, 403].includes(guest.status), 'guests do not edit shared account metadata');
});


test('admin YouTube accounts can connect several Google logins and automatically switch after a user-specific rate limit', async (t) => {
  const lifecycle = {
    admin: randomBytes(18).toString('base64url'),
    youtube: async (address, options) => {
      const url = new URL(address);
      if (url.hostname === 'oauth2.googleapis.com') {
        if (options.body.get('grant_type') === 'authorization_code') {
          const n = String(options.body.get('code')).includes('two') ? 2 : 1;
          return Response.json({ scope: 'openid email https://www.googleapis.com/auth/youtube.readonly', access_token: 'access-' + n, refresh_token: 'refresh-' + n, expires_in: 3600 });
        }
        const token = String(options.body.get('refresh_token') || '');
        const n = token.endsWith('-2') ? 2 : 1;
        return Response.json({ scope: 'https://www.googleapis.com/auth/youtube.readonly', access_token: 'access-' + n, expires_in: 3600 });
      }
      if (url.hostname === 'openidconnect.googleapis.com' && url.pathname === '/v1/userinfo') {
        if (options.headers.Authorization === 'Bearer access-1') return Response.json({ email: 'first@example.com' });
        if (options.headers.Authorization === 'Bearer access-2') return Response.json({ email: 'second@example.com' });
      }
      if (options.headers.Authorization === 'Bearer access-1') {
        if (url.pathname.endsWith('/search')) return Response.json({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, { status: 403 });
        return Response.json({ items: [] });
      }
      if (options.headers.Authorization === 'Bearer access-2') {
        if (url.pathname.endsWith('/search')) return Response.json({ items: [{ id: { videoId: 'fixture0001' } }] });
        return Response.json({ items: [{ id: 'fixture0001', status: { privacyStatus: 'public', uploadStatus: 'processed' }, snippet: { title: 'Fixture', channelTitle: 'Studio', channelId: 'UC' + '1'.repeat(22) }, contentDetails: { duration: 'PT2M' } }] });
      }
      throw Error('Unexpected YouTube request');
    },
  };
  const base = await fixture(t, null, lifecycle);
  const guest = await fetch(base);
  const guestCookie = cookieOf(guest);
  const headers = { 'X-JPlay': 'guest', Origin: base, 'Content-Type': 'application/json', Cookie: guestCookie };
  const adminPost = async (body) => {
    const response = await fetch(base + '/hub/admin', { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    return { reply: await response.json(), cookie: cookieOf(response) };
  };
  await adminPost({ action: 'unlock', password: lifecycle.admin });
  await adminPost({ action: 'youtube', clientId: 'catalog.apps.googleusercontent.com', clientSecret: randomBytes(18).toString('base64url') });
  let snap = (await adminPost({ action: 'youtube-accounts', operation: 'list' })).reply;
  assert.equal(snap.accounts.length, 0);
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'add', rev: snap.rev, label: 'First Google' })).reply;
  const first = snap.added.id;
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'add', rev: snap.rev, label: 'Second Google' })).reply;
  const second = snap.added.id;
  assert.equal(snap.accounts.length, 2);
  assert.equal(snap.activeId, first);
  assert.equal(snap.autoSwitch, true);

  const connect = async (accountId, code) => {
    const connected = await adminPost({ action: 'youtube-signin', operation: 'connect', accountId });
    const state = new URL(connected.reply.url).searchParams.get('state');
    const callback = await fetch(base + '/hub/youtube/return?code=' + code + '&state=' + state, { headers: { Cookie: connected.cookie } });
    assert.equal(callback.status, 200);
  };
  await connect(first, 'code-one');
  await connect(second, 'code-two');
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'list' })).reply;
  assert.deepEqual(snap.accounts.map((a) => a.connected), [true, true]);
  assert.deepEqual(snap.accounts.map((a) => a.email), ['first@example.com', 'second@example.com']);
  assert.ok(snap.accounts.every(a => a.connectionId && a.connectionId.length === 43));
  const stale = await fetch(base + '/hub/admin', { method:'POST', headers, body:JSON.stringify({
    action:'youtube-accounts',operation:'select',accountId:second,rev:snap.rev-1,
  }) });
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).code,'youtube-accounts-conflict');

  const search = async (query) => {
    const response = await fetch(base + '/hub/youtube-public', { method: 'POST', headers, body: JSON.stringify({ query, limit: 10 }) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const probe = (operation,rev=snap.rev) => adminPost({ action:'youtube-accounts',operation,accountId:first,rev });
  assert.equal(snap.accounts[0].diagnostics.requestsToday,0);
  const staleTest=await fetch(base+'/hub/admin',{method:'POST',headers,body:JSON.stringify({
    action:'youtube-accounts',operation:'test',accountId:first,rev:snap.rev-1,
  })});
  assert.equal(staleTest.status,409);
  snap=(await probe('test')).reply;
  assert.ok(snap.accounts[0].diagnostics.lastSuccess);
  assert.equal(snap.accounts[0].diagnostics.requestsToday,1);
  assert.equal(snap.accounts[1].diagnostics.requestsToday,0);
  // Exercise rate-limit failover with both accounts used. Otherwise the unused
  // account would get the first request and never trigger the simulated 403.
  await adminPost({action:'youtube-accounts',operation:'test',accountId:second,rev:snap.rev});
  const found=await search('first query');
  assert.equal(found.status,'ok');
  assert.deepEqual(found.items.map((x) => x.id), ['fixture0001']);
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'list' })).reply;
  assert.equal(snap.activeId, second, 'active account moves to the next signed-in account');
  assert.equal(snap.lastAutoSwitch.from, first);
  assert.equal(snap.lastAutoSwitch.to, second);
  assert.equal(snap.lastAutoSwitch.reason,'rate-limited');
  assert.equal(snap.accounts.find((a) => a.id === first).health.docker.state, 'temporarily_unavailable');

  snap = (await adminPost({ action: 'youtube-accounts', operation: 'select', rev: snap.rev, accountId: first })).reply;
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'auto-switch', rev: snap.rev, enabled: false })).reply;
  assert.equal(snap.autoSwitch, false);
  assert.deepEqual((await search('second query')).items, []);
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'list' })).reply;
  assert.equal(snap.activeId, first, 'automatic switching off keeps the active account');
  assert.equal(snap.accounts[0].diagnostics.requestsToday,2);
  assert.equal(snap.accounts[1].diagnostics.requestsToday,3,'one probe, one search and one details request');
  snap=(await probe('retry')).reply;
  assert.equal(snap.accounts[0].diagnostics.cooldownUntil,undefined);
  assert.equal(snap.accounts[0].diagnostics.requestsToday,3);
  assert.equal(snap.accounts[0].health.docker.state,'available');

  snap = (await adminPost({ action: 'youtube-accounts', operation: 'remove', rev: snap.rev, accountId: second })).reply;
  assert.equal(snap.accounts.length, 1);
  assert.equal(snap.activeId, first);
});

test('split searches rotate the starting Google account across signed-in accounts', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const log = path.join(os.tmpdir(), 'jplay-spread-' + randomBytes(8).toString('hex') + '.log');
  t.after(() => fs.rmSync(log, { force: true }));
  const source = `async (address, options) => {
    const url = new URL(address);
    if (url.hostname === 'oauth2.googleapis.com') {
      if (options.body.get('grant_type') === 'authorization_code') {
        const n = String(options.body.get('code')).includes('two') ? 2 : 1;
        return Response.json({ scope: 'https://www.googleapis.com/auth/youtube.readonly', access_token: 'spread-' + n, refresh_token: 'spread-refresh-' + n, expires_in: 3600 });
      }
      const n = String(options.body.get('refresh_token') || '').endsWith('-2') ? 2 : 1;
      return Response.json({ scope: 'https://www.googleapis.com/auth/youtube.readonly', access_token: 'spread-' + n, expires_in: 3600 });
    }
    const auth = options.headers.Authorization;
    if (auth !== 'Bearer spread-1' && auth !== 'Bearer spread-2') throw Error('Unexpected YouTube credential');
    const n = auth.endsWith('1') ? '1' : '2';
    if (url.pathname.endsWith('/search')) {
      require('node:fs').appendFileSync(LOG, n + String.fromCharCode(10));
      return Response.json({ items: [{ id: { videoId: 'spread0000' + n } }] });
    }
    const id = url.searchParams.get('id')?.split(',')[0] || 'spread0000' + n;
    return Response.json({ items: [{ id, status: { privacyStatus: 'public', uploadStatus: 'processed' },
      snippet: { title: 'Split', channelTitle: 'Studio', channelId: 'UC' + '1'.repeat(22) }, contentDetails: { duration: 'PT2M' } }] });
  }`.replaceAll('LOG', JSON.stringify(log));
  const youtube = async () => { throw Error('injected mock'); };
  Object.defineProperty(youtube, 'toString', { value: () => source });
  const lifecycle = { admin: randomBytes(18).toString('base64url'), youtube };
  const base = await fixture(t, null, lifecycle);
  const guest = await fetch(base);
  const cookie = cookieOf(guest);
  const headers = { 'X-JPlay': 'guest', Origin: base, 'Content-Type': 'application/json', Cookie: cookie };
  const adminPost = async (body) => {
    const response = await fetch(base + '/hub/admin', { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    return { reply: await response.json(), cookie: cookieOf(response) };
  };
  const used = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split(String.fromCharCode(10)).filter(Boolean) : [];
  await adminPost({ action: 'unlock', password: lifecycle.admin });
  await adminPost({ action: 'youtube', clientId: 'spread.apps.googleusercontent.com', clientSecret: randomBytes(18).toString('base64url') });
  let snap = (await adminPost({ action: 'youtube-accounts', operation: 'list' })).reply;
  assert.equal(snap.spread, false);
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'add', rev: snap.rev, label: 'First Google' })).reply;
  const first = snap.added.id;
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'add', rev: snap.rev, label: 'Second Google' })).reply;
  const second = snap.added.id;
  const connect = async (accountId, code) => {
    const connected = await adminPost({ action: 'youtube-signin', operation: 'connect', accountId });
    const state = new URL(connected.reply.url).searchParams.get('state');
    const callback = await fetch(base + '/hub/youtube/return?code=' + code + '&state=' + state, { headers: { Cookie: connected.cookie } });
    assert.equal(callback.status, 200);
  };
  await connect(first, 'code-one');
  await connect(second, 'code-two');
  const search = async (query) => {
    const response = await fetch(base + '/hub/youtube-public', { method: 'POST', headers, body: JSON.stringify({ query, limit: 10 }) });
    assert.equal(response.status, 200);
    return response.json();
  };
  await search('plain one');
  assert.deepEqual(used(), ['1'], 'a tie starts on the active account');
  fs.writeFileSync(log, '');
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'spread', rev: snap.rev, enabled: true })).reply;
  assert.equal(snap.spread, true);
  for (const query of ['split one', 'split two', 'split three', 'split four']) {
    const result = await search(query);
    assert.equal(result.items.length, 1);
  }
  assert.deepEqual(used(), ['2', '1', '2', '1'], 'start on the unused account, then rotate from the actual selection');
  snap = (await adminPost({ action: 'youtube-accounts', operation: 'spread', rev: snap.rev, enabled: false })).reply;
  assert.equal(snap.spread, false);
  fs.writeFileSync(log, '');
  await search('plain two');
  assert.deepEqual(used(), ['1'], 'turning splitting off returns to the active account');
});

test('a profile Google connection stores the signed-in email and keeps the account working', async (t) => {
  const lifecycle = {
    admin: randomBytes(18).toString('base64url'),
    youtube: async (address, options) => {
      const url = new URL(address);
      if (options.body?.get('code') === 'partial') return Response.json({scope:'openid email',access_token:'test-access',refresh_token:'test-refresh'});
      if (url.hostname === 'oauth2.googleapis.com') {
        return Response.json({ scope: 'openid email https://www.googleapis.com/auth/youtube.readonly',
          access_token: 'profile-access', refresh_token: 'profile-refresh', expires_in: 3600 });
      }
      if (url.hostname === 'openidconnect.googleapis.com') return Response.json({ email: 'profile@example.com' });
      if(url.pathname.endsWith('/search')&&options.headers['X-Goog-Api-Key']&&!options.headers.Authorization)
        return Response.json({items:[]});
      if(url.pathname.endsWith('/channels') && url.searchParams.get('mine')==='true' && options.headers.Authorization==='Bearer profile-access')
        return Response.json({items:[{id:'PRIVATE'}]});
      throw Error('Unexpected YouTube request');
    },
  };
  const { base, post, cookie, mode, password } = await profile(t, lifecycle);
  const admin = (body) => fetch(base + '/hub/admin', {
    method: 'POST', headers: { 'X-jPlay': mode, Origin: base, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  let res = await admin({ action: 'unlock', password: lifecycle.admin });
  assert.equal(res.status, 200);
  res = await admin({ action: 'youtube', clientId: 'profile.apps.googleusercontent.com', clientSecret: randomBytes(18).toString('base64url') });
  assert.equal(res.status, 200);
  let snap = await (await post('/hub/youtube-accounts', { action: 'add', rev: 0, label: 'Profile Google' })).json();
  const accountId = snap.accounts[0].id;
  const begin = () => post('/hub/youtube', { action:'connect',accountId });
  const partial = await begin();
  const params = new URL((await partial.json()).url).searchParams;
  const denied = await fetch(base + '/hub/youtube/return?code=partial&state='+params.get('state')+'&error_description=PRIVATE', {
    headers:{Cookie:cookieOf(partial)},
  });
  assert.equal(denied.status,400);
  const message = await denied.text();
  assert.match(message,/read-only YouTube access/);
  assert.ok(!message.includes('PRIVATE') && !message.includes(params.get('state')));
  assert.equal((await (await post('/hub/youtube-accounts',{action:'list'})).json()).accounts[0].connected,false);
  const connect = await begin();
  assert.equal(connect.status, 200);
  const connected = await connect.json();
  const binding = cookieOf(connect);
  const state = new URL(connected.url).searchParams.get('state');
  const callback = await fetch(base + '/hub/youtube/return?code=profile-code&state=' + state, {
    headers: { 'X-jPlay': mode, Cookie: binding },
  });
  assert.equal(callback.status, 200);
  snap = await (await post('/hub/youtube-accounts', { action: 'list' })).json();
  assert.equal(snap.accounts[0].email, 'profile@example.com');
  assert.equal(snap.accounts[0].connected, true);
  const ask=async action=>{
    const r=await post('/hub/youtube',{action,accountId});
    assert.equal(r.status,200);
    const data=await r.json();
    assert.doesNotMatch(JSON.stringify(data),/PRIVATE|profile-access|profile-refresh/);
    return data;
  };
  assert.deepEqual((await ask('status')).diagnostics,{requestsToday:0,inFlight:0});
  const tested=await ask('test');
  assert.ok(tested.diagnostics.lastSuccess);
  assert.deepEqual(await ask('status'),tested);
  assert.equal((await ask('retry')).diagnostics.requestsToday,2);
  assert.equal((await post('/hub/youtube',{action:'test',accountId:'wrong_account'})).status,400);
  const {code}=await (await post('/hub/ticket',{})).json();
  const {secret,library}=await (await fetch(base+'/hub/pair',{method:'POST',headers:{'X-jPlay':'1'},
    body:JSON.stringify({code,syncKey:randomBytes(32).toString('base64url')})})).json();
  const native=(route,body)=>fetch(base+'/hub/'+route,{method:'POST',headers:{'X-jPlay':'1','X-Forwarded-Proto':'https',
    authorization:'Bearer '+secret},body:JSON.stringify(body)});
  const phone=await (await native('youtube',{action:'status',accountId,library})).json();
  assert.equal(phone.connected,false,'a linked phone does not borrow browser OAuth');
  assert.equal(phone.diagnostics.requestsToday,0);
  for(const platform of ['android','windows']){
    const headers={'X-jPlay':'1','X-Forwarded-Proto':'https'};
    const login=await fetch(base+'/hub/native-login',{method:'POST',headers,body:JSON.stringify({
      name:'Accounts tester',password,platform,syncKey:randomBytes(32).toString('base64url')})});
    const signed=await login.json();
    const result=await fetch(base+'/hub/youtube',{method:'POST',headers:signed.mode?{'X-jPlay':signed.mode,Origin:base,Cookie:'jp='+signed.secret}:{...headers,authorization:'Bearer '+signed.secret},
      body:JSON.stringify({action:'status',library,accountId})});
    assert.equal(result.status,200,platform);
    assert.equal((await result.json()).connectionId,tested.connectionId,platform);
  }
  assert.equal((await native('youtube',{action:'test',accountId,library:'wrong'})).status,403);
  assert.deepEqual(await (await native('youtube-public',{query:'Example',limit:2,background:true})).json(),{items:[],status:'disabled'});
  const apiKey=randomBytes(24).toString('base64url');
  assert.equal((await admin({action:'youtube',apiKey,publicCatalog:true})).status,200);
  assert.deepEqual(await (await native('youtube-public',{query:'Example',limit:2,background:true})).json(),{items:[],status:'empty'});
  assert.deepEqual(await (await native('youtube-public',{query:'EXAMPLE',limit:2})).json(),{items:[],status:'empty',cached:true});
  assert.equal((await native('youtube-public',{query:'Example',limit:2,background:'no'})).status,400);
});

test('Android, Windows and browser reuse one verified public Music lookup through the real hub after restart',async t=>{
  const lifecycle={admin:randomBytes(18).toString('base64url'),youtube:async address=>{
    if(new URL(address).pathname.endsWith('/search'))return Response.json({items:[{id:{videoId:'fixture0001'}}]});
    return Response.json({items:[{id:'fixture0001',status:{privacyStatus:'public',uploadStatus:'processed'},
      snippet:{title:'Fixture',channelTitle:'Studio - Topic',channelId:'UC'+'1'.repeat(22)},contentDetails:{duration:'PT2M'}}]});
  }};
  const account=await profile(t,lifecycle);
  let base=account.base;
  const guest=cookieOf(await fetch(base));
  async function admin(body){
    const resp=await fetch(base+'/hub/admin',{method:'POST',headers:{'X-JPlay':'guest',Origin:base,
      'Content-Type':'application/json',Cookie:guest},body:JSON.stringify(body)});
    assert.equal(resp.status,200);
  }
  await admin({action:'unlock',password:lifecycle.admin});
  await admin({action:'youtube',apiKey:randomBytes(24).toString('base64url'),publicCatalog:true});
  const ask=async (platform,query)=>{
    const client=await (await fetch(base+'/hub/native-login',{method:'POST',headers:{'X-jPlay':'1','X-Forwarded-Proto':'https'},
      body:JSON.stringify({name:'Accounts tester',password:account.password,platform,syncKey:randomBytes(32).toString('base64url')})})).json();
    const headers=client.mode?{'X-jPlay':client.mode,Origin:base,Cookie:'jp='+client.secret}
      :{'X-jPlay':'1',Authorization:'Bearer '+client.secret};
    const resp=await fetch(base+'/hub/youtube-public',{method:'POST',headers:{...headers,'X-Forwarded-Proto':'https'},
      body:JSON.stringify({query,limit:5,background:true})});
    assert.equal(resp.status,200);
    return resp.json();
  };
  const android=await ask('android','Studio Fixture');
  assert.equal(android.status,'ok');
  assert.equal(android.items[0].id,'fixture0001');
  const browser=await (await account.post('/hub/youtube-public',{query:' studio  fixture ',limit:10})).json();
  assert.deepEqual(browser,{...android,cached:true});
  const verify=db=>{
    assert.equal(db.prepare('select count(*) n from youtube_public_requests').get().n,1);
    assert.equal(db.prepare('select count(*) n from youtube_lookup_cache').get().n,1);
  };
  base=await lifecycle.restart(verify);
  assert.deepEqual(await ask('windows','STUDIO FIXTURE'),browser);
  await lifecycle.restart(verify);
});

test('Android, Windows and browser password sessions share one library and no speaker state', async t=>{
  const {base,post,password}=await profile(t,{youtube:async()=>Response.json({items:[]})});
  const native=async(platform,pass=password)=>fetch(base+'/hub/native-login',{method:'POST',
    headers:{'X-jPlay':'1','X-Forwarded-Proto':'https'},body:JSON.stringify({
      name:'Accounts tester',password:pass,platform,syncKey:randomBytes(32).toString('base64url')})});
  assert.equal((await native('android','incorrect password')).status,401);
  const phone=await (await native('android')).json();
  const pc=await (await native('windows')).json();
  const localLogin=platform=>fetch(base+'/hub/native-login',{method:'POST',headers:{'X-jPlay':'1'},
    body:JSON.stringify({name:'Accounts tester',password,platform})});
  assert.equal((await localLogin('android')).status,403);
  assert.equal((await (await localLogin('windows')).json()).library,pc.library);
  const {library}=await (await post('/hub/info',{})).json();
  assert.ok(library);
  assert.equal(phone.library,library);
  assert.equal(pc.library,library);
  const send=async(session,route,input)=>{
    const headers=session.mode?{'X-jPlay':session.mode,Origin:base,Cookie:'jp='+session.secret}
      :{'X-jPlay':'1',Authorization:'Bearer '+session.secret};
    const reply=await fetch(base+'/hub/'+route,{method:'POST',headers:{...headers,'X-Forwarded-Proto':'https'},body:JSON.stringify(input)});
    assert.equal(reply.status,200,route);
    return reply.json();
  };
  const preferences={mix:30,eq:{presetId:'custom',gains:[1,2,3]},algorithms:[{id:'one'}],active_algorithm:'one',preload_count:20};
  const queue={seeds:[],result:{items:['a','b'].map(key=>({track:{key,title:key}}))}};
  const delta={library,since:0,changes:{},events:[],radio:{},preferencesVersion:3};
  const events=[{event_id:'heard-a',key:'a',kind:'complete',ts:100}];
  await send(phone,'sync',{...delta,events,changes:{preferences:{...preferences,volume:0.2,muted:true},queue},
    radio:{filters:{country:'US',language:'English'}}});
  for(const reply of [await send(pc,'sync',delta),await (await post('/hub/sync',delta)).json()]){
    assert.deepEqual(reply.records.preferences,preferences);
    assert.deepEqual(reply.records.queue,queue);
    assert.deepEqual(reply.feedback,events);
    assert.equal(reply.radio.filters.country,'US');
  }
  const point={session:'listen-1',key:'b',positionMs:12000,durationMs:180000,playing:true,order:['a','b'],heard:['a'],shuffle:false,repeat:'off'};
  await send(pc,'playhead',{action:'claim',library,client:'desktop-1',point});
  const resume=await send(phone,'playhead',{action:'poll',library,client:'mobile-1'});
  assert.equal(resume.point.key,'b');
  assert.ok(resume.point.positionMs>=12000);
  const apiKey=randomBytes(24).toString('base64url');
  const action='search-settings';
  const saved=await send(pc,'youtube-accounts',{action,apiKey});
  assert.equal(saved.hasKey,true);
  assert.deepEqual(await send(phone,'youtube-accounts',{action}),saved);
  assert.ok(!JSON.stringify(saved).includes(apiKey));
  assert.equal((await send(phone,'youtube-public',{query:'test',limit:2})).status,'empty');
  assert.equal((await send(phone,'youtube-accounts',{action,apiKey:''})).hasKey,false);
  assert.equal((await send(pc,'youtube-public',{query:'test',limit:2})).status,'disabled');
});
