/** One thumbnail for the paired library, never an account credential or external URL. */
export type PhoneProfile = { name:string; avatar:string|null; png?:string };
const storageKey='jplay.linked-avatar';
let held:{library:string;profile:PhoneProfile}|null=null;

export function phoneProfile(library?:string):PhoneProfile|undefined {
  if(!library)return;
  if(!held){
    try{held=JSON.parse(localStorage.getItem(storageKey)??'null')}catch{ /* no local cache */ }
  }
  return held?.library===library ? held?.profile : undefined;
}
export function forgetPhoneProfile(){
  held=null;
  try{localStorage.removeItem(storageKey)}catch{ /* memory only */ }
}
export function receiveProfile(library:string,profile:PhoneProfile) {
  if(!library||typeof profile?.name!=='string'||!profile.name.trim())return;
  const name=profile.name.trim().slice(0,100);
  const avatar=typeof profile.avatar==='string' ? profile.avatar.slice(0,52) : null;
  const prior=phoneProfile(library);
  let png:string|undefined;
  if(avatar && /^photo-[\w-]{43}$/.test(avatar)){
    const data=profile.png ?? (prior?.avatar===avatar?prior.png:undefined);
    if(data && data.length<=52000 && /^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(data))png=data;
  }
  if(prior?.name===name && prior.avatar===avatar && prior.png===png)return;
  held={library,profile:{name,avatar,png}};
  try{localStorage.setItem(storageKey,JSON.stringify(held))}catch{ /* memory only */ }
}
