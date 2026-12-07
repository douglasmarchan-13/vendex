-- =============================================================================
-- 010 · Calificación del prospecto: nuevo estado "preliminar"
--  · preliminar = identidad y negocio en regla, pero faltan las verificaciones clave de deudas
--    (deuda coactiva SUNAT, REDAM). "viable" ahora exige haberlas revisado.
--  · Los análisis guardados como "viable" se recalculan solos al abrir la ficha del cliente.
-- Re-ejecutable.
-- =============================================================================

alter table public.prospect_checks drop constraint if exists prospect_checks_verdict_check;
alter table public.prospect_checks
  add constraint prospect_checks_verdict_check
  check (verdict in ('viable', 'preliminar', 'revisar', 'descartar', 'pendiente'));
