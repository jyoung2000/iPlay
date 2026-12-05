/**
 * YT-COOKIES-001: the YouTube sign-in was saved or removed. Songs YouTube refused for age are worth asking again
 * (signed in they can play; signed out they fall back to other providers as before), so whatever remembers those
 * refusals listens here: the player's per-song memory and the queue loader.
 */
import { queueAudio } from './queue-audio';

const listeners = new Set<() => void>();

export function onYtSignInChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function ytSignInChanged(): void {
  for (const fn of [...listeners]) fn();
  queueAudio.retryFailed({ signIn: true });
}
