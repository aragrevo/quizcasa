-- QuizCasa: simulacros de examen con respuestas escritas. Pegar en Supabase > SQL Editor y ejecutar.

-- Un simulacro lo crea y lo corrige Gemini en /api/exam. "questions" guarda también
-- las respuestas modelo; el alumno solo las recibe al entregar.
create table exams (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  topic_id uuid not null references topics on delete cascade,
  questions jsonb not null,
  answers jsonb,
  -- Corrección completa (nota por pregunta, puntos fuertes, qué reforzar, resumen para el padre).
  results jsonb,
  -- Nota de 0 a 10; null mientras no se entrega.
  score numeric,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create index on exams (topic_id, created_at);

alter table exams enable row level security;
create policy "own rows" on exams for all using (user_id = auth.uid()) with check (user_id = auth.uid());
