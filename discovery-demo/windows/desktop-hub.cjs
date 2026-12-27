'use strict';
// The renderer can name a server only at login. Later requests use the
// protected session's origin. Legacy phone-code links contain just a token.
function createDesktopHub({file,fs,safeStorage,request=fetch,openExternal,fallback}){
  const defaultOrigin='https://jplay.jymedia.cc';
  const actions=new Set(['info','pair','native-login','unlink','sync','preload','work','profile','password',
    'youtube-accounts','youtube-public','youtube','playhead','queue-work']);
  function read(){
    if(!fs.existsSync(file))return null;
    const raw=safeStorage.decryptString(fs.readFileSync(file));
    return raw.startsWith('{')?JSON.parse(raw):{secret:raw,origin:defaultOrigin,mode:'web'};
  }
  const scope=()=>read()?.library||'';
  let authorizing=false;
  async function send({action,payload={}}){
    if(!actions.has(action))throw Error('Unsupported sync action.');
    const login=action==='native-login', pairing=login||action==='pair';
    const session=read();
    if(!session&&action==='youtube-public')return fallback ? fallback.search(payload) : {items:[],status:'disabled'};
    if(!session&&action==='info')return {connected:false,web:true};
    if(!safeStorage.isEncryptionAvailable())throw Error('Windows protected storage is unavailable.');
    if(pairing && (session||authorizing))throw Error('Already connected or signing in.');
    if(!pairing&&!session)throw Error('Connect a music server first.');
    if(session?.library && payload.library && session.library!==payload.library)throw Error('Music server link changed.');
    let origin=session?.origin||defaultOrigin;
    if(login){
      const url=new URL(payload.url);
      const loopback=url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname);
      if((url.protocol!=='https:'&&!loopback)||url.pathname!=='/'||url.username||url.password||url.search||url.hash)
        throw Error('Enter your jPlay HTTPS address or a local loopback address.');
      origin=url.origin;
    }
    const headers={'X-jPlay':login?'1':session?.mode||'guest','Content-Type':'application/json'};
    if(!login)headers.Origin=origin;
    if(session)headers.Cookie='jp='+session.secret;
    if(pairing)authorizing=true;
    try{
      const body=login?{name:payload.name,password:payload.password,platform:'windows'}:payload;
      const consent=action==='youtube'&&body.action==='connect';
      if(action==='youtube'&&(!session?.library||body.library!==session.library))throw Error('Sign in to a personal jPlay library first.');
      if(consent)body.externalBrowser=true;
      const response=await request(origin+'/hub/'+action,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(35000)});
      if(session && read()?.secret!==session.secret)throw Error('Music server link changed.');
      if(session&&response.status===401){
        fs.rmSync(file,{force:true});
        if(action==='info'||action==='unlink')return {connected:false,web:true};
      }
      if(!response.ok)throw Error('The music server could not complete this request.');
      const result=await response.json();
      if(action==='youtube-public' && fallback && origin!=='https://jplay.jymedia.cc' && result.status==='disabled'){
        const backup=await fallback.search(payload);
        if(read()?.secret!==session.secret)throw Error('Music server link changed.');
        return backup;
      }
      if(consent){
        const link=new URL(result.url);
        if(link.origin!==origin||link.username||link.password||link.hash||link.pathname!=='/hub/youtube/launch'||
           !/^\?ticket=[\w-]{43}$/.test(link.search))throw Error('Update your jPlay server to use browser sign-in.');
        if(read()?.secret!==session.secret)throw Error('Music server link changed.');
        await openExternal(link.href);
        return {enabled:!!result.enabled,connected:!!result.connected};
      }
      if(pairing){
        const secret=login?result.secret:response.headers.get('set-cookie')?.match(/(?:^|,\s*)jp=([\w-]{43});/)?.[1];
        if(!/^[\w-]{43}$/.test(secret||'') || (login&&(!/^account-[\w-]{43}$/.test(result.mode)||!/^[\w-]{1,100}$/.test(result.library))))
          throw Error('No valid session was returned.');
        const value=login?JSON.stringify({secret,origin,mode:result.mode,library:result.library}):secret;
        fs.writeFileSync(file,safeStorage.encryptString(value));
        return {connected:true,library:result.library};
      }
      if(action==='unlink')fs.rmSync(file,{force:true});
      return result;
    }finally{if(pairing)authorizing=false}
  }
  return {send,scope};
}
module.exports={createDesktopHub};
