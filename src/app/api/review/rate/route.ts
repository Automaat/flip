import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { appSettings, cards, lessonRetries, reviewLog } from "@/db/schema";
import { fsrsToRowFields, review, rowToFsrs } from "@/lib/fsrs";

import { countNewIntroducedToday, lessonQueue } from "@/lib/review-queue";

const BodySchema = z.object({
  lesson: z.string().regex(/^\d{4}-\d{2}-\d{2}-[123]$/).optional(),
  cardId: z.string().uuid(),
  expectedReps: z.number().int().min(0),
  retryRound: z.number().int().min(2).max(2147483647).optional(),
  rating: z.enum(["again", "hard", "good", "easy"]),
  durationMs: z.number().int().min(0).max(600_000),
}).refine(data => data.retryRound === undefined || !!data.lesson);

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  const { cardId, expectedReps, rating, durationMs, lesson, retryRound } = parsed.data;

  return db.transaction(async (tx) => {
    if (lesson) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('flip-lesson'), hashtext(${lesson}))`);
    }
    const [row] = await tx.select().from(cards).where(eq(cards.id, cardId)).for("update");
    if (!row) return NextResponse.json({ error: "card not found" }, { status: 404 });
    if (row.reps !== expectedReps) {
      return NextResponse.json({ error: "card already reviewed; refresh to continue" }, { status: 409 });
    }
    if (row.state === "new") {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('flip-new-card-quota'))`);
    }
    const now = new Date();
    const queue = lesson ? await lessonQueue(lesson, now, tx) : null;
    if (retryRound !== undefined) {
      const retry = queue?.retry;
      if (!retry || retry.nextId !== cardId || retry.round !== retryRound) {
        return NextResponse.json({ error: "retry changed; refresh to continue" }, { status: 409 });
      }
      const outcome = { round: retryRound, correct: rating !== "again" };
      await tx.insert(lessonRetries).values({ reviewId: retry.reviewId, ...outcome })
        .onConflictDoUpdate({ target: lessonRetries.reviewId, set: outcome });
      return NextResponse.json({ ok: true });
    }
    if (lesson && queue?.nextId !== cardId) {
      return NextResponse.json({ error: "lesson changed; refresh to continue" }, { status: 409 });
    }
    const [settings] = await tx.select().from(appSettings).where(eq(appSettings.id, 1));
    if (row.state === "new" &&
      await countNewIntroducedToday(now, tx) >= (settings?.newCardsPerDay ?? 20)) {
      return NextResponse.json({ error: "daily new-card limit reached" }, { status: 409 });
    }
    const result = review(rowToFsrs(row), rating, now, settings?.retention ?? 0.9);
    const next = fsrsToRowFields(result.card);
    await tx.update(cards).set(next).where(eq(cards.id, cardId));
    await tx.insert(reviewLog).values({
      cardId,
      lesson,
      reviewedAt: now,
      rating,
      state: next.state,
      stability: next.stability,
      difficulty: next.difficulty,
      reviewTimeMs: durationMs,
    });
    return NextResponse.json({
      ok: true,
      nextDue: next.due,
      state: next.state,
      scheduledDays: next.scheduledDays,
    });
  });
}
