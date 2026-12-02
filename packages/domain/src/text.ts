// Text helpers for matching: tokens with light stemming, and negation ("no birds").

export const STOP = new Set(
  "a an and are as at be by for from in into is it its of on or the this to with without very some small large big slightly short long sound sounds noise".split(" "),
);

export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    out.add(stem(raw));
  }
  return out;
}

/**
 * Light stemming so that singular and plural, and a verb and its -ing form, meet: horse/horses,
 * wave/waves, torch/torches, wolf/wolves, drip/dripping, chime/chiming all give one stem.
 */
export function stem(w: string): string {
  let s = w;
  if (s.length > 5 && s.endsWith("ing")) {
    s = s.slice(0, -3);
    // dripping -> drip, humming -> hum; but falling, hissing keep their double letter
    if (/([b-df-hj-np-tv-z])\1$/.test(s) && !/(ll|ss|zz)$/.test(s)) s = s.slice(0, -1);
  } else if (s.length > 4 && s.endsWith("ies")) s = s.slice(0, -3) + "y";
  else if (s.length > 4 && /(lves|ooves)$/.test(s)) s = s.slice(0, -3) + "f"; // wolves, shelves, hooves (not waves, caves)
  else if (s.length > 4 && /(s|x|z|ch|sh)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss") && !s.endsWith("us")) s = s.slice(0, -1);
  // A final e goes, so horse and horses (and chime, chiming) end up the same.
  if (s.length > 3 && s.endsWith("e")) s = s.slice(0, -1);
  return s;
}

const NEGATORS = new Set(["no", "without", "not", "never", "nor"]);
const BREAKS = new Set(["and", "but", "with", "then"]);
/** "no birds or insects": the negation goes on after "or" / "nor". */
const NEGATION_GOES_ON = new Set(["or", "nor"]);

/**
 * Splits "forest at night, no birds" into the positive text and the negated words.
 * A negator covers up to two following words, up to a comma or "and".
 */
export function splitNegation(text: string): { positive: string; negated: Set<string> } {
  const negated = new Set<string>();
  const kept: string[] = [];
  for (const clause of text.toLowerCase().split(/[,;.()]+/)) {
    const words = clause.split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      if (NEGATORS.has(words[i])) {
        let n = 0;
        while (i + 1 < words.length && n < 2 && !BREAKS.has(words[i + 1]) && !NEGATORS.has(words[i + 1])) {
          if (NEGATION_GOES_ON.has(words[i + 1])) { i++; n = 0; continue; }
          for (const t of tokens(words[++i])) negated.add(t);
          n++;
        }
        continue;
      }
      kept.push(words[i]);
    }
  }
  return { positive: kept.join(" "), negated };
}

