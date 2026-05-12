/** Проверка и нормализация даты гггг-мм-дд */
const isoDateRe = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoDateOnly(input: string): string | null {
  const m = input.trim().match(isoDateRe);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== mo - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
