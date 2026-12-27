/** One thumbnail for the paired library, never an account credential or external URL. */
export type PhoneProfile = { name:string; avatar:string|null; png?:string; jpeg?:string };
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
  let png:string|undefined, jpeg:string|undefined;
  if(avatar && /^photo-[\w-]{43}$/.test(avatar)){
    const cached=prior?.avatar===avatar ? prior : undefined;
    const photograph=profile.jpeg ?? cached?.jpeg;
    if(photograph && photograph.length<=52000 && /^\/9j\/[A-Za-z0-9+/]+=*$/.test(photograph))jpeg=photograph;
    const data=jpeg ? undefined : profile.png ?? cached?.png;
    if(data && data.length<=52000 && /^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(data))png=data;
  }
  if(prior?.name===name && prior.avatar===avatar && prior.png===png && prior.jpeg===jpeg)return;
  held={library,profile:{name,avatar,png,jpeg}};
  try{localStorage.setItem(storageKey,JSON.stringify(held))}catch{ /* memory only */ }
}
