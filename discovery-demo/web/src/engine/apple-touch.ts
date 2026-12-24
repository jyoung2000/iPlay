// iPad Safari can request the desktop site using a Mac user agent. Some
// WebKit contexts expose the touch pointer but report zero touch points.
// Keep the tap handling and the server's compatible audio route in sync.
export function appleTouch(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) return true;
  return /Macintosh/i.test(navigator.userAgent) && (navigator.maxTouchPoints > 0 ||
    (typeof matchMedia === 'function' && matchMedia('(any-pointer: coarse)').matches));
}
