import './profile-icon.css';

const icons = {
  headphones: ['Headphones', '#1769d6', 'M4 15v-3a8 8 0 1 1 16 0v3 M4 13h2a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1z M20 13h-2a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h1a1 1 0 0 0 1-1z'],
  vinyl: ['Record', '#5548ad', 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M14.5 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M6.5 12a5.5 5.5 0 0 1 5.5-5.5 M17.5 12a5.5 5.5 0 0 1-5.5 5.5'],
  note: ['Music note', '#be365d', 'M9 17.5V6l10-2v11.5 M9 9l10-2 M9 17.5a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0 M19 15.5a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0'],
  wave: ['Waveform', '#067863', 'M4 10v4 M8 6v12 M12 3v18 M16 8v8 M20 10v4'],
  star: ['Star', '#b95613', 'M12 3l2.8 5.8 6.4.9-4.6 4.5 1.1 6.3-5.7-3-5.7 3 1.1-6.3-4.6-4.5 6.4-.9z'],
  bolt: ['Lightning', '#35445d', 'M13.5 2.5 5 13h6l-.5 8.5L19 10h-6z'],
} as const;

export const profilePresets = Object.entries(icons).map(([value,[label]]) => ({value,label}));

export function ProfileIcon({avatar,name,size=36,png,jpeg}:{avatar?:string|null; name:string; size?:number;png?:string;jpeg?:string}) {
  const icon=avatar && Object.hasOwn(icons,avatar) ? icons[avatar as keyof typeof icons] : undefined;
  const photo=avatar && /^photo-[\w-]{43}$/.test(avatar);
  const initials=name.trim().split(/\s+/).slice(0,2).map(s=>Array.from(s)[0]).join('').toUpperCase();
  return <span className="jplay-avatar" aria-hidden="true" style={{width:size,height:size,fontSize:size*.38,backgroundColor:icon?.[1]}}>
    {photo && (png || jpeg || window.AirwaveNative?.docker) ? <img alt="" width={size} height={size} draggable={false} src={jpeg?'data:image/jpeg;base64,'+jpeg:png?'data:image/png;base64,'+png:'/hub/avatar/'+avatar}/> : icon ?
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={icon[2]}/></svg> :
      initials || <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="8" r="5"/><path d="M2 24c0-13 20-13 20 0Z"/></svg>}
  </span>;
}
