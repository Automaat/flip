export const lessonSize = 10;

type Miss = { reviewId: string; cardId: string; round: number; correct: boolean };

export function retryPlan(misses: Miss[]) {
  const pending = misses.filter(miss => !miss.correct);
  if (!pending.length) return null;
  const previous = Math.min(...pending.map(miss => miss.round));
  const due = pending.filter(miss => miss.round === previous);
  const next = due[0]!;
  return {
    round: previous + 1,
    boundary: misses.every(miss => miss.round <= previous),
    remaining: due.length,
    left: pending.length,
    nextId: next.cardId,
    reviewId: next.reviewId,
  };
}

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
