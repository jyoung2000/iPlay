import { recordingUrls } from '../../../../docker-container/recording-id.js';

// For exclusion comparisons only. Never substitute a constructed URL for
// a provider-approved source or a session-scoped, verified local file.
export function sourceIdentity(url:string):string {
  return recordingUrls({ url }, true)[0] ?? url.replace(/^https:\/\/www\.soundcloud\.com\//,'https://soundcloud.com/');
}

/** Terminal source failures that should short-circuit another request to the same platform. */
export function youtubeAgeRefusal(url: string | null | undefined, error: string | null | undefined): boolean {
  if (!url || !error) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    const youtube = host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
    return youtube && /(?:sign in to confirm your age|confirm your age|inappropriate for some users)/i.test(error) && !/not a bot/i.test(error);
  } catch { return false; }
}
