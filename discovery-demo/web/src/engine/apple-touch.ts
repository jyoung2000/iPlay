// iPad Safari can request the desktop site using a Mac user agent. Some
// WebKit contexts expose the touch pointer but report zero touch points.
// Keep the tap handling and the server's compatible audio route in sync.
export function appleTouch(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) return true;
  return /Macintosh/i.test(navigator.userAgent) && (navigator.maxTouchPoints > 0 ||
    (typeof matchMedia === 'function' && matchMedia('(any-pointer: coarse)').matches));
}

/** Desktop Safari also needs compatible audio and a user-activated file save,
 * while keeping its desktop layout, mixer and playback controls. */
export function appleBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return appleTouch() || (/Macintosh/i.test(ua) && /Version\/[\d.]+.*Safari\//i.test(ua) &&
    !/(?:Chrome|Chromium|Firefox|Edg|OPR|Windows)/i.test(ua));
}
