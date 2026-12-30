"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { TENSE_LABELS, TENSES } from "@/data/verbs";
import { matchesVocabAnswer, vocabPresentation } from "@/lib/vocab-answer";
import { isEditableTarget, isLinkTarget } from "@/lib/keys";
import { pickPrompt, shouldPrompt } from "@/lib/prompts";
import { typedRating } from "@/lib/typed-rating";

type Rating = "again" | "hard" | "good" | "easy";

export type ReviewCard = {
  id: string;
  state: "new" | "learning" | "review" | "relearning";
  due: string;
  reps: number;
  lapses: number;
  noteType: string;
  fields: {
    spanish: string;
    english: string;
    example?: string;
    exampleEnglish?: string;
    gender?: "m" | "f";
    englishTrap?: string;
    sentence?: string;
    answer?: string;
    sentenceEnglish?: string;
    infinitive?: string;
    person?: string;
    tense?: string;
    audio?: { word?: string; example?: string };
    mnemonic?: { keyword: string; scene: string };
  };
};

type Counts = { new: number; learning: number; review: number; relearning: number };

const MAX_DURATION_MS = 600_000;

const RATING_BUTTONS: { rating: Rating; label: string; key: string; cls: string }[] = [
  { rating: "again", label: "Again", key: "1", cls: "bg-rose-500 hover:bg-rose-600" },
  { rating: "hard", label: "Hard", key: "2", cls: "bg-amber-500 hover:bg-amber-600" },
  { rating: "good", label: "Good", key: "3", cls: "bg-emerald-500 hover:bg-emerald-600" },
  { rating: "easy", label: "Easy", key: "4", cls: "bg-sky-500 hover:bg-sky-600" },
];

export function ReviewClient({
  card,
  counts,
  lesson,
  deckName,
  deckId,
  mode = "receptive",
  since,
}: {
  card: ReviewCard | null;
  counts?: Counts;
  lesson?: {
    key: string; slot: number; done: number; remaining: number;
    retry: { round: number; left: number; remaining: number } | null;
  };
  deckName?: string | null;
  deckId?: string;
  mode?: "receptive" | "productive";
  since: string;
}) {
  const router = useRouter();
  const [revealed, setRevealed] = useState(false);
  const [typed, setTyped] = useState("");
  const [typedResult, setTypedResult] = useState<"correct" | "wrong" | null>(null);
  const [isPending, startTransition] = useTransition();
  const startedAt = useRef<number | null>(null);
  const wordAudioRef = useRef<HTMLAudioElement | null>(null);
  const exAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    startedAt.current = performance.now();
  }, []);

  const playWord = useCallback(() => {
    const el = wordAudioRef.current;
    if (!el) return;
    el.currentTime = 0;
    void el.play().catch(() => {});
  }, []);

  const playExample = useCallback(() => {
    const el = exAudioRef.current;
    if (!el) return;
    el.currentTime = 0;
    void el.play().catch(() => {});
  }, []);

  const isProductive = mode === "productive";
  const canCheckTyped =
    isProductive && card?.noteType !== "cloze" && Boolean(card?.fields.spanish);

  // productive mode: the Spanish word is the answer — do not speak it before reveal
  useEffect(() => {
    if (!card?.fields.audio?.word) return;
    if (isProductive) return;
    playWord();
  }, [card?.id, card?.fields.audio?.word, isProductive, playWord]);

  useEffect(() => {
    if (!revealed) return;
    if (isProductive && card?.fields.audio?.word) {
      const el = wordAudioRef.current;
      playWord();
      if (el && card?.fields.audio?.example) {
        const chain = () => playExample();
        el.addEventListener("ended", chain, { once: true });
        return () => el.removeEventListener("ended", chain);
      }
      return;
    }
    if (card?.fields.audio?.example) playExample();
  }, [
    revealed,
    card?.fields.audio?.word,
    card?.fields.audio?.example,
    isProductive,
    playWord,
    playExample,
  ]);

  const [deepPrompt, setDeepPrompt] = useState<string | null>(null);
  const [rateError, setRateError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submissionLocked = useRef(false);

  const rate = useCallback(
    async (rating: Rating) => {
      if (!card || submissionLocked.current) return;
      submissionLocked.current = true;
      const start = startedAt.current ?? performance.now();
      // API caps durationMs at 10 min; a long-open card must not 400 and strand the review
      const durationMs = Math.min(
        MAX_DURATION_MS,
        Math.max(0, Math.round(performance.now() - start)),
      );
      setRateError(null);
      setSaving(true);
      const res = await fetch("/api/review/rate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cardId: card.id, expectedReps: card.reps, rating, durationMs,
          lesson: lesson?.key, retryRound: lesson?.retry?.round,
        }),
      })
        .catch(() => null);
      if (res?.status === 409) {
        submissionLocked.current = false;
        setSaving(false);
        startTransition(() => router.refresh());
        return;
      }
      if (!res || !res.ok) {
        submissionLocked.current = false;
        setSaving(false);
        setRateError(`Could not save rating${res ? ` (${res.status})` : ""}. Try again.`);
        return;
      }
      const data = (await res.json().catch(() => null)) as {
        state?: "new" | "learning" | "review" | "relearning";
      } | null;
      const word = card.fields.spanish ?? card.fields.answer ?? "";
      if (
        !lesson &&
        word &&
        data?.state &&
        rating !== "again" &&
        shouldPrompt(data.state)
      ) {
        setDeepPrompt(pickPrompt(card.id.charCodeAt(0) ^ Date.now()).text(word));
        return;
      }
      startTransition(() => router.refresh());
    },
    [card, router, lesson],
  );

  const dismissPrompt = useCallback(() => {
    setDeepPrompt(null);
    startTransition(() => router.refresh());
  }, [router]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!card || isPending || saving || deepPrompt) return;
      // A space inside the answer box must type a space, not reveal the card.
      if (isEditableTarget(e.target) || isLinkTarget(e.target)) return;
      if (e.target instanceof HTMLButtonElement) return;
      if (!revealed) {
        if (canCheckTyped) return;
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          setRevealed(true);
        }
        return;
      }
      if (typedResult) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void rate(typedRating(typedResult));
        }
        return;
      }
      const btn = RATING_BUTTONS.find((b) => b.key === e.key);
      if (btn) {
        e.preventDefault();
        void rate(btn.rating);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [card, canCheckTyped, revealed, isPending, saving, deepPrompt, typedResult, rate]);

  if (!card && lesson) {
    return (
      <section className="max-w-md text-center">
        <h1 className="mb-3 text-2xl font-semibold">Lekcja {lesson.slot}/3 zakończona</h1>
        {lesson.done > 0 && <p className="mb-3 text-xl font-semibold">Poprawnie: {lesson.done}/{lesson.done}</p>}
        <p className="mb-6">{lesson.done ? `Zapisane odpowiedzi: ${lesson.done}` : "Na razie nie ma słówek do powtórki."}</p>
        <Link className="underline" href="/">Wróć do Flipa</Link>
      </section>
    );
  }

  if (!card) {
    return (
      <div className="text-center max-w-md">
        <h1 className="text-2xl font-semibold mb-2">All done</h1>
        <p className="text-zinc-500">No cards due. Come back later.</p>
        {counts && <CountsBar counts={counts} />}
        <div className="mt-6">
          <EndSessionLink since={since} deckId={deckId} mode={mode} label="See session summary" />
        </div>
      </div>
    );
  }

  const genderColor =
    card.fields.gender === "m"
      ? "text-sky-500"
      : card.fields.gender === "f"
        ? "text-rose-500"
        : "";

  function giveUp() {
    setTypedResult("wrong");
    setRevealed(true);
  }

  function checkTyped() {
    if (!typed.trim() || !card?.fields.spanish) return;
    const ok = matchesVocabAnswer(typed, { spanish: card.fields.spanish, gender: card.fields.gender });
    setTypedResult(ok ? "correct" : "wrong");
    setRevealed(true);
  }

  if (deepPrompt) {
    return (
      <div className="w-full max-w-md flex flex-col items-center gap-6 text-center">
        <div className="text-xs uppercase tracking-wide text-zinc-500">Reflect</div>
        <p className="text-2xl text-zinc-900 dark:text-zinc-50">{deepPrompt}</p>
        <p className="text-xs text-zinc-500">
          A few seconds of deep processing strengthens the memory more than a quick rating.
        </p>
        <button
          type="button"
          onClick={dismissPrompt}
          className="rounded-full bg-zinc-900 dark:bg-zinc-50 text-zinc-50 dark:text-zinc-900 px-6 py-3 text-sm font-medium"
        >
          Done
        </button>
      </div>
    );
  }

  return (
    <div className="w-full max-w-md flex flex-col items-center gap-8">
      {lesson ? (
        <div className="w-full space-y-2 text-sm">
          <div className="flex items-center justify-between">
            <h1 className="font-semibold">
              {lesson.retry
                ? `Runda ${lesson.retry.round} · Pozostało w tej rundzie: ${lesson.retry.remaining}`
                : `Lekcja ${lesson.slot}/3 · ${lesson.done + 1}/${lesson.done + lesson.remaining}`}
            </h1>
            {saving ? <span>Zapisuję…</span> : <Link className="underline" href="/">Zakończ</Link>}
          </div>
          <progress aria-label={lesson.retry ? "Poprawne odpowiedzi" : "Zapisane odpowiedzi"}
            className="h-2 w-full accent-emerald-500"
            value={lesson.done - (lesson.retry?.left ?? 0)} max={lesson.done + lesson.remaining} />
          <p className="text-xs text-zinc-500">Możesz przerwać po każdej karcie i wrócić dziś z tego samego linku.</p>
        </div>
      ) : (
      <>
      <div className="w-full flex items-center justify-between">
        {counts && <CountsBar counts={counts} />}
        <EndSessionLink
          since={since}
          deckId={deckId}
          mode={mode}
          label={saving ? "Saving…" : "End session"}
          disabled={saving}
        />
      </div>
      <ModeSwitch mode={mode} deckId={deckId} since={since} />
      </>
      )}
      {deckName && (
        <div className="text-xs text-zinc-500">
          deck: <span className="font-medium text-zinc-700 dark:text-zinc-300">{deckName}</span>
        </div>
      )}
      <div className="text-xs uppercase tracking-wide text-zinc-400">
        {card.state} · rep {card.reps}
      </div>

      <div className="min-h-[12rem] flex flex-col items-center justify-center gap-3 text-center">
        {card.noteType === "cloze" && card.fields.sentence ? (
          <ClozeBody card={card} revealed={revealed} />
        ) : canCheckTyped && !revealed ? (
          <ProductiveBody card={card} lesson={Boolean(lesson)} />
        ) : (
          <VocabBody
            card={card}
            revealed={revealed}
            genderColor={genderColor}
            playWord={playWord}
            playExample={playExample}
            typedResult={typedResult}
            typedAnswer={typed}
            lesson={Boolean(lesson)}
          />
        )}
      </div>

      {!lesson && revealed && card.fields.spanish && card.reps >= 5 && (
        <ContextEscalation card={card} />
      )}

      {card.fields.audio?.word && (
        <audio ref={wordAudioRef} src={card.fields.audio.word} preload="auto" />
      )}
      {card.fields.audio?.example && (
        <audio ref={exAudioRef} src={card.fields.audio.example} preload="auto" />
      )}

      {!revealed && canCheckTyped ? (
        <div className="w-full flex flex-col gap-2">
          <input
            autoFocus
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) checkTyped();
            }}
            lang="es"
            enterKeyHint="done"
            aria-label={lesson ? "Odpowiedź po hiszpańsku" : "Spanish translation"}
            placeholder={lesson ? "Wpisz po hiszpańsku" : "type Spanish translation"}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-transparent px-4 py-3 text-center text-lg outline-none focus:ring-2 focus:ring-zinc-500/40"
          />
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={giveUp}
              className="rounded-full border border-zinc-300 dark:border-zinc-700 px-5 py-2 text-sm text-zinc-600 dark:text-zinc-300 hover:border-zinc-500"
            >
              {lesson ? "Nie wiem" : "I don't know"}
            </button>
            <button
              type="button"
              onClick={checkTyped}
              disabled={!typed.trim()}
              className="rounded-full bg-zinc-900 dark:bg-zinc-50 text-zinc-50 dark:text-zinc-900 px-5 py-2 text-sm disabled:opacity-50"
            >
              {lesson ? "Sprawdź" : "Check (enter)"}
            </button>
          </div>
        </div>
      ) : !revealed ? (
        <button
          type="button"
          onClick={() => setRevealed(true)}
          disabled={isPending || saving}
          className="inline-flex items-center justify-center rounded-full bg-zinc-900 dark:bg-zinc-50 px-8 py-3 text-sm font-medium text-zinc-50 dark:text-zinc-900 hover:opacity-90 disabled:opacity-50"
        >
          Reveal (space)
        </button>
      ) : typedResult ? (
        <button
          type="button"
          onClick={() => void rate(typedRating(typedResult))}
          disabled={isPending || saving}
          className={`w-full rounded-lg px-6 py-3 text-white text-sm font-medium disabled:opacity-50 ${
            typedResult === "correct"
              ? "bg-emerald-500 hover:bg-emerald-600"
              : "bg-rose-500 hover:bg-rose-600"
          }`}
        >
          {lesson ? "Dalej" : "Continue (enter)"}
        </button>
      ) : (
        <div className="grid grid-cols-4 gap-2 w-full">
          {RATING_BUTTONS.map((b) => (
            <button
              key={b.rating}
              type="button"
              onClick={() => rate(b.rating)}
              disabled={isPending || saving}
              className={`flex flex-col items-center justify-center rounded-lg px-2 py-3 text-white text-sm font-medium disabled:opacity-50 ${b.cls}`}
            >
              <span>{b.label}</span>
              <span className="text-[10px] opacity-80">{b.key}</span>
            </button>
          ))}
        </div>
      )}
      {rateError && <p className="text-xs text-rose-500">{rateError}</p>}
    </div>
  );
}

function ContextEscalation({ card }: { card: ReviewCard }) {
  const [pending, setPending] = useState(false);
  const [examples, setExamples] = useState<{ es: string; en: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setPending(true);
    setError(null);
    const res = await fetch("/api/examples", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spanish: card.fields.spanish,
        english: card.fields.english,
        level: "A2",
      }),
    });
    setPending(false);
    if (!res.ok) {
      setError(
        res.status === 503
          ? "Set ANTHROPIC_API_KEY to enable."
          : `error ${res.status}`,
      );
      return;
    }
    const body = (await res.json()) as { examples: { es: string; en: string }[] };
    setExamples(body.examples);
  }

  if (!examples && !error) {
    return (
      <button
        type="button"
        onClick={load}
        disabled={pending}
        className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline disabled:opacity-50"
      >
        {pending ? "thinking…" : "✨ more examples"}
      </button>
    );
  }
  if (error) return <p className="text-xs text-rose-500">{error}</p>;
  return (
    <div className="w-full rounded-lg bg-zinc-50 dark:bg-zinc-900 p-3 text-xs space-y-2">
      {examples!.map((e, i) => (
        <div key={i}>
          <p className="text-zinc-900 dark:text-zinc-100">{e.es}</p>
          <p className="text-zinc-500 italic">{e.en}</p>
        </div>
      ))}
    </div>
  );
}

function tenseLabel(tense: string | undefined): string | undefined {
  const known = TENSES.find((t) => t === tense);
  return known ? TENSE_LABELS[known] : tense;
}

function ClozeBody({ card, revealed }: { card: ReviewCard; revealed: boolean }) {
  const sentence = card.fields.sentence ?? "";
  const answer = card.fields.answer ?? "";
  const parts = sentence.split("___");
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="text-xs uppercase tracking-wide text-zinc-500">
        {card.fields.infinitive} · {card.fields.person} · {tenseLabel(card.fields.tense)}
      </div>
      <div className="text-3xl font-medium text-zinc-900 dark:text-zinc-50">
        {parts.map((part, i) => (
          <span key={`p${i}`}>
            {part}
            {i < parts.length - 1 &&
              (revealed ? (
                <span className="text-emerald-500 font-semibold">{answer}</span>
              ) : (
                <span className="text-zinc-400">___</span>
              ))}
          </span>
        ))}
      </div>
      {revealed && card.fields.sentenceEnglish && (
        <div className="text-sm text-zinc-500 italic">{card.fields.sentenceEnglish}</div>
      )}
    </div>
  );
}

function ProductiveBody({ card, lesson }: { card: ReviewCard; lesson: boolean }) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <div className="text-xs uppercase tracking-wide text-zinc-500">
        {lesson ? "Jak to powiedzieć po hiszpańsku?" : "Type the Spanish for:"}
      </div>
      <div lang="en" className="text-3xl font-semibold text-zinc-900 dark:text-zinc-50">
        {card.fields.english}
      </div>
      {card.fields.exampleEnglish && (
        <div className="text-sm text-zinc-500 italic">{card.fields.exampleEnglish}</div>
      )}
    </div>
  );
}

type Mode = "receptive" | "productive";

function reviewQuery(mode: Mode, since: string, deckId?: string): Record<string, string> {
  return deckId ? { mode, since, deck: deckId } : { mode, since };
}

function EndSessionLink({
  since,
  deckId,
  mode,
  label,
  disabled = false,
}: {
  since: string;
  deckId?: string;
  mode: Mode;
  label: string;
  disabled?: boolean;
}) {
  const cls =
    "rounded-full border border-zinc-300 dark:border-zinc-700 px-3 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-300";
  if (disabled) {
    return (
      <span aria-disabled="true" className={`${cls} opacity-50`}>
        {label}
      </span>
    );
  }
  return (
    <Link
      href={{ pathname: "/review/summary", query: reviewQuery(mode, since, deckId) }}
      className={`${cls} hover:bg-zinc-100 dark:hover:bg-zinc-900`}
    >
      {label}
    </Link>
  );
}

function ModeSwitch({ mode, deckId, since }: { mode: Mode; deckId?: string; since: string }) {
  return (
    <div className="flex gap-1 text-xs">
      {(["receptive", "productive"] as const).map((m) => (
        <Link
          key={m}
          href={{ pathname: "/review", query: reviewQuery(m, since, deckId) }}
          className={`rounded-full px-3 py-1 ${
            mode === m
              ? "bg-zinc-900 dark:bg-zinc-50 text-zinc-50 dark:text-zinc-900"
              : "border border-zinc-300 dark:border-zinc-700"
          }`}
        >
          {m === "receptive" ? "ES → EN" : "EN → ES"}
        </Link>
      ))}
    </div>
  );
}

function VocabBody({
  card,
  revealed,
  genderColor,
  playWord,
  playExample,
  typedResult,
  typedAnswer,
  lesson,
}: {
  card: ReviewCard;
  revealed: boolean;
  genderColor: string;
  playWord: () => void;
  playExample: () => void;
  typedResult?: "correct" | "wrong" | null;
  typedAnswer?: string;
  lesson: boolean;
}) {
  const { article, noun } = vocabPresentation({
    spanish: card.fields.spanish ?? "",
    gender: card.fields.gender,
  });
  return (
    <>
      <div className="flex items-center gap-3">
        <div className="text-5xl font-semibold text-zinc-900 dark:text-zinc-50">
          {article && <span className={genderColor}>{article} </span>}
          {noun}
        </div>
        {card.fields.audio?.word && (
          <button
            type="button"
            onClick={playWord}
            aria-label="Play pronunciation"
            className="text-2xl text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            🔊
          </button>
        )}
      </div>
      {revealed && typedResult && (
        <div className="text-sm" role="status">
          {typedResult === "correct" ? (
            <span className="text-emerald-600 dark:text-emerald-400">
              {lesson ? "✓ Dobrze!" : `✓ you typed: ${typedAnswer}`}
            </span>
          ) : typedAnswer?.trim() ? (
            <span className="text-rose-600 dark:text-rose-400">
              {lesson ? "✗ Twoja odpowiedź" : "✗ you typed"}: {typedAnswer}
            </span>
          ) : (
            <span className="text-zinc-500">{lesson ? "Wróci w powtórkach" : "✗ didn't know"}</span>
          )}
        </div>
      )}
      {revealed && card.fields.mnemonic && (
        <div className="mt-3 rounded-lg bg-amber-500/10 border border-amber-500/40 p-3 text-left text-xs">
          <div className="font-semibold text-amber-600 dark:text-amber-400">
            ✨ {card.fields.mnemonic.keyword}
          </div>
          <p className="mt-1 text-zinc-600 dark:text-zinc-300 italic">
            {card.fields.mnemonic.scene}
          </p>
        </div>
      )}
      {revealed && (
        <>
          {card.noteType === "false_friend" && card.fields.englishTrap && (
            <div className="text-sm text-rose-500">
              not <span className="line-through">{card.fields.englishTrap}</span>
            </div>
          )}
          <div className="text-xl text-zinc-600 dark:text-zinc-300">
            {card.noteType === "false_friend" && <span className="text-emerald-500">= </span>}
            {card.fields.english}
          </div>
          {card.fields.example && (
            <div className="mt-4 text-sm text-zinc-500 dark:text-zinc-400 italic flex items-center justify-center gap-2">
              <span>&ldquo;{card.fields.example}&rdquo;</span>
              {card.fields.audio?.example && (
                <button
                  type="button"
                  onClick={playExample}
                  aria-label="Play example"
                  className="not-italic text-base hover:text-zinc-900 dark:hover:text-zinc-100"
                >
                  🔊
                </button>
              )}
            </div>
          )}
          {card.fields.exampleEnglish && (
            <div className="text-sm text-zinc-500 dark:text-zinc-400">
              {card.fields.exampleEnglish}
            </div>
          )}
        </>
      )}
    </>
  );
}

function CountsBar({ counts }: { counts: Counts }) {
  return (
    <div className="flex gap-4 text-xs text-zinc-500">
      <span>
        new <span className="text-zinc-900 dark:text-zinc-100 font-semibold">{counts.new}</span>
      </span>
      <span>
        learn <span className="text-amber-500 font-semibold">{counts.learning}</span>
      </span>
      <span>
        review <span className="text-emerald-500 font-semibold">{counts.review}</span>
      </span>
    </div>
  );
}
