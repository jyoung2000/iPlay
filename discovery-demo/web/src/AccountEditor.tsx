import { useEffect, useId, useRef, useState } from 'react';
import { ProfileIcon, profilePresets } from './ProfileIcon';
import { LockGlyph } from './icons';
import './account-editor.css';

export type AccountDetails = {
  account?: string; avatar?: string|null; email?: string|null; hasPassword?: boolean; signInName?: string|null;
};
export type Change = 'name'|'email'|'avatar'|'password';
type Save = (action:Change, value:string|null)=>Promise<void>;

// Crop locally. Docker receives only a 96 px square, with no file name, EXIF or source URL.
async function pixels(file:File) {
  if(file.size>10*1024*1024)throw Error('Choose a photo no larger than 10 MB.');
  const extension=/\.(png|jpe?g)$/i.exec(file.name)?.[1]?.toLowerCase();
  const png=extension==='png',type=png?'image/png':'image/jpeg';
  const invalid='Choose a PNG, JPG or JPEG file that matches its file extension.';
  if(!extension||(file.type&&file.type.toLowerCase()!==type))throw Error(invalid);
  const signature=png?[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]:[0xff,0xd8,0xff];
  const header=new Uint8Array(await file.slice(0,signature.length).arrayBuffer());
  if(!signature.every((byte,i)=>header[i]===byte))throw Error(invalid);
  const url=URL.createObjectURL(file.type?file:file.slice(0,file.size,type));
  try {
    const image=new Image();
    image.src=url;
    await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=96;
    const ctx=canvas.getContext('2d');
    if(!ctx) throw Error();
    const w=image.naturalWidth, h=image.naturalHeight, side=Math.min(w,h);
    ctx.drawImage(image,(w-side)/2,(h-side)/2,side,side,0,0,96,96);
    const bytes=ctx.getImageData(0,0,96,96).data;
    let text='';
    for(let start=0;start<bytes.length;start+=4096)
      text+=String.fromCharCode(...bytes.subarray(start,start+4096));
    return (png?'pixels:':'jpeg:')+btoa(text);
  } catch { throw Error('This photo could not be opened. Choose another image.') }
  finally { URL.revokeObjectURL(url) }
}

export function PasswordForm({viewer, initial, busy, save}:{viewer:boolean; initial:boolean; busy:boolean; save:(password:string,code?:string)=>Promise<boolean>}) {
  const [mismatch,setMismatch]=useState(false);
  const [visible,setVisible]=useState(false);
  return <details className="acct-password" onToggle={e=>{
    if(!e.currentTarget.open){
      e.currentTarget.querySelector('form')?.reset();
      setMismatch(false);setVisible(false);
    }
  }}>
    <summary><LockGlyph/>{viewer?'Claim this library':initial?'Set password':'Change password'}</summary>
    <form onSubmit={async e=>{
      e.preventDefault();
      const form=e.currentTarget, fields=new FormData(form);
      const password=String(fields.get('password'));
      if(password!==fields.get('confirm'))return setMismatch(true);
      if(await save(password,viewer?String(fields.get('code')??'').trim():undefined)){form.reset();form.closest('details')?.removeAttribute('open')}
    }} onChange={()=>setMismatch(false)}>
      <p>{viewer && 'Enter the current sync code from your Android phone and choose a password to sign in as the owner. '}Use at least 10 characters.</p>
      {viewer && <label>Android sync code<input name="code" type="password" autoComplete="off" maxLength={80} required/></label>}
      <div className="acct-fields">
        <label>{viewer?'Password for sync code':'New password'}<input type={visible?'text':'password'} name="password" minLength={10} maxLength={256} required autoComplete="new-password"/></label>
        <label>Confirm password<input type={visible?'text':'password'} name="confirm" maxLength={256} required autoComplete="new-password" aria-invalid={mismatch}/></label>
      </div>
      {mismatch && <p role="alert">Passwords don’t match. Check both fields and try again.</p>}
      <div className="acct-row">
        <label><input type="checkbox" checked={visible} onChange={e=>setVisible(e.target.checked)}/>Show passwords</label>
        <button className="btn--primary" disabled={busy}>{viewer?'Set password':'Save password'}</button>
      </div>
    </form>
  </details>;
}

const confirmation={name:'Display name saved.',email:'Email saved.',avatar:'Profile icon saved.',password:'Password saved.'};
export function AccountEditor({profile,save,displayOnly=false}:{profile:AccountDetails;save:Save;displayOnly?:boolean}) {
  const [name,setName]=useState(profile.account??'');
  const [email,setEmail]=useState(profile.email??'');
  const [busy,setBusy]=useState<Change>();
  const [notice,setNotice]=useState<{field:Change;text:string;error?:boolean}>();
  const picker=useRef<HTMLInputElement>(null);
  const hint=useId();
  const formats=useId();
  useEffect(()=>{setName(profile.account??'')},[profile.account]);
  useEffect(()=>{setEmail(profile.email??'')},[profile.email]);
  const login=profile.signInName;
  const nameEdited=name.trim()!==profile.account;
  const emailEdited=!displayOnly && email.trim()!==(profile.email??'');
  const removable=!!login&&!!profile.email;
  async function update(field:Change,value:string|null|File){
    setBusy(field);setNotice(undefined);
    try {
      await save(field,typeof value==='string'||value===null?value:await pixels(value));
      setNotice({field,text:field==='email'&&value===''?'Email removed.':confirmation[field]});
      return true;
    } catch(e){setNotice({field,error:true,text:(e as Error).message});return false}
    finally{setBusy(undefined)}
  }
  const status=(field:Change)=>busy===field?<p role="status">Saving…</p>:notice?.field===field?
    <p role={notice.error?'alert':'status'} className="profile-feedback">{notice.text}</p>:null;
  return <>
    <section className="acct-block edit-profile" aria-label="Edit profile" data-edited={nameEdited||emailEdited} aria-busy={!!busy}>
      <div className="icon-choices">
        <h4>Profile icon</h4>
        <div role="group" aria-label="Choose a profile icon" className="avatar-swatches">
          {[{value:null,label:'Initials'},...profilePresets].map(({value,label})=>
            <button key={value??'default'} type="button" title={label} aria-label={label}
              aria-pressed={(profile.avatar??null)===value} disabled={!!busy}
              onClick={()=>{if((profile.avatar??null)!==value)void update('avatar',value)}}>
              <ProfileIcon avatar={value} name={profile.account??''} size={32}/>
            </button>
          )}
        </div>
        <input ref={picker} type="file" hidden accept=".png,.jpg,.jpeg,image/png,image/jpeg" aria-label="Choose photo" aria-describedby={formats} onChange={e=>{
          const file=e.currentTarget.files?.[0];
          e.currentTarget.value='';
          if(file)void update('avatar',file);
        }}/>
        <button type="button" className="profile-upload" aria-describedby={formats} disabled={!!busy} onClick={()=>picker.current?.click()}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>
          </svg>{profile.avatar?.startsWith('photo-')?'Change photo':'Upload photo'}
        </button>
        <small id={formats}>PNG, JPG or JPEG · Up to 10 MB · Fixed square crop</small>
      </div>
      {status('avatar')}
      <div className={displayOnly?'profile-display-only':'acct-fields'}>
        <form onSubmit={e=>{e.preventDefault();if(nameEdited&&name.trim())void update('name',name.trim())}}>
          <label>Display name<input value={name} maxLength={80} required autoComplete="nickname" aria-describedby={hint}
            onChange={e=>{setName(e.target.value);setNotice(undefined)}}/></label>
          <p id={hint}>{login?'Your sign-in name stays '+login+'.':'This name appears throughout jPlay.'}</p>
          {nameEdited&&<button className="btn--primary" disabled={!!busy||!name.trim()}>Save display name</button>}
          {status('name')}
        </form>
        {!displayOnly && <form onSubmit={e=>{e.preventDefault();if(emailEdited&&(email.trim()||removable))void update('email',email.trim())}}>
          <label>{profile.email?'Email':'Add email (optional)'}<input type="email" autoComplete="email" value={email}
            placeholder="you@example.com" maxLength={254} required={!removable} onChange={e=>{setEmail(e.target.value);setNotice(undefined)}}/></label>
          {!login&&<p>{profile.email?'Use this email to sign in.':'Add an email and password to sign in without your phone.'}</p>}
          {emailEdited&&<button className="btn--primary" disabled={!!busy||(!email.trim()&&!removable)}>
            {!profile.email?'Save email':email.trim()?'Update email':'Remove email'}
          </button>}
          {status('email')}
        </form>}
      </div>
    </section>
    <div className="acct-block profile-password">
      <PasswordForm viewer={false} initial={profile.hasPassword===false} busy={!!busy} save={value=>update('password',value)}/>
      {status('password')}
    </div>
  </>;
}
