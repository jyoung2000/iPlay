import { dl, downloadsAvailable } from './downloads';
import { shellPlatform } from './shell';

/** WebView cannot save blob downloads: give Android's system file picker the JSON instead. */
export async function saveJsonFile(name: string, text: string): Promise<boolean> {
  if (downloadsAvailable() && shellPlatform() === 'android') return (await dl.exportJson(name, text)).saved;
  const a = document.createElement('a');
  const blob = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(new Blob([text], { type: 'application/json' })) : null;
  a.href = blob ?? `data:application/json;charset=utf-8,${encodeURIComponent(text)}`;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  try { a.click(); }
  finally {
    a.remove();
    if (blob) window.setTimeout(() => URL.revokeObjectURL(blob), 1000);
  }
  return true;
}
