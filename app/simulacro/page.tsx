"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { BackLink, Card, Page, buttonClass, inputClass } from "@/components/ui";
import type { ExamGrade, ExamQuestion } from "@/lib/prompts";

// Lo que el alumno recibe al empezar: sin respuesta modelo ni correcta.
type StudentQuestion = Pick<ExamQuestion, "kind" | "prompt" | "options" | "points">;
// Simulacro en curso, guardado en el móvil para no perder lo escrito si se cierra la app.
type Draft = { id: string; questions: StudentQuestion[]; answers: string[] };
type Graded = { score: number; grade: ExamGrade; questions: ExamQuestion[] };

const draftKey = (topicId: string) => `quizcasa:simulacro:${topicId}`;

export default function ExamPage() {
  return (
    <Suspense>
      <Exam />
    </Suspense>
  );
}

function Exam() {
  const topicId = useSearchParams().get("tema") ?? "";
  const supabase = createClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [index, setIndex] = useState(0);
  const [status, setStatus] = useState<"loading" | "answering" | "grading" | "done">("loading");
  const [error, setError] = useState<string | null>(null);
  const [graded, setGraded] = useState<Graded | null>(null);
  // Nota del simulacro anterior del tema, para celebrar si mejora.
  const [previousScore, setPreviousScore] = useState<number | null>(null);
  // En desarrollo, StrictMode ejecuta el efecto dos veces: sin esto se crearían dos simulacros.
  const started = useRef(false);

  async function start() {
    setError(null);
    setStatus("loading");
    const saved = localStorage.getItem(draftKey(topicId));
    if (saved) {
      setDraft(JSON.parse(saved) as Draft);
      setStatus("answering");
      return;
    }
    try {
      const res = await fetch("/api/exam", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topicId }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "No se pudo crear el simulacro");
      const fresh: Draft = { id: body.id, questions: body.questions, answers: body.questions.map(() => "") };
      localStorage.setItem(draftKey(topicId), JSON.stringify(fresh));
      setDraft(fresh);
      setIndex(0);
      setStatus("answering");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    start();
    supabase
      .from("exams")
      .select("score")
      .eq("topic_id", topicId)
      .not("finished_at", "is", null)
      .order("finished_at", { ascending: false })
      .limit(1)
      .then(({ data }) => setPreviousScore(data?.[0]?.score ?? null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function setAnswer(value: string) {
    if (!draft) return;
    const next = { ...draft, answers: draft.answers.map((a, i) => (i === index ? value : a)) };
    setDraft(next);
    localStorage.setItem(draftKey(topicId), JSON.stringify(next));
  }

  async function submit() {
    if (!draft) return;
    const blanks = draft.answers.filter((a) => !a.trim()).length;
    if (blanks && !confirm(`Te quedan ${blanks} sin responder. Escribir algo, aunque sea parte, también suma. ¿Entregar igualmente?`)) return;
    setError(null);
    setStatus("grading");
    try {
      const res = await fetch("/api/exam", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ examId: draft.id, answers: draft.answers }),
      });
      const body = await res.json();
      // Ya entregado (por ejemplo, desde otra pestaña): el borrador ya no sirve.
      if (res.status === 409) localStorage.removeItem(draftKey(topicId));
      if (!res.ok) throw new Error(body.error ?? "No se pudo corregir");
      localStorage.removeItem(draftKey(topicId));
      setGraded(body as Graded);
      setStatus("done");
    } catch (e) {
      setError((e as Error).message);
      setStatus("answering");
    }
  }

  function newExam() {
    if (graded) setPreviousScore(graded.score);
    setGraded(null);
    setDraft(null);
    start();
  }

  const back = <BackLink href={`/tema/${topicId}`} label="Tema" />;

  if (status === "loading") {
    return (
      <Page>
        {back}
        {error ? (
          <Card>
            <p className="font-bold mb-3">{error}</p>
            <button onClick={start} className={buttonClass}>Reintentar</button>
          </Card>
        ) : (
          <p className="text-center py-16 text-muted">📝 Preparando tu simulacro… (puede tardar un minuto)</p>
        )}
      </Page>
    );
  }

  if (status === "grading") {
    return (
      <Page>
        <p className="text-center py-16 text-muted">✍️ Corrigiendo tus respuestas…</p>
      </Page>
    );
  }

  if (status === "done" && graded) {
    return (
      <Page>
        {back}
        <Results graded={graded} answers={draft?.answers ?? []} previousScore={previousScore} topicId={topicId} onNew={newExam} />
      </Page>
    );
  }

  if (!draft) return null;
  const q = draft.questions[index];
  const last = index + 1 >= draft.questions.length;

  return (
    <Page>
      {back}
      <div className="flex items-center gap-3 font-black mb-4">
        <span>📝 Simulacro</span>
        <div className="flex-1 h-2 rounded-full bg-white/15 overflow-hidden">
          <div className="h-full bg-k-purple transition-all" style={{ width: `${((index + 1) / draft.questions.length) * 100}%` }} />
        </div>
        <span>{index + 1} / {draft.questions.length}</span>
      </div>

      <Card className="mb-4">
        <p className="text-xs text-muted font-bold mb-1">{q.points} {q.points === 1 ? "punto" : "puntos"}</p>
        <p className="text-lg font-extrabold">{q.prompt}</p>
      </Card>

      {q.kind === "mc" ? (
        <div className="grid gap-2 mb-4">
          {q.options.map((o) => (
            <button
              key={o}
              onClick={() => setAnswer(o)}
              className={`rounded-xl p-3 text-left font-bold border-2 transition ${draft.answers[index] === o ? "border-k-purple bg-k-purple/30" : "border-white/15"}`}
            >
              {o}
            </button>
          ))}
        </div>
      ) : (
        <textarea
          key={index}
          className={`${inputClass} min-h-40 mb-1 text-base`}
          placeholder="Escribe tu respuesta con tus palabras. Si no la sabes entera, escribe lo que recuerdes: también suma."
          maxLength={2000}
          value={draft.answers[index]}
          onChange={(e) => setAnswer(e.target.value)}
        />
      )}
      {q.kind === "abierta" && <p className="text-xs text-muted mb-4">Sin prisa: no hay tiempo límite.</p>}

      {error && <p className="text-k-red font-bold mb-3">{error}</p>}

      <div className="flex gap-2">
        <button disabled={index === 0} onClick={() => setIndex(index - 1)} className={`${buttonClass} !bg-white/10 flex-1`}>
          ← Anterior
        </button>
        {last ? (
          <button onClick={submit} className={`${buttonClass} !bg-k-green flex-1`}>Entregar ✓</button>
        ) : (
          <button onClick={() => setIndex(index + 1)} className={`${buttonClass} flex-1`}>Siguiente →</button>
        )}
      </div>
    </Page>
  );
}

function Results({
  graded,
  answers,
  previousScore,
  topicId,
  onNew,
}: {
  graded: Graded;
  answers: string[];
  previousScore: number | null;
  topicId: string;
  onNew: () => void;
}) {
  const { score, grade, questions } = graded;
  const improved = previousScore !== null && score > previousScore;
  return (
    <>
      <div className="text-center mb-6 animate-pop">
        <p className="text-6xl mb-2">{improved ? "🚀" : score >= 7 ? "🏆" : score >= 5 ? "💪" : "🌱"}</p>
        <p className="text-5xl font-black">{score.toLocaleString("es")} <span className="text-2xl text-muted">/ 10</span></p>
        {/* Se compara solo con su simulacro anterior, nunca con otros. */}
        <p className="mt-2 font-bold">
          {improved
            ? `¡Mejoraste! El anterior fue ${previousScore!.toLocaleString("es")} 🎉`
            : score >= 7
              ? "¡Estás preparado! Sigue repasando para mantenerlo."
              : score >= 5
                ? "¡Vas por buen camino! Repasa lo de abajo y vuelve a intentarlo."
                : "Ahora sabes exactamente qué repasar. Eso es lo más útil antes del examen. 📚"}
        </p>
      </div>

      {grade.strengths.length > 0 && (
        <Card className="mb-4">
          <h2 className="font-black mb-2">💪 Ya dominas</h2>
          <ul className="list-disc pl-5 space-y-1">{grade.strengths.map((s) => <li key={s}>{s}</li>)}</ul>
        </Card>
      )}
      {grade.to_review.length > 0 && (
        <Card className="mb-4">
          <h2 className="font-black mb-2">🎯 Para repasar</h2>
          <ul className="list-disc pl-5 space-y-1 mb-3">{grade.to_review.map((s) => <li key={s}>{s}</li>)}</ul>
          <Link href={`/jugar?tema=${topicId}`} className="text-k-blue font-bold">▶ Repasar el tema jugando →</Link>
        </Card>
      )}

      <h2 className="font-black text-lg mb-3">Pregunta por pregunta</h2>
      <div className="space-y-3 mb-6">
        {questions.map((q, i) => {
          const r = grade.results[i];
          return (
            <Card key={i}>
              <div className="flex justify-between gap-3 mb-1">
                <p className="font-bold">{q.prompt}</p>
                <span className={`shrink-0 font-black ${r.score >= q.points ? "text-k-green" : r.score > 0 ? "text-k-yellow" : "text-muted"}`}>
                  {r.score.toLocaleString("es")}/{q.points.toLocaleString("es")}
                </span>
              </div>
              <p className="text-sm text-muted mb-2">Tu respuesta: {answers[i]?.trim() || "(sin responder)"}</p>
              <p className="text-sm mb-2">💡 {r.feedback}</p>
              {r.score < q.points && (
                <p className="text-sm text-green-300">✓ {q.kind === "mc" ? q.options[q.correct_index] : q.model_answer}</p>
              )}
            </Card>
          );
        })}
      </div>

      <div className="flex flex-col gap-3">
        <button onClick={onNew} className={`${buttonClass} py-3`}>📝 Hacer otro simulacro</button>
        <Link href={`/tema/${topicId}`} className="text-center font-bold text-muted py-2">Volver al tema</Link>
      </div>
    </>
  );
}
