export const lessonSize = 10;

const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" });
const targets = [2, 4, 5];

export function lessonMode(fields?: { english?: string; spanish?: string }) {
  return fields?.english?.trim() && fields.spanish?.trim() ? "productive" : "receptive";
}

export function lessonKey(now: Date, slot: number) {
  return `${day.format(now)}-${slot}`;
}

export function parseLesson(key: string, now: Date) {
  const slot = Number(key.slice(-1));
  const target = targets[slot - 1];
  if (!target || key !== lessonKey(now, slot)) return null;
  return { key, slot, target };
}

export function lessonQuota(target: number, limit: number, introduced: number) {
  return Math.max(0, Math.min(target, limit) - introduced);
}
