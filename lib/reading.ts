import type { SupabaseClient } from "@supabase/supabase-js";
import { toQuestionRow, type Reading } from "@/lib/prompts";

// Guarda una lectura con sus preguntas. Lo usan los tres caminos: fotos por API,
// fotos pegadas desde Claude.ai (en el navegador) y texto inventado.
// Devuelve el número de preguntas creadas.
export async function saveReading(
  supabase: SupabaseClient,
  topicId: string,
  reading: Reading,
  { level = 0, photoIds = [] }: { level?: number; photoIds?: string[] } = {},
) {
  const { data: passage, error } = await supabase
    .from("passages")
    .insert({ topic_id: topicId, title: reading.title, body: reading.passage, summary: reading.summary, level })
    .select("id")
    .single();
  if (error) throw new Error(error.message);

  const rows = reading.questions.flatMap((q) => {
    const row = toQuestionRow(q, topicId);
    return row ? [{ ...row, passage_id: passage.id, skill: q.skill }] : [];
  });
  if (!rows.length) {
    await supabase.from("passages").delete().eq("id", passage.id);
    throw new Error("No había preguntas válidas en la respuesta");
  }
  const { error: insertError } = await supabase.from("questions").insert(rows);
  if (insertError) {
    await supabase.from("passages").delete().eq("id", passage.id);
    throw new Error(insertError.message);
  }

  // Marca las fotos como usadas, igual que en los temas de apuntes.
  if (photoIds.length) await supabase.from("photos").update({ extracted_text: reading.passage }).in("id", photoIds);
  return rows.length;
}
