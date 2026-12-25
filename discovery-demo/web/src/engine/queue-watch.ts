type Cursor = {rev:number;order:number;playback:number;sync:number};
type Hint = {ok:boolean;own:boolean;queueRev?:number;queueOrderVersion?:number;queueResetRev?:number;revision:number;syncVersion?:number};
type Request = {library:string;client:string;action:'poll';compact:true;watchQueue:Cursor};
const valid=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>=0;

// Keep this connection separate from the playback writer and the library
// exchange. A held request must never queue a tap behind its timeout.
export function watchLinkedQueue(library:string,client:string,send:(body:Request)=>Promise<Hint>,
  wakePlayback:(revision:number)=>void, nativeWatching:()=>boolean){
  let cursor:Cursor={rev:0,order:0,playback:0,sync:0};
  let closed=false,busy=false,timer:number|undefined;
  let retry=1000;
  function schedule(delay:number){
    window.clearTimeout(timer);
    if(!closed&&!document.hidden)timer=window.setTimeout(run,delay);
  }
  async function run(){
    if(closed||busy||document.hidden)return;
    // When Android's playback service is attached it watches on behalf of
    // both the page and Android Auto, including with the screen off.
    if(nativeWatching()){schedule(10000);return}
    busy=true;
    try{
      const hint=await send({library,client,action:'poll',compact:true,watchQueue:cursor});
      if(closed)return;
      const {queueRev,queueOrderVersion,queueResetRev=0,revision}=hint;
      if(!hint.ok||!valid(queueRev)||!valid(queueOrderVersion)||!valid(revision)||!valid(queueResetRev)){
        // Older servers still support the periodic sync.
        schedule(60000);return;
      }
      const prev=cursor;
      cursor={rev:Math.max(queueRev,queueResetRev),order:queueOrderVersion,playback:revision,sync:valid(hint.syncVersion)?hint.syncVersion:0};
      const refresh=cursor.sync!==prev.sync;
      if(refresh||cursor.rev!==prev.rev||cursor.order!==prev.order){
        window.dispatchEvent(new CustomEvent('jplay-queue-revision',{detail:{
          library,...(refresh?{refresh:true}:{}),revision:cursor.rev,orderVersion:cursor.order,resetRevision:queueResetRev,
        }}));
      }
      if(!hint.own&&revision!==prev.playback)wakePlayback(revision);
      retry=1000;
      schedule(250);
    }catch{
      schedule(retry);
      retry=Math.min(30000,retry*2);
    }finally{busy=false}
  }
  const wake=()=>{if(!document.hidden){window.clearTimeout(timer);void run()}};
  document.addEventListener('visibilitychange',wake);
  window.addEventListener('online',wake);
  void run();
  return ()=>{
    closed=true;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange',wake);
    window.removeEventListener('online',wake);
  };
}
