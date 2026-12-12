// Reto de hoy: una sesión corta (unos 10–15 min) con las preguntas que tocan por
// Leitner. Si son pocas, se completa con preguntas de temas con examen cercano.
export const CHALLENGE_SIZE = 10;
const EXAM_WINDOW_DAYS = 14;

// Fechas "YYYY-MM-DD" (como `topics.exam_date`) de hoy y del final de la ventana.
export function examWindow(now = new Date()) {
  const end = new Date(now);
  end.setDate(end.getDate() + EXAM_WINDOW_DAYS);
  return { from: now.toLocaleDateString("en-CA"), to: end.toLocaleDateString("en-CA") };
}
