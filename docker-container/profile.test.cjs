'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const key=()=>randomBytes(18).toString('hex');

// Exercise the same HTTP and SQLite contracts on loopback and in the built image.
// The caller changes the process/container while retaining only the data directory.
async function verifyProfile(base,admin,restart,{loopback=false}={}){
  const name='Durable',displayName='River Blue',oldEmail='before@example.com',email='river@example.com';
  const oldPassword=key(),newPassword=key();
  const changes={mood_manual:['rock'],'playlist:mine':{name:'Mine',id:'mine',entries:[]},preferences:{adventurous:0.7}};

  async function browser(){
    const page=await fetch(base);
    assert.equal(page.status,200);
    let cookie=page.headers.get('set-cookie').split(';')[0],mode='guest';
    await page.arrayBuffer();
    const post=async(action,payload={},status=200)=>{
      const res=await fetch(base+'/hub/'+action,{method:'POST',headers:{cookie,origin:base,'X-jPlay':mode},body:JSON.stringify(payload)});
      assert.equal(res.status,status,action+' '+(payload.action||''));
      const text=await res.text();
      if(status!==200)return;
      if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];
      const data=JSON.parse(text);
      if(action==='account')mode=data.mode;
      return data;
    };
    post.photo=async(token,status=200,type="image/png")=>{
      const res=await fetch(base+'/hub/avatar/'+token,{headers:{cookie}});
      assert.equal(res.status,status,'avatar image');
      const bytes=Buffer.from(await res.arrayBuffer());
      if(status!==200)return;
      assert.equal(res.headers.get('content-type'),type);
      return bytes;
    };
    return post;
  }

  const user=await browser();
  await user('account',{action:'register',name,email:oldEmail,password:oldPassword});
  const {library,avatar:initialAvatar}=await user('info');
  await user('sync',{since:0,library,changes,events:[]});
  await user('name',{name:displayName});
  await user('email',{email});
  await user('password',{password:newPassword});
  await user('avatar',{avatar:'headphones'});
  assert.equal((await user('info')).avatar,'headphones');
  assert.equal((await user('export')).avatar,'headphones');
  for(const avatar of ['/images/user.png','https://example.invalid/user.png','pixels:AAAA']){
    await user('avatar',{avatar},400);
  }
  assert.equal((await user('info')).avatar,'headphones');
  await user('avatar',{avatar:'jpeg:AA=='},400);
  await user('avatar',{avatar:'jpeg:'+Buffer.alloc(96*96*4,125).toString('base64')});
  const jpegToken=(await user('info')).avatar;
  const jpeg=await user.photo(jpegToken,200,'image/jpeg');
  assert.equal(jpeg.readUInt16BE(0),0xffd8);
  assert.equal(jpeg.readUInt16BE(jpeg.length-2),0xffd9);
  assert.equal((await user('export')).avatar,'data:image/jpeg;base64,'+jpeg.toString('base64'));
  await user('avatar',{avatar:'pixels:'+Buffer.alloc(96*96*4,100).toString('base64')});
  const {avatar}=await user('info');
  assert.match(avatar,/^photo-[\w-]{43}$/);
  const png=await user.photo(avatar);
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16),96);
  assert.equal(png.readUInt32BE(20),96);

  async function checkProfile(post){
    const info=await post('info');
    assert.equal(info.library,library);
    assert.equal(info.account,displayName);
    assert.equal(info.signInName,name);
    assert.equal(info.email,email);
    assert.equal(info.avatar,avatar);
    assert.equal(info.hasPassword,true);
    assert.deepEqual(await post.photo(avatar),png);
    const data=await post('export');
    assert.equal(data.displayName,displayName);
    assert.equal(data.email,email);
    assert.equal(data.avatar,'data:image/png;base64,'+png.toString('base64'));
    assert.deepEqual(data.records,changes);
  }

  await checkProfile(user);
  const operator=await browser();
  await operator.photo(avatar,403);
  await operator('admin',{action:'users'},403);
  await operator('admin',{action:'unlock',password:newPassword},403);
  assert.equal((await operator('admin',{action:'unlock',password:admin})).admin,true);
  const taste={algorithm:'My mix',adventurous:0.75,popularity:0.25,newness:0.5,genres:['Indie'],artists:['Singer']};
  const presence={tab:'testing',seq:1,state:'playing',title:'Demo',artist:'Singer',taste};
  assert.equal((await user('presence',presence)).ok,true);
  let since,previousBytes=0;
  function checkActivity(row,playing){
    if(playing){
      assert.equal(row.nowPlaying.title,presence.title);
      assert.equal(row.nowPlaying.artist,presence.artist);
      assert.equal(row.nowPlaying.state,presence.state);
    }else assert.equal(row.nowPlaying,null,'an old song must not appear to be playing after restart');
    assert.equal(row.taste.algorithm,taste.algorithm);
    assert.equal(row.taste.adventurous,75);
    assert.equal(row.taste.popularity,25);
    assert.equal(row.taste.newness,50);
    assert.ok(row.taste.genres.includes('Indie'));
    assert.ok(row.taste.artists.includes('Singer'));
    const {usage}=row;
    assert.ok(usage.totalBytes>previousBytes&&usage.totalBytes>=usage.dayBytes);
    assert.ok(usage.dayBytes>=usage.tenMinuteBytes&&usage.tenMinuteBytes>0);
    assert.ok(Number.isSafeInteger(usage.since)&&usage.since>1e12&&usage.lastSeen>=usage.since);
    if(loopback)assert.equal(usage.location,'Local network');
    since??=usage.since;
    assert.equal(usage.since,since);
    previousBytes=usage.totalBytes;
  }
  checkActivity((await operator('admin',{action:'users'})).users[0],true);
  let passwordChangedAt;
  for(const replace of [false,true]){
    base=await restart(replace);
    // Both signed-in and fresh sessions must still refer to the same library.
    await checkProfile(user);
    const fresh=await browser();
    await fresh('account',{action:'login',name,password:oldPassword},401);
    if(replace)await fresh('account',{action:'login',email:oldEmail,password:newPassword},401);
    await fresh('account',{action:'login',...(replace?{email}:{name}),password:newPassword});
    await checkProfile(fresh);
    const {users}=await operator('admin',{action:'users'});
    assert.equal(users.length,1);
    const [row]=users;
    checkActivity(row,false);
    assert.equal(row.displayName,displayName);
    assert.equal(row.name,name);
    assert.equal(row.email,email);
    assert.equal(row.avatar,avatar);
    assert.deepEqual(await operator.photo(row.avatar),png);
    assert.equal(row.hasPassword,true);
    assert.ok(Number.isSafeInteger(row.passwordChangedAt)&&row.passwordChangedAt>0);
    passwordChangedAt??=row.passwordChangedAt;
    assert.equal(row.passwordChangedAt,passwordChangedAt);
    assert.equal(row.allowSaved,false);
    const exposed=new Set(['id','name','displayName','email','avatar','hasPassword','passwordChangedAt','disabled','sessions','usage','nowPlaying','taste','queueGb','queueUsedBytes','queueLimitBytes','allowSaved']);
    assert.deepEqual(Object.keys(row).filter(field=>!exposed.has(field)),[],'Unexpected data in the admin profile');
    assert.ok(![oldPassword,newPassword,admin].some(secret=>JSON.stringify(users).includes(secret)));
  }
  const other=await browser();
  await other.photo(avatar,403);
  await other('account',{action:'register',name:'Other',password:key()});
  await other.photo(avatar,403);
  await user('avatar',{avatar:null});
  assert.equal((await user('info')).avatar??null,initialAvatar??null);
  assert.equal((await user('export')).avatar??null,initialAvatar??null);
  await user.photo(avatar,403);
  await operator.photo(avatar,404);
}
module.exports={verifyProfile};

if(require.main===module)test('profile changes, credentials and library survive two server restarts',{timeout:30000},async t=>{
  const {fixture}=require('./linked-audio.test.cjs');
  const lifecycle={admin:key()};
  const base=await fixture(t,null,lifecycle);
  await verifyProfile(base,lifecycle.admin,()=>lifecycle.restart(),{loopback:true});
});
