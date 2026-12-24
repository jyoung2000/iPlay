'use strict';

// Keep a short, library-local history of key order, never copies of tracks.
// Every writer (including old clients and the background worker) records the
// row it replaced inside State.sync's transaction. Unknown revisions cannot
// authorize removals or supply a new order for a different queue.
function snapshot(queue){
  const rows=queue?.result?.items;
  if(queue?.playlist||!Array.isArray(rows)||!rows.length||rows.length>10000||
      !Array.isArray(queue.seeds)||queue.seeds.length>10000)return;
  const keys=rows.map(row=>row?.track?.key),seeds=queue.seeds.map(t=>t?.key);
  const invalid=k=>typeof k!=='string'||!k.length||k.length>512;
  if(keys.some(invalid)||seeds.some(invalid)||new Set(keys).size!==keys.length)return;
  return {keys,seeds};
}
const same=(a,b)=>a.length===b.length&&a.every((k,i)=>k===b[i]);

function rememberQueue(db,old,next,reset){
  if(!old)return;
  const before=!reset&&snapshot(JSON.parse(old.body)),after=before&&snapshot(next);
  const live=after&&new Set(after.keys);
  // Discovery may replace every recommendation for the same starting songs.
  // A deliberate clear can still target that session. Edits require overlap.
  const body=after&&same(before.seeds,after.seeds)&&(before.seeds.length||before.keys.some(k=>live.has(k)))&&JSON.stringify(before.keys);
  if(!body||Buffer.byteLength(body)>1024*1024){
    db.exec('DELETE FROM queue_ancestors');
    return;
  }
  db.prepare('INSERT INTO queue_ancestors VALUES(?,?)').run(old.rev,body);
  db.exec('DELETE FROM queue_ancestors WHERE rev IN (SELECT rev FROM queue_ancestors ORDER BY rev DESC LIMIT -1 OFFSET 8)');
}

function ancestors(db,base){
  if(!base)return;
  const history=db.prepare('SELECT rev,body FROM queue_ancestors WHERE rev>=? ORDER BY rev').all(base);
  if(history[0]?.rev!==base)return;
  return history.map(row=>JSON.parse(row.body));
}

// Three-way edit. A removal only affects a key the server knows this
// revision contained, and only if it hasn't since been removed and re-added.
// No common rows means a replacement, not permission to splice two queues.
function reconcileQueue(history,server,edit){
  const current=snapshot(server),incoming=snapshot(edit);
  if(!history||!current||!incoming||!same(current.seeds,incoming.seeds))return;
  const survived=new Set(history[0]),seen=new Set(survived);
  for(const keys of history.slice(1)){
    const at=new Set(keys);
    for(const key of survived)if(!at.has(key))survived.delete(key);
    for(const key of keys)seen.add(key);
  }
  const remote=new Map(server.result.items.map(row=>[row.track.key,row]));
  const local=new Set(incoming.keys);
  const common=key=>survived.has(key)&&remote.has(key)&&local.has(key);
  const base=history[0].filter(common);
  if(!base.length)return;
  // Keep a concurrent server reorder. Otherwise a local move can be applied
  // with the newer server metadata. Attach additions to their preceding row
  // so a move doesn't displace songs queued next on the other device.
  const order=current.keys.filter(common),proposed=incoming.keys.filter(common);
  const move=same(base,order)&&!same(base,proposed);
  const sorted=move?proposed:order;
  if(move){
    for(const row of edit.result.items){
      const key=row.track.key;
      if(!common(key)||!(row.pickedFirst||row.queuedAfter))continue;
      const moved={...remote.get(key),added:true};
      delete moved.pickedFirst;
      delete moved.queuedAfter;
      if(row.pickedFirst)moved.pickedFirst=true;
      else if(remote.has(row.queuedAfter)||local.has(row.queuedAfter))moved.queuedAfter=row.queuedAfter;
      remote.set(key,moved);
    }
  }
  const groups=new Map();
  function collect(rows,own){
    let parent=null;
    for(const row of rows){
      const key=row.track.key;
      if(common(key)){parent=key;continue}
      if(own ? seen.has(key)||remote.has(key) : survived.has(key))continue;
      if(!groups.has(parent))groups.set(parent,[]);
      groups.get(parent).push(row);
    }
  }
  collect(server.result.items,false);
  collect(edit.result.items,true);
  const items=[];
  function additions(parent){
    const rows=groups.get(parent);
    if(!rows)return;
    // A pick explicitly queued next precedes ordinary discoveries that
    // arrived while the tap was in flight. Maintain tap order within each.
    const pick=row=>row.queuedAfter||row.pickedFirst;
    for(const row of rows)if(pick(row))items.push(row);
    for(const row of rows)if(!pick(row))items.push(row);
  }
  additions(null);
  for(const key of sorted){items.push(remote.get(key));additions(key)}
  if(items.length>10000)return;
  if(same(current.keys,items.map(row=>row.track.key)))return server;
  return {...server,result:{...server.result,count:items.length,
    items:items.map((row,i)=>row.rank===undefined?row:{...row,rank:i+1})}};
}

module.exports={rememberQueue,ancestors,reconcileQueue};
