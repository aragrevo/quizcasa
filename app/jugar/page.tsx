"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { CHALLENGE_SIZE, examWindow } from "@/lib/challenge";
import { nextReviewState } from "@/lib/leitner";
import { mostMissed, type QuestionWithAttempts } from "@/lib/missed";
import type { Lesson as LessonData } from "@/lib/prompts";
import { shuffle } from "@/lib/shuffle";
import { levelInfo, xpFor } from "@/lib/stats";
import type { Question } from "@/lib/types";
import { Lesson } from "@/components/Lesson";
import { ReadingSummary } from "@/components/ReadingSummary";

const MAX_QUESTIONS = 15;
// Sin límite por pregunta: el tiempo solo se guarda como dato, con un tope para
// que una pausa larga no infle los minutos del panel.
const MAX_TIME_MS = 5 * 60 * 1000;
// Tras este tiempo seguido jugando se sugiere un descanso al acabar la partida.
const BREAK_AFTER_MS = 15 * 60 * 1000;
const BREAK_MINUTES = 5;
const SESSION_KEY = "quizcasa:session-ms";
const ANSWER_STYLES = [
  { bg: "bg-k-red", shape: "▲" },
  { bg: "bg-k-blue", shape: "◆" },
  { bg: "bg-k-yellow", shape: "●" },
  { bg: "bg-k-green", shape: "■" },
];

// La materia y el tema van en cada pregunta porque el repaso mezcla temas; el
// texto, para poder consultarlo en las preguntas de comprensión lectora.
type PlayQuestion = Question & {
  topics: { title: string; subjects: { name: string } | null } | null;
  passages: { title: string; body: string } | null;
};
type PlayPassage = { id: string; topic_id: string; title: string; body: string; summary: { prompt: string } | null };
type Result = { question: PlayQuestion; chosen: number; chosenText: string; correct: boolean; points: number };

const QUESTION_FIELDS = "*, topics(title, subjects(name)), passages(title, body)";

// Baraja las opciones (también Verdadero/Falso) en la copia que usa el juego, para que
// el alumno no memorice la posición o el color de la respuesta. La BD no cambia.
function shuffleOptions<Q extends Question>(q: Q): Q {
  const order = shuffle(q.options.map((_, i) => i));
  return {
    ...q,
    options: order.map((i) => q.options[i]),
    // Las preguntas viejas no tienen feedback por opción: se deja vacío.
    option_feedback: q.option_feedback?.length === q.options.length ? order.map((i) => q.option_feedback[i]) : [],
    correct_index: order.indexOf(q.correct_index),
  };
}

// Empieza por lo fácil y sube de dificultad, mezclando dentro de cada nivel.
function orderByDifficulty<Q extends Question>(qs: Q[]) {
  return [1, 2, 3].flatMap((d) => shuffle(qs.filter((q) => q.difficulty === d)));
}

function beep(ok: boolean) {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    // El fallo suena suave y grave: equivocarse es parte de aprender, no un castigo.
    osc.frequency.value = ok ? 880 : 300;
    osc.type = ok ? "triangle" : "sine";
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch {
    // Sin audio disponible: el juego sigue igual.
  }
}

export default function PlayPage() {
  return (
    <Suspense>
      <Game />
    </Suspense>
  );
}

function Game() {
  const params = useSearchParams();
  const topicId = params.get("tema");
  // Modo lectura: un texto de comprensión lectora y sus preguntas.
  const passageId = params.get("lectura");
  // Modo "falladas": solo las preguntas del tema que más se han fallado.
  const missedMode = topicId !== null && params.get("modo") === "falladas";
  // Para comparar con la partida anterior del mismo tema y modo.
  const lastScoreKey = `quizcasa:last:${topicId ?? (passageId ? `lectura-${passageId}` : "reto")}:${missedMode ? "falladas" : "normal"}`;
  const supabase = createClient();

  const [questions, setQuestions] = useState<PlayQuestion[] | null>(null);
  const [loadingText, setLoadingText] = useState("Cargando…");
  // Aviso si no se pudieron crear las variantes del modo falladas.
  const [notice, setNotice] = useState<string | null>(null);
  // En desarrollo, StrictMode ejecuta el efecto dos veces: sin esto se crearían
  // las variantes dos veces.
  const variantsRequested = useRef(false);
  // Repaso del tema que se hace siempre antes de jugarlo; null si no hay o falló.
  const [lesson, setLesson] = useState<LessonData | null>(null);
  const [passage, setPassage] = useState<PlayPassage | null>(null);
  // Capa con el texto de la pregunta actual (comprensión lectora).
  const [showText, setShowText] = useState(false);
  const [index, setIndex] = useState(0);
  // "think": solo se ve el enunciado, para intentar recordar la respuesta antes de ver opciones.
  // "reading": el texto de la lectura, sin tiempo, antes de las preguntas.
  const [phase, setPhase] = useState<"lesson" | "reading" | "countdown" | "think" | "question" | "feedback" | "end">(
    topicId ? "lesson" : passageId ? "reading" : "countdown",
  );
  const [countdown, setCountdown] = useState(3);
  // XP antes de la partida, para avisar si sube de nivel; null si aún no se sabe.
  const [xpBefore, setXpBefore] = useState<number | null>(null);
  // % de la partida anterior de este tema y modo (null si no hay).
  const [lastPct, setLastPct] = useState<number | null>(null);
  // Tras jugar seguido mucho rato se sugiere un descanso; breakLeft = segundos que quedan si lo aceptó.
  const [suggestBreak, setSuggestBreak] = useState(false);
  const [breakLeft, setBreakLeft] = useState<number | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [streak, setStreak] = useState(0);
  const startedAt = useRef(0);

  // Cambia las preguntas por variantes nuevas (otra redacción del mismo concepto)
  // para que no reconozca la respuesta de memoria. Si falla, juega las de siempre.
  async function withVariants(missed: PlayQuestion[]): Promise<PlayQuestion[]> {
    setLoadingText("Creando preguntas nuevas…");
    try {
      const res = await fetch("/api/variants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topicId, questionIds: missed.map((q) => q.id) }),
      });
      if (!res.ok) throw new Error();
      const { questions: variants } = (await res.json()) as { questions: PlayQuestion[] };
      // Las que no tuvieron variante se juegan como estaban.
      const replaced = new Set(variants.map((v) => v.variant_of));
      return [...variants, ...missed.filter((q) => !replaced.has(q.variant_of ?? q.id))];
    } catch {
      setNotice("No se pudieron crear preguntas nuevas: juegas las de siempre");
      return missed;
    }
  }

  // Lee el repaso guardado del tema o lo crea. Si falla, se juega sin repaso.
  async function loadLesson(): Promise<LessonData | null> {
    const { data } = await supabase.from("topics").select("lesson, kind").eq("id", topicId).single();
    // Los temas de lectura no tienen apuntes: el repaso es leer el texto.
    if (data?.kind === "lectura") return null;
    if (data?.lesson) return data.lesson as LessonData;
    setLoadingText("Preparando el repaso del tema…");
    try {
      const res = await fetch("/api/lesson", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topicId }),
      });
      if (!res.ok) throw new Error();
      return ((await res.json()) as { lesson: LessonData }).lesson;
    } catch {
      setNotice("No se pudo preparar el repaso: vamos directo al juego");
      return null;
    }
  }

  const loadQuestions = useCallback(async () => {
    let qs: PlayQuestion[];
    if (missedMode) {
      if (variantsRequested.current) return;
      variantsRequested.current = true;
      const { data } = await supabase
        .from("questions")
        .select(`${QUESTION_FIELDS}, attempts(correct)`)
        .eq("topic_id", topicId)
        .eq("retired", false);
      const missed = mostMissed((data ?? []) as (PlayQuestion & QuestionWithAttempts)[]);
      qs = shuffle(missed.length ? await withVariants(missed) : missed).map(shuffleOptions);
    } else if (passageId) {
      const [{ data: p }, { data }] = await Promise.all([
        supabase.from("passages").select("id, topic_id, title, body, summary").eq("id", passageId).single(),
        supabase.from("questions").select(QUESTION_FIELDS).eq("retired", false).eq("passage_id", passageId),
      ]);
      setPassage(p as PlayPassage | null);
      qs = orderByDifficulty(shuffle((data ?? []) as PlayQuestion[]).slice(0, MAX_QUESTIONS).map(shuffleOptions));
    } else if (topicId) {
      const { data } = await supabase.from("questions").select(QUESTION_FIELDS).eq("retired", false).eq("topic_id", topicId);
      // Primero se elige una muestra al azar y luego se ordena: si se ordenara antes,
      // recortar a MAX_QUESTIONS dejaría siempre fuera las difíciles.
      qs = orderByDifficulty(shuffle((data ?? []) as PlayQuestion[]).slice(0, MAX_QUESTIONS).map(shuffleOptions));
    } else {
      // Reto de hoy: las que tocan por Leitner y, si faltan, las menos dominadas
      // de temas con examen en los próximos días.
      const { data: due } = await supabase
        .from("questions")
        .select(QUESTION_FIELDS)
        .eq("retired", false)
        .lte("next_review", new Date().toISOString());
      const picked = shuffle((due ?? []) as PlayQuestion[]).slice(0, CHALLENGE_SIZE);
      if (picked.length < CHALLENGE_SIZE) {
        const exams = examWindow();
        const { data: upcoming } = await supabase
          .from("questions")
          .select(`${QUESTION_FIELDS}, exam:topics!inner(exam_date)`)
          .eq("retired", false)
          .gte("exam.exam_date", exams.from)
          .lte("exam.exam_date", exams.to);
        const taken = new Set(picked.map((q) => q.id));
        const extra = shuffle((upcoming ?? []) as PlayQuestion[])
          .filter((q) => !taken.has(q.id))
          .sort((a, b) => a.box - b.box);
        picked.push(...extra.slice(0, CHALLENGE_SIZE - picked.length));
      }
      qs = shuffle(picked).map(shuffleOptions);
    }
    if (topicId && qs.length) {
      const l = await loadLesson();
      setLesson(l);
      if (!l) setPhase("countdown");
    }
    setQuestions(qs);
    const last = localStorage.getItem(lastScoreKey);
    setLastPct(last === null ? null : Number(last));
    // XP actual con conteos, sin traer todos los intentos.
    const [{ count: answers }, { count: correct }, { count: exams }] = await Promise.all([
      supabase.from("attempts").select("id", { count: "exact", head: true }),
      supabase.from("attempts").select("id", { count: "exact", head: true }).eq("correct", true),
      supabase.from("exams").select("id", { count: "exact", head: true }).not("finished_at", "is", null),
    ]);
    if (answers !== null && correct !== null) setXpBefore(xpFor(answers, correct, exams ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId, missedMode, passageId]);

  useEffect(() => {
    loadQuestions();
  }, [loadQuestions]);

  function restart(qs: PlayQuestion[]) {
    // La partida que acaba de terminar pasa a ser la referencia de la siguiente.
    const correctCount = results.filter((r) => r.correct).length;
    setLastPct(Math.round((correctCount / results.length) * 100));
    setXpBefore((xp) => (xp === null ? null : xp + xpFor(results.length, correctCount)));
    setQuestions(qs.map(shuffleOptions));
    setIndex(0);
    setResults([]);
    setStreak(0);
    setCountdown(3);
    setPhase("countdown");
  }

  useEffect(() => {
    if (phase !== "countdown" || !questions?.length) return;
    if (countdown === 0) {
      setPhase("think");
      startedAt.current = Date.now();
      return;
    }
    const t = setTimeout(() => setCountdown((c) => c - 1), 700);
    return () => clearTimeout(t);
  }, [phase, countdown, questions]);

  const answer = useCallback(
    (chosen: number) => {
      if (!questions || phase !== "question") return;
      const q = questions[index];
      const elapsed = Math.min(Date.now() - startedAt.current, MAX_TIME_MS);
      const correct = chosen === q.correct_index;
      const newStreak = correct ? streak + 1 : 0;
      // Puntos por esfuerzo, no por rapidez: 100 por responder, 400 más por
      // acertar y bonus de racha. Pensar con calma no resta.
      const points = 100 + (correct ? 400 + Math.min(newStreak - 1, 5) * 100 : 0);
      beep(correct);
      setStreak(newStreak);
      setResults((r) => [...r, { question: q, chosen, chosenText: q.options[chosen], correct, points }]);
      setPhase("feedback");
      sessionStorage.setItem(SESSION_KEY, String(Number(sessionStorage.getItem(SESSION_KEY) ?? 0) + elapsed));

      supabase.from("attempts").insert({ question_id: q.id, correct, time_ms: elapsed }).then();
      supabase.from("questions").update(nextReviewState(q.box, correct)).eq("id", q.id).then();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [questions, phase, index, streak],
  );

  // Cuenta atrás del descanso, si lo aceptó.
  useEffect(() => {
    if (breakLeft === null) return;
    if (breakLeft === 0) {
      setBreakLeft(null);
      setSuggestBreak(false);
      return;
    }
    const t = setTimeout(() => setBreakLeft((s) => (s ?? 1) - 1), 1000);
    return () => clearTimeout(t);
  }, [breakLeft]);

  function finish() {
    const pct = Math.round((results.filter((r) => r.correct).length / results.length) * 100);
    localStorage.setItem(lastScoreKey, String(pct));
    if (Number(sessionStorage.getItem(SESSION_KEY) ?? 0) >= BREAK_AFTER_MS) {
      sessionStorage.setItem(SESSION_KEY, "0");
      setSuggestBreak(true);
    }
    setPhase("end");
  }

  function next() {
    if (!questions) return;
    if (index + 1 >= questions.length) {
      finish();
    } else {
      setIndex(index + 1);
      setShowText(false);
      startedAt.current = Date.now();
      setPhase("think");
    }
  }

  const backHref = topicId ? `/tema/${topicId}` : passage ? `/tema/${passage.topic_id}` : "/";
  const score = results.reduce((s, r) => s + r.points, 0);

  if (!questions) return <Screen>{loadingText}</Screen>;

  if (!questions.length) {
    return (
      <Screen>
        <p className="text-5xl mb-4">🎉</p>
        <p className="text-2xl font-black mb-6">{missedMode ? "Aún no has fallado ninguna pregunta" : "No hay preguntas pendientes"}</p>
        <Link href={backHref} className="rounded-xl bg-white text-k-purple font-black px-6 py-3">Volver</Link>
      </Screen>
    );
  }

  if (phase === "reading" && passage) {
    return (
      <main className="min-h-dvh bg-k-purple text-white flex flex-col p-3 gap-3">
        <div className="flex items-center justify-between font-black">
          <Link href={backHref} className="opacity-70">✕</Link>
          <span>📖 Lee con calma</span>
          <span />
        </div>
        <ReadingText title={passage.title} body={passage.body} />
        <button onClick={() => setPhase("countdown")} className="rounded-xl bg-white text-k-purple font-black py-4 text-xl">
          Ya lo leí → Empezar
        </button>
        <p className="text-center text-sm opacity-80">Durante las preguntas podrás volver a ver el texto.</p>
      </main>
    );
  }

  if (phase === "lesson" && lesson) {
    return <Lesson lesson={lesson} onDone={() => setPhase("countdown")} />;
  }

  if (phase === "countdown") {
    return (
      <Screen>
        <p className="text-xl font-bold opacity-80 mb-4">{missedMode ? "Las que aún cuestan" : topicId ? "¿Listo?" : "Reto de hoy"}</p>
        {notice && <p className="text-sm opacity-80 mb-4">{notice}</p>}
        <p key={countdown} className="text-9xl font-black animate-pop">{countdown || "¡Ya!"}</p>
      </Screen>
    );
  }

  if (phase === "end") {
    const correctCount = results.filter((r) => r.correct).length;
    const pct = Math.round((correctCount / results.length) * 100);
    const missed = results.filter((r) => !r.correct);
    const xpGained = xpFor(results.length, correctCount);
    const levelAfter = xpBefore === null ? null : levelInfo(xpBefore + xpGained);
    const levelUp = xpBefore !== null && levelAfter !== null && levelAfter.level > levelInfo(xpBefore).level;
    const improved = lastPct !== null && pct > lastPct;
    return (
      <Screen>
        <div className="w-full max-w-lg">
          {breakLeft !== null ? (
            <div className="bg-white/10 rounded-2xl p-6 mb-6 animate-pop">
              <p className="text-5xl mb-2">🧘</p>
              <p className="text-2xl font-black mb-1">Descanso</p>
              <p className="text-5xl font-black tabular-nums">
                {Math.floor(breakLeft / 60)}:{String(breakLeft % 60).padStart(2, "0")}
              </p>
              <p className="text-sm opacity-80 mt-2">Levántate, bebe agua, estira un poco. Tu cerebro guarda lo aprendido mientras descansas.</p>
              <button onClick={() => { setBreakLeft(null); setSuggestBreak(false); }} className="mt-4 font-bold opacity-80">
                Terminar descanso
              </button>
            </div>
          ) : (
            suggestBreak && (
              <div className="bg-k-blue rounded-2xl p-4 mb-6 animate-pop">
                <p className="font-black text-lg">Llevas más de 15 minutos concentrado 💪</p>
                <p className="text-sm opacity-90 mb-3">Un descanso corto ayuda a recordar mejor.</p>
                <div className="flex gap-2 justify-center">
                  <button onClick={() => setBreakLeft(BREAK_MINUTES * 60)} className="rounded-xl bg-white text-k-blue font-black px-4 py-2">
                    Descansar {BREAK_MINUTES} min
                  </button>
                  <button onClick={() => setSuggestBreak(false)} className="rounded-xl bg-white/20 font-bold px-4 py-2">Seguir</button>
                </div>
              </div>
            )
          )}
          <p className="text-6xl text-center mb-2 animate-pop">{levelUp ? "🎉" : pct >= 80 ? "🏆" : pct >= 50 ? "💪" : "🌱"}</p>
          {levelUp && levelAfter && (
            <p className="text-center text-2xl font-black text-k-yellow mb-1 animate-pop">
              ¡Subiste al nivel {levelAfter.level} · {levelAfter.name}!
            </p>
          )}
          <p className="text-center text-4xl font-black">{score.toLocaleString("es")} pts</p>
          <p className="text-center font-bold text-k-yellow">+{xpGained} XP</p>
          <p className="text-center text-lg opacity-90 mb-1">
            Acertaste {correctCount} de {results.length} ({pct}%)
          </p>
          {/* Siempre en positivo: se compara solo con su partida anterior, nunca con otros. */}
          <p className="text-center opacity-90 mb-6">
            {improved
              ? `¡Mejoraste! La vez anterior fue ${lastPct}% 🚀`
              : pct >= 80
                ? "¡Excelente! Esto ya lo dominas."
                : pct >= 50
                  ? "¡Vas bien! Un repaso más y lo tienes."
                  : "Cada fallo de hoy es una pregunta que mañana sabrás. 📚"}
          </p>
          {missed.length > 0 && (
            <div className="bg-white/10 rounded-2xl p-4 mb-6 space-y-3 max-h-[40dvh] overflow-y-auto text-left">
              <p className="font-black">Para aprender hoy:</p>
              {missed.map((r) => (
                <div key={r.question.id} className="text-sm">
                  <p className="font-bold">{r.question.prompt}</p>
                  <p className="text-green-300">✓ {r.question.options[r.question.correct_index]}</p>
                  {r.question.option_feedback[r.chosen] && (
                    <p className="text-orange-200">💡 {r.chosenText}: {r.question.option_feedback[r.chosen]}</p>
                  )}
                  <p className="opacity-80 italic">{r.question.explanation}</p>
                </div>
              ))}
            </div>
          )}
          {passage?.summary && <ReadingSummary key={passage.id} passageId={passage.id} prompt={passage.summary.prompt} />}
          <div className="flex flex-col gap-3">
            {missed.length > 0 && (
              <button onClick={() => restart(shuffle(missed.map((r) => r.question)))} className="rounded-xl bg-k-yellow font-black py-3">
                🔁 Intentar otra vez las {missed.length} que faltan
              </button>
            )}
            <button onClick={() => restart(missedMode ? shuffle(questions) : orderByDifficulty(questions))} className="rounded-xl bg-white/20 font-black py-3">
              Jugar otra vez
            </button>
            <Link href={backHref} className="text-center font-bold opacity-80 py-2">Salir</Link>
          </div>
        </div>
      </Screen>
    );
  }

  const q = questions[index];
  const last = results[results.length - 1];

  return (
    <main className="min-h-dvh bg-k-purple text-white flex flex-col p-3 gap-3">
      <div className="flex items-center justify-between font-black">
        <Link href={backHref} className="opacity-70">✕</Link>
        <span>{index + 1} / {questions.length}</span>
        <span>{score.toLocaleString("es")} pts {streak >= 2 && `🔥${streak}`}</span>
      </div>

      <div className="bg-white text-gray-900 rounded-2xl p-5 min-h-32 flex flex-col items-center justify-center text-center shadow-lg">
        <p className="text-xl sm:text-2xl font-extrabold">{q.prompt}</p>
        {q.passages && (
          <button onClick={() => setShowText(true)} className="mt-3 rounded-full bg-k-purple/10 text-k-purple font-bold px-4 py-1">
            📖 Ver texto
          </button>
        )}
      </div>

      {showText && q.passages && (
        <div className="fixed inset-0 z-10 bg-k-purple p-3 flex flex-col gap-3">
          <ReadingText title={q.passages.title} body={q.passages.body} />
          <button onClick={() => setShowText(false)} className="rounded-xl bg-white text-k-purple font-black py-4 text-xl">
            Volver a la pregunta
          </button>
        </div>
      )}

      {phase === "think" && (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center animate-pop">
          <p className="text-5xl">🧠</p>
          <p className="text-lg font-bold opacity-90 max-w-xs">Intenta recordar la respuesta antes de ver las opciones. Sin prisa.</p>
          <button onClick={() => setPhase("question")} className="rounded-xl bg-white text-k-purple font-black py-4 px-8 text-xl">
            Ya lo pensé → ver opciones
          </button>
        </div>
      )}

      {phase === "feedback" && last && (
        <div className={`rounded-2xl p-4 text-center animate-pop ${last.correct ? "bg-k-green" : "bg-k-blue"}`}>
          <p className="text-2xl font-black">
            {last.correct ? `¡Correcto! +${last.points}` : `Casi 💡 +${last.points} por intentarlo`}
          </p>
          {!last.correct && q.option_feedback[last.chosen] && (
            <p className="text-sm mt-1">Elegiste «{last.chosenText}»: {q.option_feedback[last.chosen]}</p>
          )}
          {!last.correct && <p className="font-bold mt-1">Respuesta: {q.options[q.correct_index]}</p>}
          <p className="text-sm mt-1 opacity-95">{q.explanation}</p>
        </div>
      )}

      {phase !== "think" && <div className={`grid gap-3 flex-1 ${q.options.length === 2 ? "grid-cols-2" : "grid-cols-1 sm:grid-cols-2"}`}>
        {q.options.map((option, i) => {
          const style = ANSWER_STYLES[i % ANSWER_STYLES.length];
          const dim = phase === "feedback" && i !== q.correct_index && i !== last?.chosen;
          return (
            <button
              key={i}
              disabled={phase !== "question"}
              onClick={() => answer(i)}
              className={`${style.bg} rounded-2xl p-4 flex items-center gap-3 text-left font-extrabold text-lg shadow-[0_4px_0_rgba(0,0,0,0.25)] active:translate-y-1 active:shadow-none transition min-h-16 ${dim ? "opacity-30" : ""}`}
            >
              <span className="text-2xl">{style.shape}</span>
              <span className="flex-1">{option}</span>
              {phase === "feedback" && i === q.correct_index && <span className="text-2xl">✓</span>}
              {phase === "feedback" && i === last?.chosen && !last.correct && <span className="text-2xl">✕</span>}
            </button>
          );
        })}
      </div>}

      {phase === "feedback" && (
        <button onClick={next} className="rounded-xl bg-white text-k-purple font-black py-4 text-xl">
          {index + 1 >= questions.length ? "Ver resultados" : "Siguiente →"}
        </button>
      )}
    </main>
  );
}

function ReadingText({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex-1 overflow-y-auto bg-white text-gray-900 rounded-2xl p-5 shadow-lg text-left">
      <p className="text-2xl font-black mb-3">{title}</p>
      <p className="text-lg leading-relaxed whitespace-pre-line">{body}</p>
    </div>
  );
}

function Screen({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-dvh bg-k-purple text-white flex flex-col items-center justify-center p-4 text-center">
      {children}
    </main>
  );
}
