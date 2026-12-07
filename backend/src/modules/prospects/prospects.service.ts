import { Injectable, Logger } from '@nestjs/common'
import type { Tenant } from '../../common/auth/tenant.js'
import { ApiError } from '../../common/errors/api-error.js'
import * as M from '../../common/utils/mappers.js'
import { AccessService } from '../../core/access.service.js'
import { AppConfig } from '../../core/app-config.js'
import { SupabaseService } from '../../core/supabase.service.js'
import type { Json, Tables } from '../../database/database.types.js'
import { decolecta, DecolectaError, type Fetcher } from './decolecta.js'
import {
  computeVerdict, type Finding, type ManualMark, manualSourcesFor, missingRequired, parseDoc, type ParsedDoc, reniecFinding,
  rucConfirmed, type SunatRuc, sunatFinding, type Verdict,
} from './peru.js'
import type { ManualBody, RunBody } from './prospects.schemas.js'

type CheckRow = Tables<'prospect_checks'>

/** Un análisis reciente se reutiliza: ahorra las consultas del plan gratuito */
const REUSE_DAYS = 30
/** "Actualizar" no vuelve a consultar antes de esto */
const MIN_REFRESH_MS = 10 * 60_000

export const VERDICT_LABEL: Record<Verdict, string> = {
  viable: 'Viable',
  preliminar: 'Preliminar',
  revisar: 'Revisar',
  descartar: 'Descartar',
  pendiente: 'Pendiente',
}

/**
 * Calificación del prospecto (solo Perú). Mismo acceso que el contacto: el vendedor, solo los suyos.
 * Solo usa fuentes públicas y legales; no guarda datos de familia, domicilio ni fotos.
 */
@Injectable()
export class ProspectsService {
  private readonly log = new Logger('Prospectos')
  /** Reemplazable en pruebas */
  fetcher: Fetcher = fetch
  /** El plan de Decolecta no incluye la ficha RUC completa: se deja de intentar hasta reiniciar */
  private fullUnavailable = false

  constructor(
    private readonly sb: SupabaseService,
    private readonly access: AccessService,
    private readonly config: AppConfig,
  ) {}

  private async contactOf(t: Tenant, cid: string) {
    await this.access.contact(t, cid)
    return this.sb.one(
      this.sb.db.from('contacts').select('id, name, country_code, doc').eq('id', cid).eq('company_id', t.companyId).maybeSingle(),
      'Contacto',
    )
  }

  private async rowOf(t: Tenant, cid: string) {
    return this.sb.q(this.sb.db.from('prospect_checks').select('*').eq('contact_id', cid).eq('company_id', t.companyId).maybeSingle())
  }

  /** Lo que ve la ficha: documento, fuentes que aplican y el último análisis */
  private view(contact: { country_code: string; doc: string }, row: CheckRow | null) {
    const enabled = contact.country_code === 'PE'
    const doc = enabled ? parseDoc(contact.doc) : null
    const auto = (row?.auto ?? []) as unknown as Finding[]
    const manual = (row?.manual ?? {}) as unknown as Record<string, ManualMark>
    const sources = doc ? manualSourcesFor(doc, rucConfirmed(doc, auto)) : []
    const stale = !doc || row?.doc !== doc.doc
    return {
      enabled,
      doc,
      autoConfigured: !!this.config.decolectaToken,
      sources,
      check: row
        ? {
            // Se recalcula con las reglas vigentes (get() guarda el cambio si lo hubo)
            verdict: stale ? (row.verdict as Verdict) : computeVerdict(auto, manual, sources),
            auto,
            manual,
            /** Verificaciones clave sin revisar: sin ellas no pasa de "preliminar" */
            missing: stale ? [] : missingRequired(manual, sources).map((s) => s.label),
            checkedAt: row.checked_at,
            consentAt: row.consent_at,
            consentBy: row.consent_by,
            // El documento cambió desde el análisis: hay que volver a evaluarlo
            stale,
          }
        : null,
    }
  }

  async get(t: Tenant, cid: string) {
    const contact = await this.contactOf(t, cid)
    const row = await this.rowOf(t, cid)
    const v = this.view(contact, row)
    // Las reglas del semáforo cambiaron desde que se guardó: se actualiza para que las listas coincidan
    if (row && v.check && v.check.verdict !== row.verdict) {
      // Si falla (p. ej. falta la migración 010) la ficha igual se muestra con el semáforo recalculado
      const { error } = await this.sb.db.from('prospect_checks').update({ verdict: v.check.verdict }).eq('contact_id', cid).eq('company_id', t.companyId)
      if (error) this.log.warn(`No se pudo actualizar el semáforo de ${cid} (¿falta la migración 010?): ${error.message}`)
    }
    return v
  }

  /**
   * SUNAT: primero la ficha completa (actividad, trabajadores…); si el plan no la incluye, la básica.
   * Si la completa no encuentra el RUC se confirma con la básica (algunas respuestas de "no incluido" llegan como 400).
   */
  private async sunatLookup(token: string, ruc: string): Promise<SunatRuc | null> {
    if (!this.fullUnavailable) {
      try {
        const full = await decolecta.rucFull(token, ruc, this.fetcher)
        if (full) return full
      } catch (e) {
        if (!(e instanceof DecolectaError) || ![401, 402, 403].includes(e.status)) throw e
        this.fullUnavailable = true
        this.log.log('La ficha RUC completa no está incluida en el plan de Decolecta: se usa la consulta básica')
      }
    }
    return decolecta.ruc(token, ruc, this.fetcher)
  }

  /** Consultas automáticas (RENIEC / SUNAT). Una fuente que falle no impide la otra. */
  private async runAuto(p: ParsedDoc, contactName: string): Promise<Finding[]> {
    const token = this.config.decolectaToken
    if (!token) {
      return [{
        key: 'auto',
        label: 'Consulta automática',
        status: 'off',
        summary: 'No está configurada (falta DECOLECTA_TOKEN en el servidor). Usa las verificaciones manuales.',
      }]
    }
    const safe = async (key: string, label: string, fn: () => Promise<Finding>): Promise<Finding> => {
      try {
        return await fn()
      } catch (e) {
        const msg = e instanceof DecolectaError ? e.message : 'error inesperado'
        this.log.warn(`${label}: ${(e as Error).message}`)
        return { key, label, status: 'error', summary: `No se pudo consultar: ${msg}.` }
      }
    }
    const tasks: Promise<Finding>[] = []
    if (p.type === 'dni') {
      tasks.push(safe('reniec', 'Identidad (RENIEC)', async () => reniecFinding(await decolecta.dni(token, p.doc, this.fetcher), contactName)))
    }
    tasks.push(safe('sunat', 'Negocio (SUNAT)', async () => sunatFinding(p.ruc, await this.sunatLookup(token, p.ruc), p.type === 'dni')))
    return Promise.all(tasks)
  }

  /** Evalúa al prospecto. La primera vez exige el consentimiento; reutiliza un análisis reciente salvo `refresh`. */
  async run(t: Tenant, cid: string, b: RunBody) {
    const contact = await this.contactOf(t, cid)
    if (contact.country_code !== 'PE') throw new ApiError(400, 'La calificación del prospecto por ahora solo está disponible para Perú')
    const p = parseDoc(contact.doc)
    if (!p) throw new ApiError(400, 'Carga un DNI (8 dígitos) o un RUC válido (11 dígitos) en la ficha del cliente')

    const prev = await this.rowOf(t, cid)
    if (!prev && !b.consent) throw new ApiError(400, 'Confirma que el prospecto autorizó la consulta de sus datos')

    const sameDoc = prev?.doc === p.doc
    const age = prev?.checked_at ? Date.now() - new Date(prev.checked_at).getTime() : Infinity
    if (prev && sameDoc && (age < MIN_REFRESH_MS || (!b.refresh && age < REUSE_DAYS * 86_400_000))) {
      return { ...this.view(contact, prev), activity: null, reused: true }
    }

    const auto = await this.runAuto(p, contact.name)
    // Si cambió el documento, lo revisado a mano era de otra persona: se descarta
    const manual = sameDoc ? ((prev?.manual ?? {}) as unknown as Record<string, ManualMark>) : {}
    const sources = manualSourcesFor(p, rucConfirmed(p, auto))
    const verdict = computeVerdict(auto, manual, sources)
    const now = new Date().toISOString()

    const row = await this.sb.q(
      this.sb.db
        .from('prospect_checks')
        .upsert(
          {
            contact_id: cid,
            company_id: t.companyId,
            doc: p.doc,
            doc_type: p.type,
            ruc: rucConfirmed(p, auto) ? p.ruc : null,
            verdict,
            auto: auto as unknown as Json,
            manual: manual as unknown as Json,
            checked_at: now,
            checked_by: t.actorId,
            updated_at: now,
            ...(prev ? {} : { consent_at: now, consent_by: t.actorId }),
          },
          { onConflict: 'contact_id' },
        )
        .select('*')
        .single(),
    )

    // Queda en el historial del cliente
    const label = p.type === 'dni' ? `DNI ${p.doc}` : `RUC ${p.doc}`
    const text = `Calificación del prospecto (${label}): ${VERDICT_LABEL[verdict]}. ${auto.map((f) => f.summary).join(' ')}`.trim()
    const act = await this.sb.q(
      this.sb.db
        .from('activities')
        .insert({ company_id: t.companyId, contact_id: cid, type: 'nota', text: text.slice(0, 2000), author_id: t.actorId })
        .select('*')
        .single(),
    )
    return { ...this.view(contact, row), activity: M.activity(act), reused: false }
  }

  /** El vendedor marca el resultado de una fuente manual (status null = quitar la marca) */
  async mark(t: Tenant, cid: string, key: string, b: ManualBody) {
    const contact = await this.contactOf(t, cid)
    const prev = await this.rowOf(t, cid)
    const p = parseDoc(contact.doc)
    if (!prev || !p || prev.doc !== p.doc) throw new ApiError(409, 'Primero evalúa al prospecto con su documento actual')

    const auto = prev.auto as unknown as Finding[]
    const sources = manualSourcesFor(p, rucConfirmed(p, auto))
    if (!sources.some((s) => s.key === key)) throw new ApiError(400, 'Esa verificación no aplica a este documento')

    const manual = { ...(prev.manual as unknown as Record<string, ManualMark>) }
    if (b.status) manual[key] = { status: b.status, note: b.note, by: t.actorId, at: new Date().toISOString() }
    else delete manual[key]

    const row = await this.sb.q(
      this.sb.db
        .from('prospect_checks')
        .update({ manual: manual as unknown as Json, verdict: computeVerdict(auto, manual, sources), updated_at: new Date().toISOString() })
        .eq('contact_id', cid)
        .eq('company_id', t.companyId)
        .select('*')
        .single(),
    )
    return this.view(contact, row)
  }

  /** Semáforo de cada contacto para las listas: { contactId: { verdict, at } }. Si falta la migración 009, vacío. */
  async summaries(companyId: string, contactIds: string[]): Promise<Record<string, { verdict: Verdict; at: string | null }>> {
    if (!contactIds.length) return {}
    const { data, error } = await this.sb.db
      .from('prospect_checks')
      .select('contact_id, verdict, checked_at')
      .eq('company_id', companyId)
    if (error) {
      this.log.warn(`No se pudo leer prospect_checks (¿falta aplicar la migración 009?): ${error.message}`)
      return {}
    }
    const wanted = new Set(contactIds)
    const out: Record<string, { verdict: Verdict; at: string | null }> = {}
    for (const r of data ?? []) if (wanted.has(r.contact_id)) out[r.contact_id] = { verdict: r.verdict as Verdict, at: r.checked_at }
    return out
  }
}
