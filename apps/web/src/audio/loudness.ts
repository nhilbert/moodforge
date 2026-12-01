// Measure a stored file's integrated loudness in the browser (decode, then BS.1770).
import { integratedLoudness } from "@moodforge/domain";

let ctx: OfflineAudioContext | null = null;

export async function measureLoudness(blob: Blob): Promise<number | undefined> {
  return (await probe(blob)).lufs;
}

/** Decodes the file: playable or not, and its loudness when it has any sound. */
export async function probe(blob: Blob): Promise<{ playable: boolean; lufs?: number }> {
  try {
    ctx ??= new OfflineAudioContext(1, 1, 44100);
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const chans = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i));
    const v = integratedLoudness(chans, buf.sampleRate);
    return { playable: true, lufs: Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined };
  } catch {
    return { playable: false }; // undecodable: played unnormalised
  }
}
