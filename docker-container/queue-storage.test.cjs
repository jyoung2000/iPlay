'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {queueStorage}=require('./queue-storage.cjs');
const {fixture}=require('./linked-audio.test.cjs');
function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-folder-'));
  const root=path.join(dir,'data'),ext=path.join(dir,'external');
  fs.mkdirSync(root);fs.mkdirSync(ext);
  const db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
  db.exec('CREATE TABLE meta(id TEXT PRIMARY KEY,value TEXT)');
  const open=()=>queueStorage(db,root,ext,{JPLAY_QUEUE_HOST:'/mnt/user/test'});
  return {open,root,ext};
}
test('changing a mounted folder preserves separate queue files and indexes, reversible on restart',t=>{
  const {open,root}=setup(t);
  const shared=open();
  const guest=path.join(root,'Guests','abc');
  const file='00112233-4455-6677-8899-aabbccddeeff.m4a';
  for(const [dir,bytes] of [[root,'test'],[guest,'data2']]){
    const cache=shared.cacheFor(dir);
    fs.mkdirSync(cache,{recursive:true});
    fs.writeFileSync(path.join(cache,file),bytes);
    fs.writeFileSync(path.join(cache,'index.json'),JSON.stringify({fake:{name:file,bytes:bytes.length}}));
  }
  assert.equal(shared.handle({op:'list'}).queueBytes,9);
  const target=shared.handle({op:'mkdir',path:'/storage',name:'Queue 1'});
  assert.equal(target.path,'/storage/Queue 1');
  assert.equal(shared.handle({op:'select',path:target.path}).active,'/data');
  const boot=open();
  assert.deepEqual([...boot.indexedUsage().usage.values()].sort(),[4,5]);
  const newCache=boot.cacheFor(root);
  assert.equal(fs.readFileSync(path.join(newCache,file),'utf8'),'test');
  assert.equal(fs.readFileSync(path.join(boot.cacheFor(guest),file),'utf8'),'data2');
  const status=boot.handle({op:'list'});
  assert.ok(status.total>0 && status.free>=0);
  assert.equal(status.queueBytes,9);
  assert.equal(status.incomplete,0);
  assert.equal(status.hostPath,'/mnt/user/test/Queue 1');
  boot.forget(guest);
  assert.equal(boot.handle({op:'list'}).queueBytes,4);
  boot.handle({op:'select',path:'/data'});
  assert.equal(fs.readFileSync(path.join(open().cacheFor(root),file),'utf8'),'test');
});
test('only dedicated folders can be browsed, created and selected, never links or credentials',t=>{
  const {open,ext,root}=setup(t);
  const {handle}=open();
  fs.mkdirSync(path.join(root,'Accounts'));
  fs.symlinkSync(root,path.join(ext,'jump'),'junction');
  for(const p of ['/data/Accounts','/data/.admin-password','/storage/..','/storage/jump','/storage/../data','/etc','/data/QueueStorage/..','/storage/a\\b']){
    assert.throws(()=>handle({op:'select',path:p}));
    assert.throws(()=>handle({op:'list',path:p}));
  }
  assert.deepEqual(handle({op:'list',path:'/storage'}).folders,[]);
  assert.deepEqual(handle({op:'list',path:'/data'}).folders.map(x=>x.name),['QueueStorage']);
  assert.throws(()=>handle({op:'mkdir',path:'/data',name:'../test'}));
  assert.equal(handle({op:'mkdir',path:'/data',name:'Home'}).path,'/data/QueueStorage/Home');
  assert.equal(handle({op:'select',path:'/data'}).pending,null);
});
test('guest cannot browse the storage endpoint',async t=>{
  const base=await fixture(t);
  const response=await fetch(base);
  const post=await fetch(base+'/hub/storage',{method:'POST',headers:{'X-jPlay':'guest',origin:base,
    cookie:response.headers.get('set-cookie').split(';')[0]},body:JSON.stringify({op:'list'})});
  assert.equal(post.status,403);
});
