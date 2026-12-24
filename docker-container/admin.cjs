'use strict';
const fs=require('node:fs');
const {randomBytes,scryptSync,timingSafeEqual}=require('node:crypto');
const {hash}=require('./state.cjs');

// Never store a plaintext administrator password in SQLite or send it to clients.
// An environment change recreates the container. A mounted file is checked per request.
function admin(state,env=process.env){
  const db=state.db;
  db.exec('CREATE TABLE IF NOT EXISTS admin_grants(device TEXT PRIMARY KEY REFERENCES devices(id));'+
    'CREATE TRIGGER IF NOT EXISTS drop_admin AFTER DELETE ON devices BEGIN DELETE FROM admin_grants WHERE device=OLD.id; END;'+
    'CREATE TABLE IF NOT EXISTS admin_config(id INTEGER PRIMARY KEY,salt BLOB,verifier BLOB)');
  db.exec('CREATE TABLE IF NOT EXISTS admin_override(id INTEGER PRIMARY KEY,salt BLOB,verifier BLOB)');
  const derive=(password,salt)=>scryptSync(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
  let last;
  function configured(){
    let password=env.JPLAY_ADMIN_PASSWORD;
    if(!password&&env.JPLAY_ADMIN_PASSWORD_FILE){
      try{password=fs.readFileSync(env.JPLAY_ADMIN_PASSWORD_FILE,'utf8').replace(/\r?\n$/,'')}catch{}
    }
    const current=password&&password.length>=12&&password.length<=256?password:'';
    if(current===last)return current;
    const old=db.prepare('SELECT salt,verifier FROM admin_config WHERE id=1').get();

    if(!old||!current||!timingSafeEqual(derive(current,old.salt),old.verifier)){
      db.exec('DELETE FROM admin_grants;DELETE FROM admin_override;DELETE FROM admin_config');
      if(current){
        const salt=randomBytes(16);
        db.prepare('INSERT INTO admin_config VALUES(1,?,?)').run(salt,derive(current,salt));
      }
    }
    last=current;
    return current;
  }
  configured();
  // OAuth returns with a separate SameSite cookie. Revalidate the grant
  // bound to the original session, including any password change.
  const hasDevice=id=>!!configured()&&!!db.prepare('SELECT 1 FROM admin_grants WHERE device=?').get(id);
  const has=secret=>hasDevice(hash(secret));
  function matches(input){
    if(!configured()||typeof input!=='string'||input.length>256)return false;
    const row=db.prepare('SELECT * FROM admin_override WHERE id=1').get()||db.prepare('SELECT * FROM admin_config WHERE id=1').get();
    return !!row&&timingSafeEqual(derive(input,row.salt),row.verifier);
  }
  function change(secret,input,password){
    if(!has(secret)||!matches(input)||typeof password!=='string'||password.length<12||password.length>256||password===input)return false;
    const salt=randomBytes(16),verifier=derive(password,salt);
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('INSERT OR REPLACE INTO admin_override VALUES(1,?,?)').run(salt,verifier);
      db.exec('DELETE FROM admin_grants;COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    return true;
  }
  function unlock(secret,input){
    if(!state.device(secret)||!matches(input))return false;
    db.prepare('INSERT OR IGNORE INTO admin_grants VALUES(?)').run(hash(secret));
    return true;
  }
  return {has,hasDevice,unlock,change,enabled:()=>!!configured(),lock:secret=>db.prepare('DELETE FROM admin_grants WHERE device=?').run(hash(secret))};
}
module.exports={admin};
