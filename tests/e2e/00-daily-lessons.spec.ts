import { test, expect } from "@playwright/test";
import postgres from "postgres";

const pg = postgres(process.env.DATABASE_URL!, { max: 1 });
test.afterAll(async () => { await pg.end(); });

test("lesson links resume, share the daily limit and stop after ten distinct cards", async ({ page, request }) => {
  test.setTimeout(120_000);
  const old = await (await request.get("/api/settings")).json();
  const [deck] = await pg`insert into decks (name) values ('Lesson fixture') returning id`;
  const notes = await pg`
    insert into notes (note_type, fields)
    select 'vocab', jsonb_build_object('spanish', 'ejemplo ' || i, 'english', 'example')
    from generate_series(1, 35) i returning id`;
  const ids = notes.map(n => n.id);
  try {
    await pg`insert into cards (note_id, deck_id, due, state, reps, stability, difficulty, last_review)
      select id, ${deck.id}, '2000-01-01', 'review', 1, 1, 5, now() - interval '1 day'
      from notes where id in ${pg(ids.slice(5))}`;
    await pg`insert into review_log (card_id, rating, state, stability, difficulty, review_time_ms, reviewed_at)
      select id, 'good', state, stability, difficulty, 1000, last_review from cards where deck_id = ${deck.id}`;
    await pg`insert into cards (note_id, deck_id, due)
      select id, ${deck.id}, '2000-01-01' from notes where id in ${pg(ids.slice(0, 5))}`;
    await request.put("/api/settings", { data: { newCardsPerDay: 5 } });
    expect((await request.get("/api/review/lesson?slot=4")).status()).toBe(400);
    await page.goto("/review?lesson=2001-01-01-1");
    await expect(page.getByText("Ta lekcja już wygasła")).toBeVisible();
    const [prior] = await pg`select count(*)::int as n from
      (select min(reviewed_at) as first_at from review_log group by card_id) t
      where first_at >= date_trunc('day', now(), 'Europe/Warsaw')`;
    for (const [slot, target] of [[1, 2], [2, 4], [3, 5]]) {
      const endpoint = `/api/review/lesson?slot=${slot}`;
      const { key, remaining } = await (await request.get(endpoint)).json();
      expect(remaining).toBe(10);
      await page.goto(`/review?lesson=${key}`);
      for (let i = 1; i <= 10; i++) {
        if (i === 2) await page.reload();
        await expect(page.getByRole("heading", { name: `Lekcja ${slot}/3 · ${i}/10` })).toBeVisible();
        await page.getByRole("button", { name: /Reveal/ }).click();
        const response = page.waitForResponse(r => r.url().endsWith("/api/review/rate"));
        await page.getByRole("button", { name: "Good" }).click();
        const saved = await response;
        expect(saved.status()).toBe(200);
        if (i === 1) {
          const replay = await request.post("/api/review/rate", { data: saved.request().postDataJSON() });
          expect(replay.status()).toBe(409);
        }
      }
      await expect(page.getByText(`Lekcja ${slot}/3 zakończona`)).toBeVisible();
      await page.reload();
      await expect(page.getByText("Zapisane odpowiedzi: 10")).toBeVisible();
      expect((await (await request.get(endpoint)).json()).remaining).toBe(0);
      const [stats] = await pg`select count(distinct card_id)::int as n from review_log where lesson = ${key}`;
      expect(stats.n).toBe(10);
      const [fresh] = await pg`select count(*)::int as n from cards where deck_id = ${deck.id} and state = 'new'`;
      expect(fresh.n).toBe(5 - Math.max(0, target - prior.n));
    }
  } finally {
    await pg`delete from decks where id = ${deck.id}`;
    await pg`delete from notes where id in ${pg(ids)}`;
    await request.put("/api/settings", { data: old });
  }
});
