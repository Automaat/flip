import { and, eq, lte, ne, or, sql } from "drizzle-orm";
import { db, type DB } from "@/db/client";
import { cards } from "@/db/schema";
import { lessonQuota, lessonSize, parseLesson, retryPlan } from "@/lib/lesson";
import { getSettings } from "@/lib/settings";

export async function countNewIntroducedToday(
  now = new Date(),
  connection: Pick<DB, "execute"> = db,
): Promise<number> {
  const rows = await connection.execute<{ count: number }>(sql`
    select count(*)::int as count
    from (
      select card_id, min(reviewed_at) as first_at
      from review_log group by card_id
    ) t
    where t.first_at >= date_trunc('day', ${now.toISOString()}::timestamptz, 'Europe/Warsaw')
  `);
  return rows[0]?.count ?? 0;
}

export async function newCardsRemaining(now = new Date()): Promise<number> {
  const [settings, introduced] = await Promise.all([
    getSettings(), countNewIntroducedToday(now),
  ]);
  return Math.max(0, settings.newCardsPerDay - introduced);
}

export function reviewQueueWhere(newCardsLeft: number, now: Date) {
  const dueReview = and(ne(cards.state, "new"), lte(cards.due, now));
  return newCardsLeft > 0 ? or(eq(cards.state, "new"), dueReview) : dueReview;
}

export async function lessonQueue(
  key: string,
  now: Date,
  connection: Pick<DB, "execute"> = db,
) {
  const lesson = parseLesson(key, now);
  if (!lesson) return null;
  const [progress] = await connection.execute<{ done: number; daily: number }>(sql`
    select count(*)::int as done,
      coalesce((select new_cards_per_day from app_settings where id = 1), 20) as daily
    from review_log where lesson = ${key}
  `);
  const { done, daily } = progress!;
  const misses = await connection.execute<{
    reviewId: string; cardId: string; round: number; correct: boolean;
  }>(sql`
    select r.id as "reviewId", r.card_id as "cardId",
      coalesce(t.round, 1) as round, coalesce(t.correct, false) as correct
    from review_log r left join lesson_retries t on t.review_id = r.id
    where r.lesson = ${key} and r.rating = 'again'
    order by hashtextextended(r.id::text, coalesce(t.round, 1)), r.id
  `);
  const base = { key, slot: lesson.slot, done };
  if (done >= lessonSize || misses.some(miss => miss.round > 1)) {
    return { ...base, remaining: 0, nextId: undefined, retry: retryPlan(misses) };
  }
  const available = lessonQuota(lesson.target, daily, await countNewIntroducedToday(now, connection));
  const queue = await connection.execute<{ id: string }>(sql`
    with eligible as (
      select c.id, c.due, c.state = 'new' as fresh
      from cards c join notes n on n.id = c.note_id
      where n.note_type = 'vocab'
        and (c.state = 'new' or c.due <= ${now.toISOString()}::timestamptz)
        and not exists (select 1 from review_log where lesson = ${key} and card_id = c.id)
    )
    (select * from eligible where fresh order by due, id limit ${available})
    union all
    (select * from eligible where not fresh order by due, id limit ${lessonSize})
    order by fresh desc, due, id limit ${Math.max(0, lessonSize - done)}
  `);
  return {
    ...base, remaining: queue.length, nextId: queue[0]?.id,
    retry: queue.length ? null : retryPlan(misses),
  };
}
