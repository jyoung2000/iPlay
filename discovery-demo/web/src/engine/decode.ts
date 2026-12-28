/**
 * Decode an MP3/AAC/other container to 48 kHz mono float32 inside the WebView (Web Audio's decoder,
 * which resamples to the context's rate), then the int16 round-trip the model's README prescribes.
 */
import { SR, int16RoundTrip, stripId3v2 } from './audio';

export async function decodeToMono48k(data: Uint8Array): Promise<Float32Array> {
  const Ctor = (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Ctor) throw new Error('This device cannot decode audio here (no Web Audio).');
  // The length is only a placeholder: decodeAudioData ignores it and returns the full decoded clip.
  const ctx = new Ctor(1, SR, SR);
  const copy = stripId3v2(data);
  const buf = await ctx.decodeAudioData(copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer);
  const out = new Float32Array(buf.length);
  // INPUT-FIRST-001: Web Audio decodes off thread, but the old channel and
  // quantization loops occupied the renderer for a whole track. Process only
  // a slice at a time. A new task (not a microtask) lets input and paint run.
  const channels = Array.from({length:buf.numberOfChannels}, (_, i) => buf.getChannelData(i));
  const slice = 65536;
  for (let start = 0; start < out.length; start += slice) {
    if (start) await new Promise<void>(resume => setTimeout(resume, 0));
    const end = Math.min(out.length, start + slice);
    for (const data of channels) {
      for (let i = start; i < end; i++) out[i]! += data[i]! / channels.length;
    }
    const block = out.subarray(start, end);
    int16RoundTrip(block, block);
  }
  return out;
}
