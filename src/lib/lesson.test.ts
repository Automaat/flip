import { expect, test } from "vitest";
import { lessonKey, lessonMode, lessonQuota, parseLesson, retryPlan } from "./lesson";

test("retry each miss once per round and retire it on the first correct answer", () => {
  const a = { reviewId: "1", cardId: "a", round: 1, correct: false };
  const b = { reviewId: "2", cardId: "b", round: 1, correct: false };
  expect(retryPlan([])).toBeNull();
  expect(retryPlan([a, b])).toMatchObject({ round: 2, boundary: true, remaining: 2, left: 2 });
  a.round++;
  expect(retryPlan([a, b])).toMatchObject({ round: 2, boundary: false, remaining: 1, left: 2, nextId: "b" });
  b.round++;
  b.correct = true;
  expect(retryPlan([b, a])).toMatchObject({ round: 3, boundary: true, left: 1, nextId: "a" });
  a.round++;
  expect(retryPlan([a, b])).toMatchObject({ round: 4, boundary: true, left: 1 });
  a.correct = true;
  expect(retryPlan([a, b])).toBeNull();
});

test("lessons ask for Spanish only with a prompt and a checkable answer", () => {
  expect(lessonMode({ english: "year", spanish: "año" })).toBe("productive");
  expect(lessonMode({ english: "  ", spanish: "año" })).toBe("receptive");
  expect(lessonMode({ english: "year" })).toBe("receptive");
  expect(lessonMode()).toBe("receptive");
});

test("lesson links expire at Warsaw midnight in summer and winter", () => {
  for (const midnight of ["2026-01-30T23:00Z", "2026-06-30T22:00Z"]) {
    const next = new Date(midnight);
    const now = new Date(next.getTime() - 1);
    const key = lessonKey(now, 3);
    expect(key).toMatch(/-30-3$/);
    expect(parseLesson(key, next)).toBeNull();
    expect(parseLesson(key, now)?.slot).toBe(3);
    for (const slot of [0, 4, 1.5]) expect(parseLesson(lessonKey(now, slot), now)).toBeNull();
  }
});

test("cumulative targets catch up missed sessions and respect the shared quota", () => {
  const now = new Date("2026-12-29T09:00Z");
  const targets = [1, 2, 3].map(slot => parseLesson(lessonKey(now, slot), now)!.target);
  expect(targets.map((target, i) => lessonQuota(target, 20, i * 2))).toEqual([2, 2, 1]);
  expect(lessonQuota(5, 5, 0)).toBe(5);
  expect(lessonQuota(4, 3, 2)).toBe(1);
  expect(lessonQuota(2, 5, 4)).toBe(0);
  expect(lessonQuota(5, 0, 0)).toBe(0);
});
