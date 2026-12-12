"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { buildManualReadingPrompt, parsePastedReading, READING_LEVEL_WORDS, READING_TYPES } from "@/lib/prompts";
import { saveReading } from "@/lib/reading";
import type { Passage } from "@/lib/types";
import { Card, buttonClass, inputClass } from "@/components/ui";

type PassageRow = Passage & { questions: { count: number }[] };

// Tema de comprensión lectora: crear textos (inventados o desde fotos) y jugarlos.
// Sustituye en la página del tema a "Crear preguntas" y la lista de preguntas.
export function ReadingPanel({
  topicId,
  subject,
  topic,
  newPhotoIds,
  onChanged,
}: {
  topicId: string;
  subject: string;
  topic: string;
  // Fotos aún sin usar: se convierten en lectura con Claude.
  newPhotoIds: string[];
  onChanged: () => void;
}) {
  const supabase = createClient();
  const [passages, setPassages] = useState<PassageRow[]>([]);
  const [type, setType] = useState<(typeof READING_TYPES)[number]>("narrativo");
  const [theme, setTheme] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [pasted, setPasted] = useState("");
  const [copied, setCopied] = useState(false);

  async function load() {
    const { data } = await supabase
      .from("passages")
      .select("*, questions(count)")
      .eq("topic_id", topicId)
      .eq("questions.retired", false)
      .order("created_at", { ascending: false });
    setPassages((data as PassageRow[]) ?? []);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId]);

  function done(text: string) {
    setMessage(text);
    load();
    onChanged();
  }

  async function invent() {
    setBusy(true);
    setMessage("");
    const res = await fetch("/api/lectura", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topicId, type, theme }),
    });
    const body = await res.json().catch(() => ({ error: "Error inesperado" }));
    setBusy(false);
    if (res.ok) done(`✨ Lectura nueva con ${body.created} preguntas.`);
    else setMessage(body.error);
  }

  async function fromPhotosApi() {
    setBusy(true);
    setMessage("");
    const res = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topicId }),
    });
    const body = await res.json().catch(() => ({ error: "Error inesperado" }));
    setBusy(false);
    if (res.ok) done(`✨ Lectura creada con ${body.created} preguntas.`);
    else setMessage(body.error);
  }

  async function copyPrompt() {
    await navigator.clipboard.writeText(buildManualReadingPrompt(subject, topic));
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }

  async function importPasted() {
    setMessage("");
    try {
      const created = await saveReading(supabase, topicId, parsePastedReading(pasted), { photoIds: newPhotoIds });
      setPasted("");
      done(`✨ Lectura importada con ${created} preguntas.`);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  async function remove(p: PassageRow) {
    if (!confirm(`¿Borrar la lectura «${p.title}» con sus preguntas?`)) return;
    await supabase.from("passages").delete().eq("id", p.id);
    load();
    onChanged();
  }

  return (
    <>
      <Card className="mb-6">
        <h2 className="font-black text-lg mb-1">2. Pide un texto nuevo</h2>
        <p className="text-sm text-muted mb-3">
          Práctica sin límite: la IA escribe un texto en portugués y prepara las preguntas. Empieza corto y se alarga cuando acierta más.
        </p>
        <div className="flex flex-wrap gap-2 mb-3">
          {READING_TYPES.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setType(t)}
              className={`rounded-full px-3 py-1 text-sm font-bold border-2 capitalize ${type === t ? "border-k-purple bg-k-purple/20" : "border-white/15"}`}
            >
              {t}
            </button>
          ))}
        </div>
        <input
          className={`${inputClass} mb-3`}
          placeholder="Sobre qué (opcional): fútbol, el mar, videojuegos…"
          maxLength={200}
          value={theme}
          onChange={(e) => setTheme(e.target.value)}
        />
        <button disabled={busy} onClick={invent} className={`${buttonClass} w-full py-3`}>
          {busy ? "✍️ Preparando la lectura…" : "✨ Crear lectura"}
        </button>
      </Card>

      <Card className="mb-6">
        <h2 className="font-black text-lg mb-1">O usa un texto del libro</h2>
        <ol className="text-sm text-muted list-decimal pl-5 mb-3 space-y-1">
          <li>Sube arriba las fotos del texto.</li>
          <li>Copia el prompt y pégalo en un chat nuevo de claude.ai con esas fotos.</li>
          <li>Copia la respuesta completa de Claude y pégala aquí abajo.</li>
        </ol>
        <button onClick={copyPrompt} className={`${buttonClass} w-full py-3 mb-3`}>
          {copied ? "✓ Prompt copiado" : "📋 Copiar prompt"}
        </button>
        <textarea
          className={`${inputClass} font-mono text-xs`}
          rows={5}
          placeholder="Pega aquí la respuesta de Claude (el bloque JSON)"
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
        />
        <button disabled={!pasted.trim()} onClick={importPasted} className={`${buttonClass} w-full py-3 mt-2 !bg-k-green`}>
          ⬇️ Importar lectura
        </button>
        <details className="mt-4 text-sm">
          <summary className="text-muted cursor-pointer">Crear automáticamente (requiere API key de Claude)</summary>
          <button disabled={!newPhotoIds.length || busy} onClick={fromPhotosApi} className={`${buttonClass} w-full py-2 mt-2 !bg-k-blue`}>
            {busy ? "🤖 Leyendo el texto… (puede tardar 1 minuto)" : newPhotoIds.length ? `✨ Crear con ${newPhotoIds.length} foto(s) nueva(s)` : "Sube fotos nuevas del texto"}
          </button>
        </details>
      </Card>

      {message && <p className="mb-6 font-semibold">{message}</p>}

      {passages.length > 0 && (
        <>
          <h2 className="font-black text-lg mb-3">Tus lecturas</h2>
          <div className="space-y-3">
            {passages.map((p) => (
              <Card key={p.id}>
                <p className="font-extrabold">{p.title}</p>
                <p className="text-sm text-muted mb-3">
                  {p.questions[0]?.count ?? 0} preguntas · ~{p.body.split(/\s+/).length} palabras
                  {p.level > 0 && ` · nivel ${p.level + 1} de ${READING_LEVEL_WORDS.length}`}
                </p>
                <div className="flex items-center gap-4">
                  <Link href={`/jugar?lectura=${p.id}`} className={`${buttonClass} !bg-k-blue`}>▶ Leer y jugar</Link>
                  <button onClick={() => remove(p)} className="text-sm text-k-red font-bold">Borrar</button>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
    </>
  );
}
