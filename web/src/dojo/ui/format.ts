/* Number and time formatting for the dojo screen. Pure, so tests/ts/dojo.test.ts covers it. */

/** 83456 → "1:23.45": hundredths, as the game shows its times. */
export function raceTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '–:––.––';
  const hundredths = Math.floor(ms / 10);
  const minutes = Math.floor(hundredths / 6000);
  const seconds = Math.floor((hundredths % 6000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`;
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 23 → "23rd". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  const last = n % 10;
  return `${n}${last === 1 ? 'st' : last === 2 ? 'nd' : last === 3 ? 'rd' : 'th'}`;
}

/** 0.615 → "62%". */
export const percent = (share: number): string => `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%`;

/** 0.0412 → "$0.041", 1.5 → "$1.50", 0 → "$0". */
export function dollars(usd: number): string {
  if (!usd) return '$0';
  if (usd < 0.001) return '<$0.001';
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

/** 152340 → "152k", 1_200_000 → "1.2M", 412 → "412". */
export function count(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}

/** The item slot as a person would say it. */
export const itemName = (item: string): string => (!item || /^(none|empty|-)$/i.test(item) ? 'Nothing' : item);

/** An answer's id as words: "inside_line" → "inside line". */
export const words = (id: string): string => id.replaceAll('_', ' ');
