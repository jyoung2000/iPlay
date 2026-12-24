'use strict';
const text=(v,n=100)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,n):'';
const names=values=>Array.isArray(values)?[...new Set(values.slice(0,12).map(v=>text(v)).filter(Boolean))].slice(0,6):[];
const percent=n=>Number.isFinite(n)&&n>=0&&n<=1?Math.round(n*100):null;

// A short heartbeat distinguishes a sounding player from a queue, preload,
// or historical play. Keep current titles in RAM only and expire closed tabs.
function listeningStatus(db,now=Date.now){
  db.exec('CREATE TABLE IF NOT EXISTS account_taste(account TEXT PRIMARY KEY, summary TEXT NOT NULL)');
  const read=db.prepare('SELECT summary FROM account_taste WHERE account=?');
  const save=db.prepare('INSERT INTO account_taste VALUES(?,?) ON CONFLICT(account) DO UPDATE SET summary=excluded.summary WHERE summary!=excluded.summary');
  const valid=db.prepare('SELECT 1 FROM account_sessions WHERE account=? AND device=?');
  const players=new Map();
  const ttl=45000;
  function trim(){
    const cutoff=now()-ttl;
    for(const [key,row] of players)if(row.at<cutoff)players.delete(key);
  }
  const timer=setInterval(trim,ttl).unref();
  function report(account,device,p){
    if(!/^[\w-]{1,64}$/.test(p.tab)||typeof p.tab!=='string'||!Number.isSafeInteger(p.seq)||p.seq<0||
       !['playing','paused','idle'].includes(p.state))return false;
    const title=text(p.title,200);
    if(p.state!=='idle'&&!title)return false;
    const key=device+':'+p.tab;
    if((players.get(key)?.seq??-1)>=p.seq)return true;
    players.delete(key);
    if(players.size>=2048)players.delete(players.keys().next().value);
    players.set(key,{account,device,seq:p.seq,state:p.state,at:now(),
      title:p.state==='idle'?'':title,artist:p.state==='idle'?'':text(p.artist,160)});
    const taste=p.taste;
    if(taste&&text(taste.algorithm)){
      save.run(account,JSON.stringify({algorithm:text(taste.algorithm),genres:names(taste.genres),artists:names(taste.artists),
        adventurous:percent(taste.adventurous),popularity:percent(taste.popularity),newness:percent(taste.newness)}));
    }
    return true;
  }
  function users(rows,usage){
    trim();
    const current=new Map();
    for(const [key,p] of players){
      if(p.state==='idle')continue;
      if(!valid.get(p.account,p.device)){players.delete(key);continue}
      const chosen=current.get(p.account);
      if(!chosen||p.state==='playing'||chosen.state!=='playing'){
        const {title,artist,state,at}=p;
        current.set(p.account,{title,artist,state,at});
      }
    }
    return rows.map(row=>{
      const stored=read.get(row.id);
      return {...row,usage:usage.status(row.id),nowPlaying:current.get(row.id)||null,
        ...(stored?{taste:JSON.parse(stored.summary)}:{})};
    });
  }
  return {report,users,close:()=>clearInterval(timer)};
}
module.exports={listeningStatus};
