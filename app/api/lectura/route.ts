import { ThinkingLevel } from "@google/genai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { generateWithFallback, geminiClient, geminiErrorResponse } from "@/lib/gemini";
import {
  buildGradePrompt,
  buildReadingRequest,
  buildReadingSystemPrompt,
  GradeSchema,
  READING_LEVEL_WORDS,
  READING_TYPES,
  ReadingSchema,
  type Reading,
} from "@/lib/prompts";
import { saveReading } from "@/lib/reading";

export const maxDuration = 120;

const SUMMARY_POINTS = 10;

const InventSchema = z.object({
  topicId: z.string().uuid(),
  type: z.enum(READING_TYPES),
  theme: z.string().max(200),
});
const SummarySchema = z.object({
  passageId: z.string().uuid(),
  answer: z.string().max(2000),
});

type Gemini = Exclude<ReturnType<typeof geminiClient>, NextResponse>;

async function generateJson<T extends z.ZodType>(ai: Gemini, prompt: string, schema: T) {
  const response = await generateWithFallback(ai, {
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: z.toJSONSchema(schema),
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });
  let data: unknown = null;
  try {
    data = JSON.parse(response.text ?? "");
  } catch {
    // Se trata como respuesta inválida.
  }
  const parsed = schema.safeParse(data);
  return parsed.success ? (parsed.data as z.infer<T>) : null;
}

// Nivel del texto nuevo: sube si acertó ≥80% del anterior, baja si <50%.
function nextLevel(last: { level: number; questions: { attempts: { correct: boolean }[] }[] } | null) {
  if (!last) return 0;
  const attempts = last.questions.flatMap((q) => q.attempts);
  if (!attempts.length) return last.level;
  const rate = attempts.filter((a) => a.correct).length / attempts.length;
  const delta = rate >= 0.8 ? 1 : rate < 0.5 ? -1 : 0;
  return Math.min(Math.max(last.level + delta, 0), READING_LEVEL_WORDS.length - 1);
}

async function auth() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user ? supabase : null;
}

// Crea una lectura con un texto inventado, de la longitud que toca según su nivel.
export async function POST(request: Request) {
  const ai = geminiClient();
  if (ai instanceof NextResponse) return ai;
  const parsed = InventSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Petición inválida" }, { status: 400 });
  const { topicId, type, theme } = parsed.data;

  const supabase = await auth();
  if (!supabase) return NextResponse.json({ error: "No autenticado" }, { status: 401 });

  // RLS: solo el tema y las lecturas del usuario.
  const [{ data: topic }, { data: last }] = await Promise.all([
    supabase.from("topics").select("title, subjects(name)").eq("id", topicId).single(),
    supabase
      .from("passages")
      .select("level, questions(attempts(correct))")
      .eq("topic_id", topicId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (!topic) return NextResponse.json({ error: "Tema no encontrado" }, { status: 404 });
  const level = nextLevel(last);
  const subject = (topic.subjects as unknown as { name: string } | null)?.name ?? "";

  let reading: Reading | null;
  try {
    reading = await generateJson(
      ai,
      `${buildReadingSystemPrompt()}\n\n${buildReadingRequest(subject, topic.title, { type, theme, words: READING_LEVEL_WORDS[level] })}`,
      ReadingSchema,
    );
  } catch (error) {
    return geminiErrorResponse(error);
  }
  if (!reading) return NextResponse.json({ error: "Gemini devolvió una lectura incompleta, inténtalo de nuevo" }, { status: 502 });

  try {
    const created = await saveReading(supabase, topicId, reading, { level });
    return NextResponse.json({ created, level });
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
}

// Corrige la respuesta escrita del final de la lectura ("explícalo con tus palabras").
export async function PATCH(request: Request) {
  const ai = geminiClient();
  if (ai instanceof NextResponse) return ai;
  const parsed = SummarySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Petición inválida" }, { status: 400 });
  const { passageId, answer } = parsed.data;

  const supabase = await auth();
  if (!supabase) return NextResponse.json({ error: "No autenticado" }, { status: 401 });

  const { data: passage } = await supabase
    .from("passages")
    .select("title, summary, topics(title, subjects(name))")
    .eq("id", passageId)
    .single();
  const summary = passage?.summary as Reading["summary"] | null;
  if (!passage || !summary) return NextResponse.json({ error: "Lectura no encontrada" }, { status: 404 });
  const topic = passage.topics as unknown as { title: string; subjects: { name: string } | null } | null;

  let grade;
  try {
    grade = await generateJson(
      ai,
      buildGradePrompt({
        subject: topic?.subjects?.name ?? "",
        topic: `${topic?.title ?? ""} · ${passage.title}`,
        questions: [{ kind: "abierta", options: [], correct_index: -1, points: SUMMARY_POINTS, ...summary }],
        answers: [answer],
      }),
      GradeSchema,
    );
  } catch (error) {
    return geminiErrorResponse(error);
  }
  const result = grade?.results[0];
  if (!result) return NextResponse.json({ error: "Gemini no pudo corregir la respuesta, inténtalo de nuevo" }, { status: 502 });

  return NextResponse.json({
    score: Math.min(Math.max(Math.round(result.score * 4) / 4, 0), SUMMARY_POINTS),
    points: SUMMARY_POINTS,
    feedback: result.feedback,
    missing: result.missing,
    model_answer: summary.model_answer,
  });
}
