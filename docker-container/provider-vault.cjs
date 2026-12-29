'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,createCipheriv,createDecipheriv}=require('node:crypto');

// Retain the existing on-disk Google format and isolate provider keys.
module.exports=function providerVault(db,root,service){
  if(service!=='youtube'&&service!=='spotify')throw Error('Invalid provider');
  db.exec('CREATE TABLE IF NOT EXISTS '+service+'_credentials(id TEXT PRIMARY KEY, sealed BLOB NOT NULL)');
  const read=db.prepare('SELECT sealed FROM '+service+'_credentials WHERE id=?');
  let key;
  function localKey(){
    const file=path.join(root,'.'+service+'-key');
    if(!key){
      if(!fs.existsSync(file)&&!db.prepare('SELECT 1 FROM '+service+'_credentials LIMIT 1').get())
        fs.writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600});
      key=fs.readFileSync(file);
    }
    return key;
  }
  function get(id){
    const value=read.get(id)?.sealed;
    if(!value)return null;
    const d=createDecipheriv('aes-256-gcm',localKey(),value.subarray(0,12));
    d.setAAD(Buffer.from(id));
    d.setAuthTag(value.subarray(12,28));
    return JSON.parse(Buffer.concat([d.update(value.subarray(28)),d.final()]).toString());
  }
  function put(id,data){
    if(!data)return db.prepare('DELETE FROM '+service+'_credentials WHERE id=?').run(id);
    const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',localKey(),iv);
    c.setAAD(Buffer.from(id));
    const encrypted=Buffer.concat([c.update(JSON.stringify(data)),c.final()]);
    db.prepare('INSERT OR REPLACE INTO '+service+'_credentials VALUES(?,?)').run(id,Buffer.concat([iv,c.getAuthTag(),encrypted]));
  }
  return {get,put,read};
};
