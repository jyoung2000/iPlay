'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {listeningStatus}=require('./listening-status.cjs');

test('activity follows playing tabs, ignores old reports, expires and respects unlinking',t=>{
  const db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE account_sessions(account TEXT,device TEXT); INSERT INTO account_sessions VALUES ('a','phone'),('a','web')");
  let now=500;
  const s=listeningStatus(db,()=>now);
  t.after(()=>{s.close();db.close()});
  const rows=()=>s.users([{id:'a'},{id:'b'}],{status:()=>({})});
  const post=(device,seq,state,title)=>s.report('a',device,{tab:'abc',seq,state,title});
  assert.equal(post('phone',1,'playing',''),false);
  post('phone',2,'playing','First');
  post('web',1,'paused','Second');
  assert.equal(rows()[0].nowPlaying.title,'First');
  assert.equal(rows()[1].nowPlaying,null);
  post('phone',4,'idle');
  post('phone',3,'playing','First');
  assert.equal(rows()[0].nowPlaying.title,'Second');
  post('phone',5,'playing','Third');
  db.exec("DELETE FROM account_sessions WHERE device='phone'");
  assert.equal(rows()[0].nowPlaying.title,'Second');
  now+=45001;
  assert.equal(rows()[0].nowPlaying,null);
});
