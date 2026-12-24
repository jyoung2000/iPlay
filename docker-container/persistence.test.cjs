const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {verifyProfile}=require('./profile.test.cjs');
const key=()=>randomBytes(18).toString('hex');
test('profile and library survive stop/start and replacement of the Docker container',{skip:process.env.JPLAY_SMOKE!=='1',timeout:100000},async t=>{
  const name='jplay-persistence-'+key(),volume=name+'-data';
  const admin=key(),image=process.env.JPLAY_PROFILE_IMAGE||'jplay:0.20.144';
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{...process.env,JPLAY_ADMIN_PASSWORD:admin}}).trim();
  let created=false;
  assert.equal(docker('volume','create',volume),volume);
  t.after(()=>{if(created)docker('rm','-f',name);docker('volume','rm',volume)});
  docker('run','--rm','--network','none','--user','0','-v',volume+':/data',image,'chown','1000:1000','/data');
  function create(){
    const id=docker('run','-d','--name',name,'--read-only','--tmpfs','/tmp','-e','JPLAY_ADMIN_PASSWORD',
      '-p','127.0.0.1::4546','-v',volume+':/data',image);
    created=true;
    return id;
  }
  async function ready(){
    const base='http://'+docker('port',name,'4546/tcp');
    for(let i=0;i<60;i++){
      try{
        const res=await fetch(base+'/healthz',{signal:AbortSignal.timeout(1500)});
        if(res.ok&&(await res.json()).ready)return base;
      }catch{}
      await new Promise(r=>setTimeout(r,200));
    }
    throw Error('Startup failed');
  }
  const first=create();
  await verifyProfile(await ready(),admin,async replace=>{
    docker('stop',name);
    if(replace){
      docker('rm',name);created=false;
      assert.notEqual(create(),first);
    }else{
      docker('start',name);
      assert.equal(docker('inspect','--format','{{.Id}}',name),first);
    }
    return ready();
  });
});
