"use client";

import { useState } from "react";

type Graded = { score: number; points: number; feedback: string; missing: string[]; model_answer: string };

// Pregunta final de una lectura: explicarla por escrito con sus palabras. La
// corrige la IA (PATCH /api/lectura) con feedback; no cuenta para Leitner.
export function ReadingSummary({ passageId, prompt }: { passageId: string; prompt: string }) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [graded, setGraded] = useState<Graded | null>(null);

  async function grade() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/lectura", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passageId, answer }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "No se pudo corregir");
      setGraded(body as Graded);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white/10 rounded-2xl p-4 mb-6 text-left">
      <p className="font-black mb-1">✍️ Último reto: explícalo con tus palabras</p>
      <p className="mb-3">{prompt}</p>
      {graded ? (
        <div className="space-y-2 animate-pop">
          <p className="text-2xl font-black text-k-yellow">
            {graded.score.toLocaleString("es")} / {graded.points}
          </p>
          <p>💡 {graded.feedback}</p>
          {graded.score < graded.points && <p className="text-sm text-green-300">✓ {graded.model_answer}</p>}
        </div>
      ) : (
        <>
          <textarea
            className="w-full rounded-xl bg-white text-gray-900 p-3 min-h-28 mb-2"
            placeholder="No hace falta que sea perfecto: escribe lo que entendiste."
            maxLength={2000}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          {error && <p className="text-sm text-orange-200 mb-2">{error}</p>}
          <button disabled={busy || !answer.trim()} onClick={grade} className="w-full rounded-xl bg-white text-k-purple font-black py-3 disabled:opacity-50">
            {busy ? "Corrigiendo…" : "Corregir"}
          </button>
        </>
      )}
    </div>
  );
}
