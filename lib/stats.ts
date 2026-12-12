// Estadísticas de los intentos, usadas por el inicio y el panel.
import type { createClient } from "@/lib/supabase/client";
import { READING_SKILLS, type ReadingSkill } from "@/lib/prompts";

export const ATTEMPT_FIELDS =
  "correct, time_ms, created_at, questions(id, prompt, options, correct_index, skill, topics(id, title, subjects(name, emoji, color)))";

export type AttemptRow = {
  correct: boolean;
  time_ms: number;
  created_at: string;
  questions: {
    id: string;
    prompt: string;
    options: string[];
    correct_index: number;
    skill: string | null;
    topics: { id: string; title: string; subjects: { name: string; emoji: string; color: string } };
  } | null;
};

export type Bucket = { label: string; color?: string; total: number; correct: number };

function dayKey(d: Date) {
  return d.toLocaleDateString("en-CA");
}

function computeStreak(days: Set<string>, now: number) {
  const d = new Date(now);
  // Si hoy aún no estudió, la racha sigue viva desde ayer.
  if (!days.has(dayKey(d))) d.setDate(d.getDate() - 1);
  let streak = 0;
  while (days.has(dayKey(d))) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}

function addTo(map: Map<string, Bucket>, key: string, label: string, correct: boolean, color?: string) {
  const b = map.get(key) ?? { label, color, total: 0, correct: 0 };
  b.total++;
  if (correct) b.correct++;
  map.set(key, b);
}

// `now` es el momento de la carga: "últimos 7 días" y la racha se calculan respecto a él.
export function summarize(rows: AttemptRow[], now: number) {
  const valid = rows.filter((r) => r.questions);
  const weekAgo = now - 7 * 86400000;
  const thisWeek = valid.filter((r) => new Date(r.created_at).getTime() >= weekAgo);
  const minutesWeek = Math.round(thisWeek.reduce((s, r) => s + r.time_ms, 0) / 60000);
  const streak = computeStreak(new Set(valid.map((r) => dayKey(new Date(r.created_at)))), now);
  const accuracy = valid.length ? Math.round((valid.filter((r) => r.correct).length / valid.length) * 100) : 0;

  const bySubject = new Map<string, Bucket>();
  const byTopic = new Map<string, Bucket>();
  const byQuestion = new Map<string, Bucket & { answer: string }>();
  // Comprensión lectora: aciertos por habilidad (idea principal, inferencia…).
  const bySkill = new Map<string, Bucket>();
  for (const r of valid) {
    const q = r.questions!;
    const s = q.topics.subjects;
    addTo(bySubject, s.name, `${s.emoji} ${s.name}`, r.correct, s.color);
    addTo(byTopic, q.topics.id, `${s.emoji} ${q.topics.title}`, r.correct, s.color);
    if (q.skill && q.skill in READING_SKILLS) addTo(bySkill, q.skill, READING_SKILLS[q.skill as ReadingSkill], r.correct);
    const b = byQuestion.get(q.id) ?? { label: q.prompt, answer: q.options[q.correct_index], total: 0, correct: 0 };
    b.total++;
    if (r.correct) b.correct++;
    byQuestion.set(q.id, b);
  }

  const weakTopics = [...byTopic.values()].sort((a, b) => a.correct / a.total - b.correct / b.total).slice(0, 6);
  const mostMissed = [...byQuestion.values()]
    .filter((b) => b.total - b.correct > 0)
    .sort((a, b) => b.total - b.correct - (a.total - a.correct))
    .slice(0, 10);

  return {
    valid,
    thisWeek,
    minutesWeek,
    streak,
    accuracy,
    subjects: [...bySubject.values()],
    weakTopics,
    mostMissed,
    readingSkills: [...bySkill.values()],
  };
}

// --- Motivación: experiencia, niveles e insignias ---------------------------
// Todo se calcula a partir de `attempts`: no hay tablas propias que mantener.

// Responder suma aunque se falle: se premia el esfuerzo, no solo acertar.
const XP_PER_ANSWER = 10;
const XP_PER_CORRECT = 5;
// Un simulacro entregado vale como una partida: escribir cuesta más que elegir.
const XP_PER_EXAM = 150;

export function xpFor(answers: number, correct: number, exams = 0) {
  return answers * XP_PER_ANSWER + correct * XP_PER_CORRECT + exams * XP_PER_EXAM;
}

const LEVEL_NAMES = ["Aprendiz", "Curioso", "Explorador", "Investigador", "Sabio", "Maestro", "Leyenda"];

// XP necesaria para llegar al nivel n+1 (n desde 0): 0, 150, 450, 900, 1500…
// Una partida de 15 preguntas da unos 200 XP, así que los primeros niveles llegan rápido.
function levelStart(n: number) {
  return 75 * n * (n + 1);
}

export function levelInfo(xp: number) {
  let n = 0;
  while (levelStart(n + 1) <= xp) n++;
  return {
    level: n + 1,
    name: LEVEL_NAMES[Math.min(n, LEVEL_NAMES.length - 1)],
    from: levelStart(n),
    to: levelStart(n + 1),
  };
}

export type BadgeAttempt = { correct: boolean; created_at: string; question_id: string };

// Todos los intentos, en páginas de 1000 (el máximo que devuelve Supabase por consulta).
export async function fetchAllAttempts(supabase: ReturnType<typeof createClient>) {
  const all: BadgeAttempt[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase
      .from("attempts")
      .select("correct, created_at, question_id")
      .order("created_at")
      .range(from, from + 999);
    all.push(...((data ?? []) as BadgeAttempt[]));
    if (!data || data.length < 1000) return all;
  }
}

function bestStreak(days: Set<string>) {
  let best = 0;
  for (const day of days) {
    const d = new Date(day + "T00:00");
    d.setDate(d.getDate() - 1);
    // Solo se cuenta desde el primer día de cada racha.
    if (days.has(dayKey(d))) continue;
    let len = 0;
    const cur = new Date(day + "T00:00");
    while (days.has(dayKey(cur))) {
      len++;
      cur.setDate(cur.getDate() + 1);
    }
    best = Math.max(best, len);
  }
  return best;
}

// Una pregunta fallada al menos 2 veces que después acertó.
function hasComeback(attempts: BadgeAttempt[]) {
  const misses = new Map<string, number>();
  for (const a of attempts) {
    const m = misses.get(a.question_id) ?? 0;
    if (a.correct && m >= 2) return true;
    if (!a.correct) misses.set(a.question_id, m + 1);
  }
  return false;
}

export type Badge = { emoji: string; name: string; goal: string; earned: boolean };

// `attempts` en orden cronológico, como los devuelve fetchAllAttempts; `exams`,
// las notas de los simulacros entregados, también en orden cronológico.
export function progressOf(attempts: BadgeAttempt[], exams: number[] = []) {
  const correct = attempts.filter((a) => a.correct).length;
  const xp = xpFor(attempts.length, correct, exams.length);
  const days = new Set(attempts.map((a) => dayKey(new Date(a.created_at))));
  const best = bestStreak(days);
  const badges: Badge[] = [
    { emoji: "🚀", name: "Primer paso", goal: "Responde tu primera pregunta", earned: attempts.length > 0 },
    { emoji: "🔥", name: "Racha de 3", goal: "Estudia 3 días seguidos", earned: best >= 3 },
    { emoji: "⚡", name: "Racha de 7", goal: "Estudia 7 días seguidos", earned: best >= 7 },
    { emoji: "🌟", name: "Racha de 14", goal: "Estudia 14 días seguidos", earned: best >= 14 },
    { emoji: "💯", name: "100 respuestas", goal: "Responde 100 preguntas", earned: attempts.length >= 100 },
    { emoji: "🏔️", name: "500 respuestas", goal: "Responde 500 preguntas", earned: attempts.length >= 500 },
    { emoji: "💪", name: "Remontada", goal: "Acierta una pregunta que habías fallado 2 veces", earned: hasComeback(attempts) },
    { emoji: "📅", name: "Constancia", goal: "Estudia 20 días distintos", earned: days.size >= 20 },
    { emoji: "📝", name: "Primer simulacro", goal: "Entrega un simulacro de examen", earned: exams.length > 0 },
    { emoji: "🎓", name: "Aprobado", goal: "Saca 5 o más en un simulacro", earned: exams.some((s) => s >= 5) },
    { emoji: "🏅", name: "Sobresaliente", goal: "Saca 9 o más en un simulacro", earned: exams.some((s) => s >= 9) },
  ];
  return { xp, level: levelInfo(xp), badges };
}
