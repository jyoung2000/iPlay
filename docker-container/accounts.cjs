'use strict';
const {randomBytes, scrypt, timingSafeEqual}=require('node:crypto');
const {promisify}=require('node:util');
const fs=require('node:fs');
const path=require('node:path');
const {State,hash}=require('./state.cjs');
const {presets,thumbnail,jpeg}=require('./profile-icon.cjs');
const {youtubeAccounts:createYoutubeAccounts}=require('./youtube-accounts.cjs');
const derive=promisify(scrypt);
const random=()=>randomBytes(32).toString('base64url');
const normalize=email=>String(email||'').trim().toLowerCase();

// Personal profiles never open the Android owner's database for sync. Only the
// server-generated account id selects a library, never an email or request path.
function accounts(state,root){
  const db=state.db;
  const youtubeAccountRegistry=createYoutubeAccounts(db);
  db.exec(`CREATE TABLE IF NOT EXISTS accounts(
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt BLOB NOT NULL, verifier BLOB NOT NULL, display_name TEXT);
    CREATE TABLE IF NOT EXISTS account_sessions(device TEXT PRIMARY KEY, account TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS owner_phones(device TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS logout_owner_phone AFTER DELETE ON devices
      BEGIN DELETE FROM owner_phones WHERE device=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS logout_account AFTER DELETE ON devices
      BEGIN DELETE FROM account_sessions WHERE device=OLD.id; END;`);
  // Migrate the original email-required table without dropping profiles or sessions.
  if(!db.prepare('PRAGMA table_info(accounts)').all().some(c=>c.name==='handle')){
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE accounts RENAME TO old_accounts;
      CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT UNIQUE,name TEXT NOT NULL,salt BLOB NOT NULL,verifier BLOB NOT NULL,
        handle TEXT,disabled INTEGER NOT NULL DEFAULT 0);
      INSERT INTO accounts(id,email,name,salt,verifier,handle)
        SELECT id,email,name,salt,verifier,lower(trim(name)) FROM old_accounts;
      DROP TABLE old_accounts;
      COMMIT;`);
    const update=db.prepare('UPDATE accounts SET handle=? WHERE id=?');
    for(const row of db.prepare('SELECT id,name FROM accounts').all())update.run(normalize(row.name),row.id);
  }
  if(!db.prepare('PRAGMA table_info(accounts)').all().some(c=>c.name==='display_name')){
    db.exec("ALTER TABLE accounts ADD COLUMN display_name TEXT");
  }
  db.prepare("UPDATE accounts SET display_name=name WHERE display_name IS NULL OR trim(display_name)=''").run();
  // Existing credentials are owned by the account. Only brand-new phone libraries
  // have an unclaimed initial password, even if an older account has no handle.
  if(!db.prepare('PRAGMA table_info(accounts)').all().some(c=>c.name==='password_set')){
    db.exec('ALTER TABLE accounts ADD COLUMN password_set INTEGER NOT NULL DEFAULT 1');
  }
  const columns=new Set(db.prepare('PRAGMA table_info(accounts)').all().map(c=>c.name));
  if(!columns.has('avatar'))db.exec('ALTER TABLE accounts ADD COLUMN avatar TEXT');
  if(!columns.has('avatar_png'))db.exec('ALTER TABLE accounts ADD COLUMN avatar_png BLOB');
  if(!columns.has('password_changed_at'))db.exec('ALTER TABLE accounts ADD COLUMN password_changed_at INTEGER');
  db.exec(`CREATE TABLE IF NOT EXISTS phone_codes(code TEXT PRIMARY KEY, account TEXT UNIQUE,expires INTEGER);
    CREATE TABLE IF NOT EXISTS account_cache(account TEXT PRIMARY KEY, directory TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS phone_links(code TEXT PRIMARY KEY,account TEXT,device TEXT UNIQUE);
    CREATE TRIGGER IF NOT EXISTS drop_phone AFTER DELETE ON devices BEGIN DELETE FROM phone_links WHERE device=OLD.id; END;`);
  const validEmail=email=>email.length<=254&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
  const dummySalt=randomBytes(16);
  let active=0;
  async function authenticate(input,label,native){
    const {action,password}=input, email=normalize(input.email), code=String(input.code||'').trim();
    const name=String(input.name||'').trim();
    const handle=normalize(name);
    const byCode=action==='login'&&!!code;
    if(!['register','login'].includes(action)||typeof password!=='string'||password.length<10||password.length>256
       ||(byCode?code.length>80:(email&&!validEmail(email))||(!email&&!handle)||(!email&&name.length>80)||(action==='register'&&name.length>80)
       ||(action==='register'&&(!handle||handle.includes('@')))))return null;
    if(active>=2)throw Object.assign(Error('Busy'),{code:429});
    active++;
    try{
      const rows=byCode?[]
        :email?db.prepare('SELECT id,salt,verifier FROM accounts WHERE email=?').all(email)
        :db.prepare('SELECT id,salt,verifier FROM accounts WHERE handle=? LIMIT 2').all(handle);
      const row=byCode
        ?db.prepare('SELECT a.id,a.salt,a.verifier FROM accounts a JOIN phone_links p ON p.account=a.id WHERE p.code=?').get(hash(code))
        :rows.length===1?rows[0]:null;
      const salt=action==='register'?randomBytes(16):row?.salt||dummySalt;
      const verifier=await derive(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
      let id=row?.id;
      if(action==='register'){
        id=random();
        if(db.prepare('SELECT 1 FROM accounts WHERE handle=?').get(handle)||
           !db.prepare('INSERT OR IGNORE INTO accounts(id,email,name,salt,verifier,handle,display_name) VALUES(?,?,?,?,?,?,?)').run(id,email||null,name,salt,verifier,handle,name).changes)return null;
      }else if(!row||!timingSafeEqual(row.verifier,verifier)||!db.prepare('SELECT 1 FROM accounts WHERE id=? AND disabled=0 AND verifier=?').get(id,row.verifier))return null;
      if(native){
        const phone=native.platform==='android';
        if(action!=='login'||(phone&&!/^[\w-]{43}$/.test(native.syncKey)))return null;
        const {secret}=session(id,phone?'phone':'account',label);
        // Password login is independent of existing phone pairing codes and viewer sessions.
        if(phone)db.prepare('INSERT INTO owner_phones VALUES(?)').run(hash(secret));
        if(phone)db.prepare('INSERT INTO phone_links VALUES(?,?,?)').run(hash(native.syncKey),id,hash(secret));
        return {secret,library:library({id},s=>s.library),...(phone?{}:{mode:'account-'+id})};
      }
      return session(id,'account',label);
    }finally{active--}
  }
  function session(id,kind,label){
    const secret=random(),device=hash(secret),now=Date.now();
    db.prepare('INSERT INTO devices VALUES(?,?,?)').run(device,kind,now);
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(device,String(label||'').slice(0,100),now);
    db.prepare('INSERT INTO account_sessions VALUES(?,?)').run(device,id);
    return {secret,id};
  }
  const profile=secret=>{
    const row=db.prepare(`SELECT id,name,email,handle,display_name,password_set,avatar,directory AS cacheId
      FROM accounts JOIN account_sessions ON id=account_sessions.account LEFT JOIN account_cache ON account_cache.account=id
      WHERE device=? AND disabled=0`).get(hash(secret));
    return row?{...row,displayName:row.display_name||row.name}:row;
  };
  function adoptCache(id,guestSecret){
    // Retain an in-flight guest preload in place. The old session is revoked
    // on upgrade and the directory is never selected from client input.
    db.prepare('INSERT OR IGNORE INTO account_cache VALUES(?,?)').run(id,hash(guestSecret));
  }
  const claimedCache=dir=>!!db.prepare('SELECT 1 FROM account_cache WHERE directory=?').get(dir);
  // A browser linked with a code can edit the shared display profile, but its session
  // alone cannot prove ownership. Never take the target account id from the request.
  const canClaim=user=>!!user && !user.password_set && !user.handle && !user.email && user.name==='Android library';
  async function signInViewer(secret,input,label){
    const {password,action,code}=input;
    const claim=action==='claim';
    if(!['claim','signin'].includes(action)||typeof password!=='string'||password.length<10||password.length>256)return null;
    const user=profile(secret);
    if(!user||state.device(secret)!=='viewer'||(claim?!canClaim(user):!user.password_set))return null;
    const linked=()=>typeof code==='string'&&/^[\w-]{43}$/.test(code)&&
      db.prepare('SELECT 1 FROM phone_links WHERE code=? AND account=?').get(hash(code),user.id);
    if(claim&&!linked())return null;
    if(active>=2)throw Object.assign(Error('Busy'),{code:429});
    active++;
    try{
      const row=db.prepare('SELECT salt,verifier FROM accounts WHERE id=?').get(user.id);
      const salt=claim?randomBytes(16):row.salt;
      const verifier=await derive(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
      // Recheck the same session, password and phone link after the asynchronous derivation.
      if(state.device(secret)!=='viewer'||profile(secret)?.id!==user.id)return null;
      if(claim){
        if(!linked()||!canClaim(profile(secret)))return null;
        if(!db.prepare('UPDATE accounts SET salt=?,verifier=?,password_set=1,password_changed_at=? WHERE id=? AND password_set=0 AND disabled=0')
          .run(salt,verifier,Date.now(),user.id).changes)return null;
      }else if(!timingSafeEqual(row.verifier,verifier)||
        !db.prepare('SELECT 1 FROM accounts WHERE id=? AND verifier=? AND disabled=0').get(user.id,row.verifier))return null;
      const result=session(user.id,'account',label);
      state.revoke(secret);
      return result;
    }finally{active--}
  }
  async function password(id,value,initialOnly=false){
    if(typeof value!=='string'||value.length<10||value.length>256)return false;
    const salt=randomBytes(16);
    const verifier=await derive(value,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
    return !!db.prepare('UPDATE accounts SET salt=?,verifier=?,password_set=1,password_changed_at=? WHERE id=? AND disabled=0 AND (?=0 OR password_set=0)')
      .run(salt,verifier,Date.now(),id,Number(initialOnly)).changes;
  }
  function displayName(id,value){
    const name=String(value||'').trim();
    if(!name||name.length>80||/[\n\r]/.test(name))return false;
    return !!db.prepare('UPDATE accounts SET display_name=? WHERE id=? AND disabled=0').run(name,id).changes;
  }
  function email(id,value){
    const address=normalize(value);
    // A library created by phone may only have an email for sign-in.
    if(value==='')return !!db.prepare("UPDATE accounts SET email=NULL WHERE id=? AND disabled=0 AND handle IS NOT NULL AND handle!=''").run(id).changes;
    return validEmail(address)&&!!db.prepare('UPDATE OR IGNORE accounts SET email=? WHERE id=? AND disabled=0').run(address,id).changes;
  }
  async function avatar(id,value){
    const photo=thumbnail(value) || await jpeg(value);
    if(!photo&&value!==null&&!presets.has(value))return false;
    return !!db.prepare('UPDATE accounts SET avatar=?,avatar_png=? WHERE id=? AND disabled=0')
      .run(photo?'photo-'+random():value,photo,id).changes;
  }
  const photo=token=>db.prepare('SELECT avatar_png AS png FROM accounts WHERE avatar=?').get(token)?.png;
  function ticket(id){
    const code=randomBytes(10).toString('hex');
    db.prepare('INSERT OR REPLACE INTO phone_codes VALUES(?,?,?)').run(hash(code),id,Date.now()+300000);
    return code;
  }
  function rotate(user,secret,syncKey){
    if(!/^[\w-]{43}$/.test(syncKey))throw Error('Invalid key');
    if(db.prepare('SELECT 1 FROM phone_links WHERE code=? AND device!=?').get(hash(syncKey),hash(secret)))throw Error('Already linked');
    db.prepare('INSERT OR REPLACE INTO phone_links VALUES(?,?,?)').run(hash(syncKey),user.id,hash(secret));
    db.prepare("DELETE FROM devices WHERE kind='viewer' AND id IN (SELECT device FROM account_sessions WHERE account=?)").run(user.id);
  }
  function privateLibrary(name){
    const id=random();
    db.prepare('INSERT INTO accounts(id,name,salt,verifier,password_set) VALUES(?,?,?,?,0)').run(id,name,randomBytes(16),randomBytes(32));
    return id;
  }
  function privateBrowser(label){
    return session(privateLibrary('My library'),'account',label);
  }
  function privatePhone(syncKey,label){
    if(!/^[\w-]{43}$/.test(syncKey))return null;
    return pair(ticket(privateLibrary('Android library')),syncKey,label);
  }
  function pair(code,syncKey,label){
    if(typeof code!=='string'||!code)return null;
    const phone=syncKey!==null;
    if(phone&&!/^[\w-]{43}$/.test(syncKey))return null;
    const user=phone?db.prepare('DELETE FROM phone_codes WHERE code=? AND expires>? RETURNING account AS id').get(hash(code),Date.now())
      :db.prepare('SELECT account AS id FROM phone_links WHERE code=?').get(hash(code));
    if(!user||!db.prepare('SELECT 1 FROM accounts WHERE id=? AND disabled=0').get(user.id))return null;
    const {secret}=session(user.id,phone?'phone':'viewer',label);
    if(phone)rotate(user,secret,syncKey);
    return {secret,library:library(user,s=>s.library),personal:true};
  }
  function sessions(id){
    return db.prepare('SELECT id,kind,label,seen FROM devices JOIN sessions USING(id) JOIN account_sessions ON device=id WHERE account=?').all(id);
  }
  // A code-only viewer cannot grant access or remove an owner. Use the
  // authenticated device to select the account, never a client-supplied id.
  function resetLinks(secret,everywhere=false){
    const user=profile(secret);
    if(!user||!['account','phone'].includes(state.device(secret)))return null;
    if(everywhere&&(!user.password_set||!(user.handle||user.email)))return {needsSignIn:true};
    const keep=hash(secret);
    const code=everywhere?null:random();
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('DELETE FROM phone_codes WHERE account=?').run(user.id);
      db.prepare('DELETE FROM phone_links WHERE account=?').run(user.id);
      const revoked=db.prepare('DELETE FROM devices WHERE id IN (SELECT device FROM account_sessions WHERE account=?) AND (? OR id!=?)')
        .run(user.id,Number(everywhere),keep).changes;
      if(code)db.prepare('INSERT INTO phone_links VALUES(?,?,?)').run(hash(code),user.id,keep);
      db.exec('COMMIT');
      return {ok:true,revoked,...(code?{code}:{})};
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  function manage(id,action){
    if(!['enable','suspend','disconnect','unlink'].includes(action))throw Error('Unknown operation');
    if(action==='enable'||action==='suspend')db.prepare('UPDATE accounts SET disabled=? WHERE id=?').run(Number(action==='suspend'),id);
    if(action!=='enable'){
      db.prepare('DELETE FROM phone_codes WHERE account=?').run(id);
      db.prepare("DELETE FROM devices WHERE id IN (SELECT device FROM account_sessions WHERE account=?) AND (kind!='account' OR ?=1)").run(id,Number(action!=='unlink'));
    }
  }
  const list=()=>db.prepare(`SELECT id,name,email,disabled,COALESCE(display_name,name) AS displayName,avatar,
    password_set AS hasPassword,password_changed_at AS passwordChangedAt,
    (SELECT count(*) FROM account_sessions WHERE account=id) AS sessions
    FROM accounts ORDER BY displayName COLLATE NOCASE`).all().map(row=>({...row,hasPassword:!!row.hasPassword}));
  function library(user,fn){
    if(!user||!/^[\w-]{43}$/.test(user.id))throw Error('Account unavailable');
    const dir=path.join(root,'Accounts',user.id);
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const personal=new State(dir);
    try{return fn(personal)}finally{personal.db.close()}
  }
  return {authenticate,profile,adoptCache,claimedCache,canClaim,signInViewer,password,displayName,avatar,photo,library,ticket,pair,privatePhone,privateBrowser,email,rotate,resetLinks,sessions,manage,list,youtubeAccounts:youtubeAccountRegistry};
}
module.exports={accounts};
