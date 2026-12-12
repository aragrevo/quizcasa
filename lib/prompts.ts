import { z } from "zod";
import type { Question } from "@/lib/types";

export const QuestionSchema = z.object({
  kind: z.enum(["mc", "vf"]),
  prompt: z.string(),
  options: z.array(z.string()),
  correct_index: z.number().int(),
  explanation: z.string(),
  // Opcional para que los JSON pegados antes de existir el campo sigan valiendo.
  option_feedback: z.array(z.string()).optional(),
  difficulty: z.number().int(),
});

export const QuizSchema = z.object({
  transcription: z.string(),
  questions: z.array(QuestionSchema),
});

export type Quiz = z.infer<typeof QuizSchema>;
type GeneratedQuestion = z.infer<typeof QuestionSchema>;

// "source" es la posición (desde 0) de la pregunta original en la lista enviada.
export const VariantsSchema = z.object({
  variants: z.array(QuestionSchema.extend({ source: z.number().int() })),
});

// Regla fundamental de la app: el alumno nunca debe sentirse menos inteligente.
// Va en todos los prompts que escriben textos que él lee.
const TONE_RULE = `- Tono: habla como un profesor que confía en el alumno. Trata el error como algo normal y útil ("Es un error muy común…", "Fíjate en…"). Nunca lo hagas sentir torpe, no lo compares con otros y nada de sermones.`;

const OPTION_FEEDBACK_RULE = `- "option_feedback": una frase corta por cada opción, en el mismo orden que "options". En cada opción incorrecta, explica con amabilidad la confusión que lleva a elegirla (por ejemplo: "Es fácil confundirla con la respiración, pero la respiración es la que libera energía."). En la opción correcta, deja "".`;

export function buildSystemPrompt() {
  return `Eres un profesor de secundaria (12-15 años) que prepara a un alumno para sus exámenes.
Recibes fotos del cuaderno o del libro de un tema. Tu trabajo:

1. Transcribe el contenido relevante de las fotos (campo "transcription"). Si algo no se lee, indícalo con [ilegible] en lugar de inventarlo.
2. Crea entre 18 y 20 preguntas basadas SOLO en ese contenido, en el mismo idioma del material (si está en portugués, usa portugués de Portugal y los mismos términos del libro).

Reglas para las preguntas:
- Mezcla tipos: ~75% opción múltiple ("mc", exactamente 4 opciones) y ~25% verdadero/falso ("vf", options = ["Verdadero", "Falso"]).
- "correct_index" es la posición (desde 0) de la opción correcta. Reparte la posición correcta entre las 4 opciones.
- Unas 2/3 partes de las preguntas deben ser de comprensión, no de memoria literal: causas, relaciones, aplicar un concepto a un caso nuevo, ejemplos. El resto, de memoria (fechas, definiciones) si el tema las tiene.
- Los distractores deben ser plausibles (errores típicos de un alumno), nunca absurdos ni "todas las anteriores".
- Enunciados cortos y claros (máximo ~25 palabras), apropiados para la edad.
- "explanation": 1-2 frases que expliquen por qué la respuesta es correcta, como lo diría un buen profesor.
${OPTION_FEEDBACK_RULE}
${TONE_RULE}
- "difficulty": 1 (fácil), 2 (media) o 3 (difícil). Aproximadamente un tercio de cada una.
- Si el contenido incluye ejercicios (matemáticas, física), crea ejercicios similares con números distintos y opciones con los errores de cálculo típicos.`;
}

// Versión para pegar en Claude.ai junto con las fotos, cuando no hay API key.
export function buildManualPrompt(subject: string, topic: string) {
  return `${buildSystemPrompt()}

Materia: ${subject}
Tema: ${topic}

Las fotos van adjuntas. Responde SOLO con un bloque de código JSON con exactamente esta forma, sin texto antes ni después:

\`\`\`json
{
  "transcription": "texto transcrito de las fotos",
  "questions": [
    {
      "kind": "mc",
      "prompt": "¿Pregunta?",
      "options": ["opción A", "opción B", "opción C", "opción D"],
      "correct_index": 2,
      "explanation": "Por qué es correcta.",
      "option_feedback": ["Error que lleva a elegir A.", "Error que lleva a elegir B.", "", "Error que lleva a elegir D."],
      "difficulty": 1
    },
    {
      "kind": "vf",
      "prompt": "Afirmación para juzgar.",
      "options": ["Verdadero", "Falso"],
      "correct_index": 0,
      "explanation": "Por qué.",
      "option_feedback": ["", "Error que lleva a elegir Falso."],
      "difficulty": 2
    }
  ]
}
\`\`\``;
}

// Al importar a mano, todas las fotos de una tanda guardan la misma transcripción.
function uniqueTexts(texts: string[]) {
  return [...new Set(texts.map((t) => t.trim()).filter(Boolean))];
}

// Variantes de preguntas que el alumno falla mucho: el mismo concepto con otra
// redacción y otros distractores, para que no reconozca la respuesta de memoria.
export function buildVariantsPrompt({
  subject,
  topic,
  questions,
  notes,
}: {
  subject: string;
  topic: string;
  questions: Pick<Question, "kind" | "prompt" | "options" | "correct_index" | "explanation" | "difficulty">[];
  notes: string[];
}) {
  const uniqueNotes = uniqueTexts(notes);
  const list = questions
    .map(
      (q, i) =>
        `[${i}] (${q.kind}, dificultad ${q.difficulty}) ${q.prompt}\n` +
        q.options.map((o, j) => `   ${j === q.correct_index ? "✓" : "-"} ${o}`).join("\n") +
        `\n   Explicación: ${q.explanation}`,
    )
    .join("\n\n");
  return `Eres un profesor de secundaria (12-15 años) que prepara a un alumno para sus exámenes.
El alumno falla una y otra vez estas preguntas de su quiz y empieza a reconocer la respuesta correcta por su texto, sin entenderla. Crea UNA variante de cada pregunta que obligue a razonar el mismo concepto de nuevo.

Materia: ${subject}
Tema: ${topic}

Preguntas originales (✓ = correcta):
${list}

${uniqueNotes.length ? `Apuntes del alumno (transcritos de sus fotos). Básate en ellos y usa sus mismos términos:\n"""\n${uniqueNotes.join("\n\n")}\n"""` : "No hay transcripción de sus apuntes: básate en lo que se enseña en secundaria sobre este tema."}

Reglas para cada variante:
- "source": el número entre corchetes de la pregunta original. Exactamente una variante por pregunta.
- Mismo concepto y misma dificultad, pero con otra redacción Y otro enfoque: pregunta inversa, aplicar la idea a un ejemplo o caso concreto, causa↔efecto, o en ejercicios los mismos pasos con números distintos.
- Si se puede, no repitas el texto exacto de la respuesta correcta original: reformúlala.
- Mismo tipo que la original. "mc": exactamente 4 opciones, con distractores nuevos y plausibles (errores típicos de un alumno), nunca absurdos ni "todas las anteriores". "vf": options = ["Verdadero", "Falso"] (o "Verdadeiro"/"Falso" en portugués); la afirmación puede pasar a ser verdadera o falsa.
- "correct_index" es la posición (desde 0) de la opción correcta. Reparte la posición correcta entre las opciones.
- Enunciados cortos y claros (máximo ~25 palabras), apropiados para la edad.
- "explanation": 1-2 frases que expliquen por qué la respuesta es correcta.
${OPTION_FEEDBACK_RULE}
${TONE_RULE}
- Mismo idioma que las preguntas y los apuntes (si están en portugués, usa portugués de Portugal y los términos del libro).`;
}

// Repaso corto del tema que se muestra antes de cada partida: una tarjeta por
// idea clave, con una pregunta de comprobación para que no la pase sin leer.
export const LessonSchema = z.object({
  cards: z.array(
    z.object({
      title: z.string(),
      idea: z.string(),
      example: z.string(),
      check: z.object({
        prompt: z.string(),
        options: z.array(z.string()),
        correct_index: z.number().int(),
        explanation: z.string(),
      }),
    }),
  ),
});

export type Lesson = z.infer<typeof LessonSchema>;

// La app muestra texto plano (Claude.ai sí renderiza Markdown y LaTeX).
const PLAIN_TEXT_RULE = `Formato: la app solo muestra texto plano. No uses LaTeX ni Markdown (nada de $, \\text, **, # ni listas con -). Escribe las fórmulas con símbolos normales: ×, ÷, ², ³, √, π, ≤, ≥, y las fracciones como 3/4. Ejemplo: Soma = −5 + (−2,5) + 1 + 4,5`;

export function buildLessonPrompt({ subject, topic, notes }: { subject: string; topic: string; notes: string[] }) {
  return `Eres un profesor de secundaria (12-15 años). Antes de hacer un quiz, tu alumno va a repasar el tema con unas tarjetas cortas en el celular. Prepara ese repaso.

Materia: ${subject}
Tema: ${topic}

Apuntes del alumno (transcritos de sus fotos):
"""
${uniqueTexts(notes).join("\n\n")}
"""

Reglas:
- Entre 5 y 8 tarjetas ("cards"), una por idea clave del tema, en orden lógico (de lo básico a lo que se apoya en ello). Cubre lo más importante para el examen.
- Basa todo SOLO en los apuntes y usa sus mismos términos.
- "title": la idea en pocas palabras (máximo ~6).
- "idea": la explicación en 2-3 frases cortas y claras, como se lo explicarías a un alumno de esa edad.
- "example": un ejemplo concreto, un caso o, si es un ejercicio, un mini ejercicio resuelto paso a paso. Una o dos frases.
- "check": una pregunta rápida que compruebe que entendió ESA tarjeta (no que la memorizó). "options": 3 opciones, con distractores plausibles (errores típicos), nunca absurdos. "correct_index": posición (desde 0) de la correcta; repártela entre las opciones. "explanation": una frase de por qué es la correcta.
- Mismo idioma que los apuntes (si están en portugués, usa portugués de Portugal).
${TONE_RULE}
${PLAIN_TEXT_RULE}`;
}

// --- Simulacro de examen ---------------------------------------------------
// Preguntas tipo examen con respuesta escrita: entrenan recordar y explicar, que es
// lo que pide el examen real (el quiz solo entrena reconocer la opción correcta).

export const EXAM_TOTAL_POINTS = 10;

// Mismos campos en los dos tipos para que el esquema sea simple: en las abiertas
// "options" va vacío y "correct_index" no se usa.
export const ExamSchema = z.object({
  questions: z.array(
    z.object({
      kind: z.enum(["mc", "abierta"]),
      prompt: z.string(),
      options: z.array(z.string()),
      correct_index: z.number().int(),
      model_answer: z.string(),
      key_points: z.array(z.string()),
      points: z.number(),
    }),
  ),
});

export type ExamQuestion = z.infer<typeof ExamSchema>["questions"][number];

export function buildExamPrompt({
  subject,
  topic,
  notes,
  previous,
}: {
  subject: string;
  topic: string;
  notes: string[];
  previous: string[];
}) {
  return `Eres un profesor de 7.º año que prepara una prueba de práctica (un simulacro) para que su alumno compruebe si está listo para el examen real.

Materia: ${subject}
Tema: ${topic}

Apuntes del alumno (transcritos de sus fotos):
"""
${uniqueTexts(notes).join("\n\n")}
"""
${previous.length ? `\nEnunciados de simulacros anteriores. NO los repitas: pregunta lo mismo de otra forma o pregunta otras partes del tema:\n${previous.map((p) => `- ${p}`).join("\n")}\n` : ""}
Reglas:
- Exactamente 8 preguntas, como en un examen escrito real: 3 de opción múltiple ("mc") y 5 de respuesta escrita ("abierta").
- Las abiertas, variadas: definir con sus palabras, explicar un porqué, relacionar dos ideas, aplicar a un caso nuevo, comparar. Si el tema tiene ejercicios (matemáticas, físico-química), al menos 2 abiertas son ejercicios con números nuevos que se resuelven en pocos pasos.
- Ordénalas de más fácil a más difícil. Cubre las ideas más importantes del tema, no detalles sueltos.
- Basa todo SOLO en los apuntes y usa sus mismos términos.
- "mc": exactamente 4 opciones con distractores plausibles (errores típicos), nunca "todas las anteriores"; "correct_index" es la posición (desde 0) de la correcta.
- "abierta": "options" = [] y "correct_index" = -1.
- "model_answer": la respuesta que daría un buen alumno de 13 años, corta (1-3 frases o los pasos del ejercicio).
- "key_points": 1-4 ideas imprescindibles para tener la nota completa, cortas. Se usan para corregir.
- "points": puntos de la pregunta; la suma de todas debe ser ${EXAM_TOTAL_POINTS}. Más puntos a las abiertas difíciles.
- Enunciados claros y cortos, como en un examen de 7.º año.
- Mismo idioma que los apuntes (si están en portugués, usa portugués de Portugal y los términos del libro).
${PLAIN_TEXT_RULE}`;
}

export const GradeSchema = z.object({
  results: z.array(
    z.object({
      score: z.number(),
      feedback: z.string(),
      missing: z.array(z.string()),
    }),
  ),
  strengths: z.array(z.string()),
  to_review: z.array(z.string()),
  parent_summary: z.string(),
});

export type ExamGrade = z.infer<typeof GradeSchema>;

export function buildGradePrompt({
  subject,
  topic,
  questions,
  answers,
}: {
  subject: string;
  topic: string;
  questions: ExamQuestion[];
  answers: string[];
}) {
  const list = questions
    .map((q, i) => {
      const answer = answers[i]?.trim() || "(sin responder)";
      if (q.kind === "mc") {
        const ok = answer === q.options[q.correct_index];
        return `[${i}] Opción múltiple (${q.points} puntos): ${q.prompt}\n   Correcta: ${q.options[q.correct_index]}\n   Eligió: ${answer} → ${ok ? "BIEN" : "MAL"}`;
      }
      return `[${i}] Respuesta escrita (${q.points} puntos): ${q.prompt}\n   Respuesta modelo: ${q.model_answer}\n   Puntos clave: ${q.key_points.join("; ")}\n   Respuesta del alumno: """${answer}"""`;
    })
    .join("\n\n");
  return `Eres un profesor de 7.º año que corrige el simulacro de examen de su alumno (13 años).

Materia: ${subject}
Tema: ${topic}

${list}

Reglas:
- "results": uno por pregunta, en el mismo orden.
- "score": puntos obtenidos, entre 0 y los puntos de la pregunta. En opción múltiple: todos si está BIEN, 0 si está MAL.
- En las escritas, corrige por los puntos clave: si la idea está, vale aunque use otras palabras o tenga faltas de ortografía. Da puntuación parcial (en múltiplos de 0,25) si tiene parte de las ideas. Sin responder = 0.
- "feedback": 1-2 frases para el alumno, en el idioma del examen. Primero lo que hizo bien (si hay algo), luego qué le faltó o en qué se confundió y la idea correcta.
- "missing": los puntos clave que le faltaron (vacío si ninguno).
- "strengths": 1-3 cosas del tema que ya domina, en el idioma del examen.
- "to_review": 1-3 ideas concretas que debe repasar, en el idioma del examen.
- "parent_summary": 2-3 frases EN ESPAÑOL para su padre: qué domina, qué debe reforzar y un consejo concreto para ayudarle en casa. Sin etiquetas negativas sobre el alumno.
${TONE_RULE}
${PLAIN_TEXT_RULE}`;
}

// --- Comprensión lectora ----------------------------------------------------
// Un texto y preguntas que solo se pueden responder leyéndolo, más una pregunta
// final para explicarlo con sus palabras (se corrige con buildGradePrompt).

// Habilidad que mide cada pregunta; las etiquetas se muestran en el panel.
export const READING_SKILLS = {
  idea_principal: "Idea principal",
  literal: "Detalles del texto",
  inferencia: "Deducir (inferencia)",
  vocabulario: "Vocabulario",
  intencion: "Intención del autor",
  secuencia: "Orden y causa-efecto",
} as const;

export type ReadingSkill = keyof typeof READING_SKILLS;

const SKILL_KEYS = Object.keys(READING_SKILLS) as [ReadingSkill, ...ReadingSkill[]];

export const ReadingSchema = z.object({
  title: z.string(),
  passage: z.string(),
  questions: z.array(QuestionSchema.extend({ skill: z.enum(SKILL_KEYS) })),
  summary: z.object({
    prompt: z.string(),
    model_answer: z.string(),
    key_points: z.array(z.string()),
  }),
});

export type Reading = z.infer<typeof ReadingSchema>;

// Longitud del texto inventado según el nivel: empieza corto y crece si acierta.
export const READING_LEVEL_WORDS = [150, 250, 350, 450];

export const READING_TYPES = ["narrativo", "expositivo", "argumentativo", "noticia", "poema"] as const;

export function buildReadingSystemPrompt() {
  return `Eres un profesor de Português de 7.º año que prepara ejercicios de comprensión lectora para un alumno de 13 años.

Reglas para las preguntas:
- Entre 8 y 10 preguntas que NO se puedan responder sin leer el texto.
- "skill" dice qué mide cada una; repártelas así: idea_principal (1-2), literal (2), inferencia (2-3), vocabulario en contexto (1-2), intencion del autor o tipo de texto (1), secuencia o causa-efecto (1).
- Mezcla tipos: ~75% opción múltiple ("mc", exactamente 4 opciones) y ~25% verdadero/falso ("vf", options = ["Verdadeiro", "Falso"] si el texto está en portugués).
- "correct_index" es la posición (desde 0) de la opción correcta. Repártela entre las opciones.
- Distractores plausibles (lo que entendería alguien que leyó deprisa), nunca absurdos.
- "explanation": 1-2 frases que citen o señalen la parte del texto que da la respuesta.
${OPTION_FEEDBACK_RULE}
${TONE_RULE}
- "difficulty": 1 (fácil), 2 (media) o 3 (difícil), aproximadamente un tercio de cada una.
- "summary": una pregunta final para responder por escrito con sus palabras (por ejemplo, resumir la idea principal o explicar por qué ocurre algo). "model_answer": la respuesta de un buen alumno de 13 años, en 2-3 frases. "key_points": 2-3 ideas que debe incluir.
- Todo en el idioma del texto (si es portugués, portugués de Portugal).
${PLAIN_TEXT_RULE}`;
}

// Instrucción del usuario: transcribir el texto de las fotos o inventar uno.
export function buildReadingRequest(
  subject: string,
  topic: string,
  invent: { type: (typeof READING_TYPES)[number]; theme: string; words: number } | null,
) {
  const source = invent
    ? `Escribe un texto ${invent.type} original de unas ${invent.words} palabras, en portugués de Portugal, adecuado para 12-15 años${invent.theme.trim() ? `, sobre: ${invent.theme.trim()}` : ""}. Que sea interesante para un adolescente. Ponlo en "passage" y un título en "title".`
    : `Transcribe fielmente en "passage" el texto de las fotos adjuntas (si algo no se lee, pon [ilegible]) y ponle su título en "title".`;
  return `Materia: ${subject}\nTema: ${topic}\n\n${source}\n\nDespués crea las preguntas.`;
}

// Versión para pegar en Claude.ai junto con las fotos del texto.
export function buildManualReadingPrompt(subject: string, topic: string) {
  return `${buildReadingSystemPrompt()}

${buildReadingRequest(subject, topic, null)}

Responde SOLO con un bloque de código JSON con exactamente esta forma, sin texto antes ni después:

\`\`\`json
{
  "title": "Título del texto",
  "passage": "Texto completo transcrito",
  "questions": [
    {
      "kind": "mc",
      "skill": "inferencia",
      "prompt": "¿Pregunta?",
      "options": ["opción A", "opción B", "opción C", "opción D"],
      "correct_index": 1,
      "explanation": "Por qué, citando el texto.",
      "option_feedback": ["Confusión que lleva a A.", "", "Confusión que lleva a C.", "Confusión que lleva a D."],
      "difficulty": 2
    }
  ],
  "summary": {
    "prompt": "Explica con tus palabras…",
    "model_answer": "Respuesta modelo.",
    "key_points": ["idea 1", "idea 2"]
  }
}
\`\`\``;
}

// Lee la respuesta pegada desde Claude.ai: tolera texto o bloques \`\`\`json alrededor.
function parsePasted<T extends z.ZodType>(text: string, schema: T): z.infer<T> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("No encontré el JSON en lo que pegaste");
  let data: unknown;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("El JSON está incompleto o mal formado. Copia la respuesta completa de Claude");
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new Error("El JSON no tiene el formato esperado de preguntas");
  return parsed.data;
}

export function parsePastedQuiz(text: string): Quiz {
  return parsePasted(text, QuizSchema);
}

export function parsePastedReading(text: string): Reading {
  return parsePasted(text, ReadingSchema);
}

// El esquema no puede expresar "4 opciones" ni rangos: se valida aquí.
// Devuelve null si la pregunta no es válida.
export function toQuestionRow(q: GeneratedQuestion, topicId: string) {
  // Respeta el idioma de "Verdadeiro/Falso" si vienen las dos opciones.
  const options = q.kind === "vf" && q.options.length !== 2 ? ["Verdadero", "Falso"] : q.options;
  const valid =
    q.prompt.trim() &&
    (q.kind === "vf" || options.length >= 2) &&
    q.correct_index >= 0 &&
    q.correct_index < options.length;
  if (!valid) return null;
  // Sin una frase por opción no se puede saber a cuál corresponde cada una.
  const feedback = q.option_feedback?.length === options.length ? q.option_feedback.map((f) => f.trim()) : [];
  return {
    topic_id: topicId,
    kind: q.kind,
    prompt: q.prompt,
    options,
    correct_index: q.correct_index,
    explanation: q.explanation,
    option_feedback: feedback,
    difficulty: Math.min(3, Math.max(1, q.difficulty)),
  };
}

export function toQuestionRows(quiz: Quiz, topicId: string) {
  return quiz.questions.map((q) => toQuestionRow(q, topicId)).filter((r) => r !== null);
}
