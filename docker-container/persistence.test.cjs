const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const key=()=>randomBytes(18).toString('hex');
test('stop, remove and recreate the container with a persistent account volume',{skip:process.env.JPLAY_SMOKE!=='1',timeout:80000},async t=>{
  const name='jplay-persistence-'+key(),volume=name+'-data';
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const image='jplay:0.20.127';
  let running=false,base,cookie,mode;
  assert.equal(docker('volume','create',volume),volume);
  t.after(()=>{if(running)docker('stop',name);docker('volume','rm',volume)});
  docker('run','--rm','--network','none','--user','0','-v',volume+':/data',image,'chown','1000:1000','/data');
  async function start(){
    docker('run','-d','--rm','--name',name,'--read-only','--tmpfs','/tmp','-p','127.0.0.1::4546','-v',volume+':/data',image);
    running=true;
    base='http://'+docker('port',name,'4546/tcp');
    for(let i=0;i<60;i++){
      try{if((await fetch(base+'/healthz')).ok)return}catch{}
      await new Promise(r=>setTimeout(r,200));
    }
    throw Error('Startup failed');
  }
  const post=async(action,payload={})=>{
    const res=await fetch(base+'/hub/'+action,{method:'POST',headers:{cookie,origin:base,'X-jPlay':mode},body:JSON.stringify(payload)});
    assert.equal(res.status,200,action);
    if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];
    return res.json();
  };
  const account={name:'Durable',password:key()};
  async function enter(action){
    cookie=(await fetch(base)).headers.get('set-cookie').split(';')[0];
    mode='guest';
    mode=(await post('account',{...account,action})).mode;
  }
  await start();
  await enter('register');
  const {library}=await post('info');
  const changes={mood_manual:['rock'],'playlist:mine':{name:'Mine',id:'mine',entries:[]},preferences:{adventurous:0.7}};
  await post('sync',{since:0,library,changes,events:[]});
  docker('stop',name);running=false;
  await start();
  assert.equal((await post('info')).library,library);
  await enter('login');
  assert.deepEqual((await post('export')).records,changes);
});
