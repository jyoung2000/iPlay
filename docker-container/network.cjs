'use strict';
const fs=require('node:fs');
const path=require('node:path');

// The only host mounts are three read-only sysfs files. Read the app's
// own interface in its private bridge namespace, in the same direction.
function traffic(prev,current,seconds){
  if(!prev||prev.peer!==current.peer||seconds<=0||seconds>4)return null;
  const delta=(name,field)=>current[name][field]-prev[name][field];
  const rx=delta('host','rx'),tx=delta('host','tx'),ownRx=delta('own','rx'),ownTx=delta('own','tx');
  if(Math.min(rx,tx,ownRx,ownTx)<0)return null;
  return Math.round((Math.max(0,rx-ownRx)+Math.max(0,tx-ownTx))/seconds);
}
const read=file=>fs.readFileSync(file,'utf8').trim();
function sampler(dir,net='/sys/class/net/eth0'){
  let previous;
  const bytes=folder=>({
    rx:Number(read(path.join(folder,'rx_bytes'))),
    tx:Number(read(path.join(folder,'tx_bytes')))
  });
  return ()=>{
    try{
      const time=Date.now(),index=Number(read(path.join(net,'ifindex')));
      const current={host:bytes(dir),own:bytes(path.join(net,'statistics')),peer:index,time};
      const rate=traffic(previous,current,(time-(previous?.time||time))/1000);
      previous=current;
      let speed=0;
      try{speed=Number(read(path.join(dir,'speed')))}catch{}
      return {time,index,rate,speed};
    }catch{previous=null;return null}
  };
}
function quietPeriod(){
  let since=null;
  return (sample,now,index)=>{
    // Ignore low-volume ARP, service heartbeats and ACK noise. A single competing
    // sample closes the gate. Five quiet seconds are required before reopening.
    if(!sample||sample.index!==index||sample.time>now+1000||now-sample.time>3500||
      !Number.isFinite(sample.rate)||sample.rate<0||sample.rate>8192){
      since=null;return false;
    }
    since??=sample.time;
    return sample.time-since>=5000;
  };
}
// One device must not multiply the container's budget by opening more tabs.
// Hand released capacity to waiting libraries before refilling the same one.
function downloadSlots(){
  let limit=10, active=0;
  const waiting=new Set();
  function wake(){
    while(active<limit && waiting.size){
      const next=waiting.values().next().value;
      waiting.delete(next);
      next();
    }
  }
  return {
    acquire(pump){
      if(active>=limit){waiting.add(pump);return false}
      waiting.delete(pump);
      active++;return true;
    },
    release(){active--;wake()},
    forget(pump){waiting.delete(pump)},
    resize(n){
      if(!Number.isInteger(n)||n<1||n>10)throw Error('Invalid download slot count');
      limit=n;wake();
    },
    count:()=>active
  };
}
function networkGate(dir,onChange){
  const gate=new Int32Array(new SharedArrayBuffer(4));
  const quiet=quietPeriod(),listeners=new Set(),running=new Map();
  const nextSample=dir?sampler(dir):null;
  let sample,adaptive=false;
  const permitted=j=>j.cache&&!j.background||!gate[0];
  function update(j){
    const entry=running.get(j);
    if(!entry)return;
    const pause=!permitted(j);
    if(entry.paused===pause)return;
    try{process.kill(-entry.pid,pause?'SIGSTOP':'SIGCONT');entry.paused=pause}catch{}
  }
  function track(j,child){
    if(!child.pid)return;
    running.set(j,{pid:child.pid,paused:false});
    child.once('exit',()=>running.delete(j));
    update(j);
  }
  function check(measure=true){
    if(measure)sample=nextSample();
    // Keep the quiet timer current in both modes so switching back to adaptive
    // immediately honors competing traffic. All workers share this same gate.
    const idle=quiet(sample,Date.now(),sample?.index);
    const paused=dir && adaptive && !idle ? 1 : 0;
    if(Atomics.exchange(gate,0,paused)===paused)return;
    onChange?.(!!paused);
    for(const j of running.keys())update(j);
    if(!paused){Atomics.notify(gate,0);for(const wake of listeners)wake()}
  }
  const timer=dir?setInterval(check,1000).unref():null;
  if(dir)check();
  return {slots:downloadSlots(),gate,permitted,track,update,onResume(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    setAdaptive(value){
      if(typeof value!=='boolean')throw Error('Adaptive network speeds must be on or off');
      adaptive=value;
      if(dir)check(false);
    },
    close(){if(timer)clearInterval(timer)},
    status:()=>({adaptive,monitored:!!dir,waiting:!!gate[0],speed:sample?.speed||0,otherBytes:sample?.rate??null})};
}
module.exports={downloadSlots,networkGate,quietPeriod,traffic,sampler};
