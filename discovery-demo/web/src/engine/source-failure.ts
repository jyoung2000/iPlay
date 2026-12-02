/** Terminal source failures that should short-circuit another request to the same platform. */
export function youtubeAgeRefusal(url: string | null | undefined, error: string | null | undefined): boolean {
  if (!url || !error) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    const youtube = host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
    return youtube && /(?:sign in to confirm your age|confirm your age|inappropriate for some users)/i.test(error) && !/not a bot/i.test(error);
  } catch { return false; }
}
