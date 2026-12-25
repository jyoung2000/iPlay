'use strict';
const GB=1024**3;
const IDLE=30*60_000;

// One budget per container. A directory is a physical cache, so ten devices
// paired to an account still have one share. Dormant files remain charged.
// Only finished queue audio counts. Saved songs and work files are separate.
function queueBudget(initial,now=Date.now){
  const rows=new Map();
  let total=0,capacity=300*GB,automatic=true;
  function open(scope){
    let row=rows.get(scope);
    if(!row){
      row={scope,bytes:0,cap:Infinity,until:0};
      rows.set(scope,row);
    }
    function update(bytes){
      total+=bytes-row.bytes;
      row.bytes=bytes;
    }
    return {
      update,
      cap(bytes){row.cap=bytes},
      touch(){row.until=now()+IDLE},
      limit(){return allocation(row).get(scope)},
    };
  }
  for(const [scope,bytes] of initial)open(scope).update(bytes);
  // Progressive filling: distribute unused portions of smaller guest and
  // account caps. If a library already holds more than its new share, keep
  // those files and divide the actual remaining space among the others.
  function allocation(caller){
    const time=now(),shares=new Map();
    let free=capacity-total;
    const active=[];
    for(const row of rows.values()){
      if(row!==caller&&row.until<=time)continue;
      active.push(row);
      free+=row.bytes;
    }
    const room=row=>Math.max(0,capacity-total+row.bytes);
    if(!automatic){
      for(const row of active)shares.set(row.scope,Math.min(row.cap,room(row)));
      return shares;
    }
    let pending=active.sort((a,b)=>a.cap-b.cap);
    while(pending.length){
      let left=free;
      for(let i=0;i<pending.length;i++){
        const row=pending[i];
        const share=Math.max(0,Math.min(row.cap,Math.floor(left/(pending.length-i))));
        shares.set(row.scope,share);
        left-=share;
      }
      const next=pending.filter(row=>{
        if(row.bytes<=shares.get(row.scope))return true;
        free-=row.bytes;
        return false;
      });
      if(next.length===pending.length)break;
      pending=next;
    }
    return shares;
  }
  return {
    open,
    configure(gb,enabled){
      if(!Number.isFinite(gb)||gb<0.25||gb>300||typeof enabled!=='boolean')throw Error('Invalid queue budget');
      capacity=gb*GB;automatic=enabled;
    },
    forget(scope){
      total-=rows.get(scope)?.bytes??0;
      rows.delete(scope);
    },
    snapshot(){
      const shares=allocation();
      return {queueBytes:total,queueShares:shares.size,
        details(scope){return {queueUsedBytes:rows.get(scope)?.bytes??0,queueLimitBytes:shares.get(scope)??null}}};
    },
  };
}
module.exports={queueBudget};
