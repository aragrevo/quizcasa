import { ThinkingLevel } from "@google/genai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { generateWithFallback, geminiClient, geminiErrorResponse } from "@/lib/gemini";
import {
  buildExamPrompt,
  buildGradePrompt,
  EXAM_TOTAL_POINTS,
  ExamSchema,
  GradeSchema,
  type ExamQuestion,
} from "@/lib/prompts";

export const maxDuration = 120;

const MAX_QUESTIONS = 8;
const MAX_ANSWER_CHARS = 2000;
// Enunciados de simulacros anteriores que se pasan para no repetirlos.
const PREVIOUS_EXAMS = 3;

const CreateSchema = z.object({ topicId: z.string().uuid() });
const SubmitSchema = z.object({
  examId: z.string().uuid(),
  answers: z.array(z.string().max(MAX_ANSWER_CHARS)).max(MAX_QUESTIONS),
});

// Llama a Gemini con salida JSON según el esquema; null si la respuesta no lo cumple.
async function generateJson<T extends z.ZodType>(ai: Exclude<ReturnType<typeof geminiClient>, NextResponse>, prompt: string, schema: T) {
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

// Descarta las preguntas mal formadas y reparte los puntos para que sumen 10.
function normalize(questions: ExamQuestion[]): ExamQuestion[] {
  const valid = questions
    .filter((q) => q.prompt.trim() && q.model_answer.trim())
    .filter((q) => q.kind === "abierta" || (q.options.length === 4 && q.correct_index >= 0 && q.correct_index < 4))
    .map((q) => (q.kind === "abierta" ? { ...q, options: [], correct_index: -1 } : q))
    .slice(0, MAX_QUESTIONS);
  const total = valid.reduce((s, q) => s + Math.max(q.points, 0.5), 0);
  // Múltiplos de 0,25 para que la nota se lea bien.
  return valid.map((q) => ({ ...q, points: Math.round((Math.max(q.points, 0.5) / total) * EXAM_TOTAL_POINTS * 4) / 4 }));
}

// Lo que ve el alumno mientras responde: sin respuesta modelo ni correcta.
function forStudent(questions: ExamQuestion[]) {
  return questions.map(({ kind, prompt, options, points }) => ({ kind, prompt, options, points }));
}

async function topicInfo(supabase: Awaited<ReturnType<typeof createClient>>, topicId: string) {
  const { data } = await supabase.from("topics").select("title, subjects(name)").eq("id", topicId).single();
  if (!data) return null;
  return { topic: data.title as string, subject: (data.subjects as unknown as { name: string } | null)?.name ?? "" };
}

// Crea un simulacro nuevo del tema a partir de sus apuntes transcritos.
export async function POST(request: Request) {
  const ai = geminiClient();
  if (ai instanceof NextResponse) return ai;
  const parsed = CreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Petición inválida" }, { status: 400 });
  const { topicId } = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });

  // RLS: solo el tema, los apuntes y los simulacros del usuario.
  const [info, { data: photos }, { data: previous }] = await Promise.all([
    topicInfo(supabase, topicId),
    supabase.from("photos").select("extracted_text").eq("topic_id", topicId).not("extracted_text", "is", null),
    supabase.from("exams").select("questions").eq("topic_id", topicId).order("created_at", { ascending: false }).limit(PREVIOUS_EXAMS),
  ]);
  if (!info) return NextResponse.json({ error: "Tema no encontrado" }, { status: 404 });
  const notes = (photos ?? []).map((p) => p.extracted_text as string);
  if (!notes.length) return NextResponse.json({ error: "Primero crea el quiz con fotos de los apuntes" }, { status: 400 });

  let exam;
  try {
    exam = await generateJson(
      ai,
      buildExamPrompt({
        ...info,
        notes,
        previous: (previous ?? []).flatMap((e) => (e.questions as ExamQuestion[]).map((q) => q.prompt)),
      }),
      ExamSchema,
    );
  } catch (error) {
    return geminiErrorResponse(error);
  }
  const questions = exam ? normalize(exam.questions) : [];
  if (questions.length < 4) {
    return NextResponse.json({ error: "Gemini devolvió un simulacro incompleto, inténtalo de nuevo" }, { status: 502 });
  }

  const { data: row, error } = await supabase.from("exams").insert({ topic_id: topicId, questions }).select("id").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ id: row.id, questions: forStudent(questions) });
}

// Entrega: corrige las respuestas, guarda la nota y devuelve la corrección completa.
export async function PATCH(request: Request) {
  const ai = geminiClient();
  if (ai instanceof NextResponse) return ai;
  const parsed = SubmitSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Petición inválida" }, { status: 400 });
  const { examId, answers } = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });

  const { data: exam } = await supabase.from("exams").select("topic_id, questions, finished_at").eq("id", examId).single();
  if (!exam) return NextResponse.json({ error: "Simulacro no encontrado" }, { status: 404 });
  if (exam.finished_at) return NextResponse.json({ error: "Este simulacro ya se entregó" }, { status: 409 });
  const questions = exam.questions as ExamQuestion[];
  const info = await topicInfo(supabase, exam.topic_id);
  if (!info) return NextResponse.json({ error: "Tema no encontrado" }, { status: 404 });

  let grade;
  try {
    grade = await generateJson(ai, buildGradePrompt({ ...info, questions, answers }), GradeSchema);
  } catch (error) {
    return geminiErrorResponse(error);
  }
  if (!grade || grade.results.length !== questions.length) {
    return NextResponse.json({ error: "Gemini no pudo corregir el simulacro, inténtalo de nuevo" }, { status: 502 });
  }

  // La opción múltiple se corrige aquí, sin depender de la IA; las escritas se
  // limitan a los puntos de cada pregunta.
  const results = grade.results.map((r, i) => {
    const q = questions[i];
    const score =
      q.kind === "mc"
        ? answers[i] === q.options[q.correct_index] ? q.points : 0
        : Math.min(Math.max(Math.round(r.score * 4) / 4, 0), q.points);
    return { ...r, score };
  });
  const score = Math.round(results.reduce((s, r) => s + r.score, 0) * 100) / 100;
  const full = { ...grade, results };

  const { error } = await supabase
    .from("exams")
    .update({ answers, results: full, score, finished_at: new Date().toISOString() })
    .eq("id", examId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ score, grade: full, questions });
}
