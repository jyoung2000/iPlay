/** PREVIEW-FALLBACK-001: trusted public catalogue clips are already audio, not extractor pages. */
export function isPublicPreviewAudio(raw: string | null | undefined): boolean {
  if (!raw || raw.length > 2048 || /\s|[\u0000-\u001f]/.test(raw)) return false;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
      (host === 'audio-ssl.itunes.apple.com' || host.endsWith('.dzcdn.net') || host.endsWith('.mzstatic.com')) &&
      /\.(m4a|mp3|aac)$/i.test(url.pathname);
  } catch { return false; }
}
