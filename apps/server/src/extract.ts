// The text of an uploaded adventure, page by page.

/** The uploaded adventure cannot be used (not PDF or text, damaged, no text layer). */
export class InvalidUpload extends Error {}

const PAGE_CHARS = 3000;

/** PDF text per page; plain text split at form feeds, else into pages of about 3000 characters. */
export async function extractPages(body: Buffer, filename: string): Promise<{ kind: "pdf" | "text"; pages: string[]; title?: string }> {
  const isPdf = body.subarray(0, 5).toString("latin1") === "%PDF-" || /\.pdf$/i.test(filename);
  if (isPdf) {
    const { extractText, getDocumentProxy, getMeta } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(body)).catch((e: Error) => {
      throw new InvalidUpload(/password/i.test(e.message) ? "This PDF is password-protected. Remove the protection and upload it again." : "This PDF could not be read; it may be damaged. Try exporting it again, or paste the text.");
    });
    const { text } = await extractText(pdf, { mergePages: false });
    const meta = await getMeta(pdf).catch(() => null);
    const title = (meta?.info as { Title?: string } | undefined)?.Title?.trim();
    return { kind: "pdf", pages: stripRunningLines(text.map((t) => t.replace(/\u0000/g, "").normalize("NFC").trim())), title: title || undefined };
  }
  if (looksBinary(body))
    throw new InvalidUpload(/\.(docx?|odt|rtf|epub)$/i.test(filename)
      ? "Word, OpenDocument and e-book files cannot be read. Save the adventure as PDF or plain text first."
      : "This is not a PDF or text file. Use PDF, Markdown or plain text.");
  const text = body.toString("utf8").replace(/\r\n/g, "\n").normalize("NFC");
  if (text.includes("\f")) return { kind: "text", pages: text.split("\f").map((p) => p.trim()).filter(Boolean) };
  const pages: string[] = [];
  let cur = "";
  for (const para of text.split(/\n{2,}/)) {
    if (cur && cur.length + para.length > PAGE_CHARS) { pages.push(cur.trim()); cur = ""; }
    cur += para + "\n\n";
  }
  if (cur.trim()) pages.push(cur.trim());
  return { kind: "text", pages };
}

/** Zip containers (docx, odt, epub) and other binaries: NUL bytes or many control characters. */
function looksBinary(b: Buffer): boolean {
  const head = b.subarray(0, 4096);
  if (head.subarray(0, 2).toString("latin1") === "PK") return true;
  let ctrl = 0;
  for (const c of head) { if (c === 0) return true; if (c < 9 || (c > 13 && c < 32)) ctrl++; }
  return ctrl > head.length * 0.05;
}

/** Removes running headers and footers: lines (digits ignored) that repeat on at least half the pages. */
export function stripRunningLines(pages: string[]): string[] {
  if (pages.length < 4) return pages;
  const key = (l: string) => l.replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  const count = new Map<string, number>();
  // Only the first and last two lines of a page can be running lines.
  const edge = (lines: string[]) => new Set([...lines.slice(0, 2), ...lines.slice(-2)]);
  for (const p of pages) for (const k of new Set([...edge(p.split("\n"))].map(key).filter((k) => k.length > 3))) count.set(k, (count.get(k) ?? 0) + 1);
  const limit = Math.ceil(pages.length / 2);
  return pages.map((p) => {
    const lines = p.split("\n");
    const e = edge(lines);
    return lines.filter((l) => !e.has(l) || (count.get(key(l)) ?? 0) < limit).join("\n").trim();
  });
}
