-- QuizCasa: comprensión lectora. Pegar en Supabase > SQL Editor y ejecutar.

-- Un tema de "lectura" tiene varios textos (passages); sus preguntas dependen del
-- texto y no se pueden responder sin él.
alter table topics add column kind text not null default 'apuntes' check (kind in ('apuntes', 'lectura'));

create table passages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  topic_id uuid not null references topics on delete cascade,
  title text not null,
  body text not null,
  -- Pregunta final de "explícalo con tus palabras": { prompt, model_answer, key_points }.
  summary jsonb,
  -- Nivel de longitud del texto (0 = el más corto); sube o baja según cómo le fue en el anterior.
  level int not null default 0,
  created_at timestamptz not null default now()
);

create index on passages (topic_id);

alter table passages enable row level security;
create policy "own rows" on passages for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- skill: qué habilidad lectora mide la pregunta (idea principal, inferencia…), para el panel.
alter table questions
  add column passage_id uuid references passages on delete cascade,
  add column skill text;

create index on questions (passage_id);
