// Measure a stored file in the browser in one decode: whether it plays at all, its integrated
// loudness (BS.1770), and where its sound ends (generated music often runs on in silence;
// playback hands over at that point).
import { audibleEnd, integratedLoudness } from "@moodforge/domain";

let ctx: OfflineAudioContext | null = null;

export interface Probed {
  playable: boolean;
  /** Integrated loudness in LUFS, when the file has any sound. */
  lufs?: number;
  /** Where the sound ends, in ms. */
  end_ms?: number;
}

export async function measureLoudness(blob: Blob): Promise<number | undefined> {
  return (await probe(blob)).lufs;
}

/** Decodes the file: playable or not, its loudness and where its sound ends. */
export async function probe(blob: Blob): Promise<Probed> {
  try {
    ctx ??= new OfflineAudioContext(1, 1, 44100);
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const chans = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i));
    const v = integratedLoudness(chans, buf.sampleRate);
    return {
      playable: true,
      lufs: Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined,
      end_ms: Math.round(audibleEnd(chans, buf.sampleRate) * 1000),
    };
  } catch {
    return { playable: false }; // undecodable: played unnormalised, to the end of the file
  }
}
