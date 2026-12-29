/** The JSON object in an answer: tolerates a ```json fence or a stray sentence around it. */
export function jsonPart(text: string): string {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  return a >= 0 && b > a ? text.slice(a, b + 1) : text;
}
