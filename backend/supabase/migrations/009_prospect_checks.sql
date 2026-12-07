-- =============================================================================
-- 009 · Calificación del prospecto (solo Perú por ahora)
--  · Una fila por contacto: el último análisis de su DNI / RUC.
--  · auto:   lo que se consultó solo (RENIEC y SUNAT vía Decolecta): [{ key, label, status, summary, detail? }]
--  · manual: lo que el vendedor revisó en las páginas oficiales (REDAM, CEJ, OSCE, SUNARP…):
--            { "<fuente>": { status: 'ok' | 'alerta', note, by, at } }
--  · verdict: semáforo calculado por el backend (viable · revisar · descartar · pendiente).
--  · consent_*: quién marcó que el prospecto autorizó la consulta y cuándo (Ley 29733).
--  · Al borrar el contacto se borra su análisis (cascade).
-- Re-ejecutable.
-- =============================================================================

create table if not exists public.prospect_checks (
  contact_id   text primary key references public.contacts(id) on delete cascade,
  company_id   uuid not null references public.companies(id) on delete cascade,
  doc          text not null,
  doc_type     text not null check (doc_type in ('dni', 'ruc')),
  ruc          text,
  verdict      text not null default 'pendiente' check (verdict in ('viable', 'revisar', 'descartar', 'pendiente')),
  auto         jsonb not null default '[]'::jsonb,
  manual       jsonb not null default '{}'::jsonb,
  consent_by   text references public.sellers(id) on delete set null,
  consent_at   timestamptz not null default now(),
  checked_at   timestamptz,
  checked_by   text references public.sellers(id) on delete set null,
  updated_at   timestamptz not null default now()
);
create index if not exists prospect_checks_company_idx on public.prospect_checks (company_id);

alter table public.prospect_checks enable row level security;  -- sin políticas: solo el backend (service_role)

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.prospect_checks to service_role;
  end if;
end $$;
