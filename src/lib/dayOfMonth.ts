/** День месяца 1–31 или null при очистке (текст «-»). */
export function parseDayOfMonth(input: string): number | null | "invalid" {
  const t = input.trim();
  if (t === "-" || t === "") return null;
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1 || n > 31) return "invalid";
  return n;
}
