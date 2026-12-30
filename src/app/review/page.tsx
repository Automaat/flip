import Link from "next/link";
import { redirect } from "next/navigation";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { cards, decks, notes } from "@/db/schema";
import { lessonMode } from "@/lib/lesson";
import { parseSince } from "@/lib/session-summary";
import { lessonQueue, newCardsRemaining, reviewQueueWhere } from "@/lib/review-queue";
import { ReviewClient, type ReviewCard } from "./review-client";

export const dynamic = "force-dynamic";

async function fetchNextCard(deckId: string | undefined, newCardsLeft: number, cardId?: string): Promise<ReviewCard | null> {
  const now = new Date();
  const baseWhere = reviewQueueWhere(newCardsLeft, now);
  const whereExpr = deckId ? and(baseWhere, eq(cards.deckId, deckId)) : baseWhere;
  const due = await db
    .select({
      id: cards.id,
      state: cards.state,
      due: cards.due,
      reps: cards.reps,
      lapses: cards.lapses,
      noteType: notes.noteType,
      fields: notes.fields,
    })
    .from(cards)
    .innerJoin(notes, eq(cards.noteId, notes.id))
    .where(cardId ? eq(cards.id, cardId) : whereExpr)
    .orderBy(
      sql`case when ${cards.state} = 'new' then 1 else 0 end`,
      asc(cards.due),
    )
    .limit(1);
  if (due.length === 0) return null;
  const row = due[0]!;
  return {
    id: row.id,
    state: row.state,
    due: row.due.toISOString(),
    reps: row.reps,
    lapses: row.lapses,
    noteType: row.noteType,
    fields: row.fields as ReviewCard["fields"],
  };
}

async function fetchCounts(deckId?: string) {
  const rows = await db
    .select({
      state: cards.state,
      count: sql<number>`count(*)::int`,
    })
    .from(cards)
    .where(deckId ? eq(cards.deckId, deckId) : undefined)
    .groupBy(cards.state);
  const out = { new: 0, learning: 0, review: 0, relearning: 0 };
  for (const r of rows) out[r.state] = r.count;
  return out;
}

async function fetchDeckName(deckId: string): Promise<string | null> {
  const rows = await db.select({ name: decks.name }).from(decks).where(eq(decks.id, deckId));
  return rows[0]?.name ?? null;
}

type Props = { searchParams: Promise<{ lesson?: string; round?: string; deck?: string; mode?: string; since?: string }> };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ReviewPage({ searchParams }: Props) {
  const sp = await searchParams;
  if (sp.lesson !== undefined) {
    const now = new Date();
    const lesson = typeof sp.lesson === "string" && await lessonQueue(sp.lesson, now);
    if (!lesson) {
      return (
        <main className="m-auto p-6 text-center">
          <h1 className="mb-4 text-xl">Ta lekcja już wygasła</h1>
          <Link className="underline" href="/">Wróć do Flipa</Link>
        </main>
      );
    }
    const { retry, key, slot, done, remaining } = lesson;
    if (retry?.boundary && sp.round !== String(retry.round)) {
      return (
        <main className="m-auto flex w-full max-w-md flex-col gap-5 p-6 text-center">
          <p className="text-sm text-zinc-500">Lekcja {slot}/3 · Runda {retry.round - 1} zakończona</p>
          <h1 className="text-3xl font-semibold">Poprawnie: {done - retry.left}/{done}</h1>
          <progress aria-label="Poprawne odpowiedzi" className="h-2 w-full accent-emerald-500"
            value={done - retry.left} max={done} />
          <p>W kolejnej rundzie wrócą tylko błędne odpowiedzi i „Nie wiem”.</p>
          <Link className="rounded-xl bg-emerald-700 px-5 py-3 font-semibold text-white"
            replace prefetch={false} href={`/review?lesson=${key}&round=${retry.round}`}>
            Powtórz błędy ({retry.left})
          </Link>
          <Link className="py-2 underline" href="/">Na dziś wystarczy</Link>
          <p className="text-sm text-zinc-500">Do północy możesz wrócić z tego samego linku.</p>
        </main>
      );
    }
    const nextId = retry?.nextId ?? lesson.nextId;
    const card = nextId ? await fetchNextCard(undefined, 0, nextId) : null;
    return (
      <main className="flex flex-1 flex-col items-center justify-center px-5 py-6">
        <ReviewClient
          key={`${key}-${done}-${retry?.round ?? 1}-${card?.id ?? "done"}`}
          card={card}
          lesson={{ key, slot, done, remaining, retry: retry && {
            round: retry.round, left: retry.left, remaining: retry.remaining,
          } }}
          mode={lessonMode(card?.fields)}
          since={now.toISOString()}
        />
      </main>
    );
  }
  const deckId = sp?.deck && UUID_RE.test(sp.deck) ? sp.deck : undefined;
  const mode: "receptive" | "productive" =
    sp?.mode === "productive" ? "productive" : "receptive";
  const since = parseSince(sp?.since, new Date());
  if (!since) {
    const query = new URLSearchParams(deckId ? { deck: deckId } : {});
    query.set("mode", mode);
    query.set("since", new Date().toISOString());
    redirect(`/review?${query.toString()}`);
  }
  const newCardsLeft = await newCardsRemaining();
  const [card, counts, deckName] = await Promise.all([
    fetchNextCard(deckId, newCardsLeft),
    fetchCounts(deckId),
    deckId ? fetchDeckName(deckId) : Promise.resolve(null),
  ]);
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-6 py-12">
      <ReviewClient
        key={`${card?.id ?? "done"}-${card?.reps ?? 0}-${mode}`}
        card={card}
        counts={counts}
        deckName={deckName}
        deckId={deckId}
        mode={mode}
        since={since.toISOString()}
      />
    </main>
  );
}
