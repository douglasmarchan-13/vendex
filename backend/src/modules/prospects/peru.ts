/**
 * Calificación del prospecto en Perú: reglas puras (sin red ni base) para poder probarlas.
 *
 *  · Documento: DNI (8 dígitos) o RUC (11 dígitos, con dígito verificador).
 *    Con un DNI se calcula el RUC 10 (persona natural con negocio): 10 + DNI + verificador.
 *  · Fuentes automáticas (Decolecta): RENIEC → nombre del DNI; SUNAT → estado y condición del RUC.
 *  · Fuentes manuales: páginas oficiales sin API (REDAM, CEJ, OSCE, SUNARP…). El vendedor las abre,
 *    revisa y marca "Sin problemas" o "Alerta"; cada alerta pesa según la fuente.
 *  · Semáforo: descartar > revisar > viable > pendiente.
 */

export type DocType = 'dni' | 'ruc'
/** preliminar = sin señales en contra, pero faltan las verificaciones clave (deudas) */
export type Verdict = 'viable' | 'preliminar' | 'revisar' | 'descartar' | 'pendiente'
/** ok = buena señal · info = dato neutro · revisar / descartar = pesa en el semáforo · error / off = no se pudo o no está configurado */
export type FindingStatus = 'ok' | 'info' | 'revisar' | 'descartar' | 'error' | 'off'

export interface Finding {
  key: string
  label: string
  status: FindingStatus
  summary: string
  detail?: Record<string, string | number | boolean | null>
}

export interface ManualMark {
  status: 'ok' | 'alerta'
  note: string
  by: string | null
  at: string
}

export interface ParsedDoc {
  type: DocType
  /** Solo dígitos */
  doc: string
  /** RUC del documento: el mismo si es RUC; el RUC 10 calculado si es DNI */
  ruc: string
}

/** Pesos del dígito verificador del RUC (SUNAT, módulo 11) */
const RUC_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]

/** Dígito verificador de los 10 primeros dígitos de un RUC */
export function rucCheckDigit(first10: string): number {
  const sum = [...first10].reduce((s, d, i) => s + Number(d) * RUC_WEIGHTS[i]!, 0)
  const r = 11 - (sum % 11)
  return r === 10 ? 0 : r === 11 ? 1 : r
}

export function isValidRuc(ruc: string): boolean {
  if (!/^(10|15|16|17|20)\d{9}$/.test(ruc)) return false
  return rucCheckDigit(ruc.slice(0, 10)) === Number(ruc[10])
}

/** RUC 10 que SUNAT asigna a la persona natural con ese DNI (si se inscribió) */
export const rucFromDni = (dni: string) => `10${dni}${rucCheckDigit(`10${dni}`)}`

/** "DNI 45.678.912" / "20601030013" → { type, doc, ruc } · null si no es un DNI ni un RUC válido */
export function parseDoc(raw: string): ParsedDoc | null {
  const doc = (raw ?? '').replace(/\D/g, '')
  if (/^\d{8}$/.test(doc)) return { type: 'dni', doc, ruc: rucFromDni(doc) }
  if (doc.length === 11 && isValidRuc(doc)) return { type: 'ruc', doc, ruc: doc }
  return null
}

/** Persona jurídica (RUC 20): no aplica REDAM ni RENIEC */
export const isCompanyRuc = (p: ParsedDoc) => p.type === 'ruc' && p.doc.startsWith('20')

// ---------------------------------------------------------------------------------------------
// Decolecta: respuesta → hallazgo
// ---------------------------------------------------------------------------------------------

/** Mayúsculas sin tildes, solo letras: "José Pérez-Núñez" → ["JOSE", "PEREZ", "NUNEZ"] */
export function nameTokens(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .split(/[^A-ZÑ]+/)
    .filter((t) => t.length > 1)
}

/** Coincide si comparten al menos 2 palabras (o todas, si el nombre cargado tiene una sola) */
export function namesMatch(contactName: string, officialName: string): boolean {
  const a = new Set(nameTokens(contactName))
  const b = new Set(nameTokens(officialName))
  if (!a.size || !b.size) return false
  const common = [...a].filter((t) => b.has(t)).length
  return common >= Math.min(2, a.size)
}

export interface ReniecPerson {
  full_name?: string
  first_name?: string
  first_last_name?: string
  second_last_name?: string
}

export function reniecFinding(person: ReniecPerson | null, contactName: string): Finding {
  const base = { key: 'reniec', label: 'Identidad (RENIEC)' }
  if (!person) return { ...base, status: 'revisar', summary: 'El DNI no figura en RENIEC: revisa que esté bien escrito.' }
  const full = person.full_name || [person.first_name, person.first_last_name, person.second_last_name].filter(Boolean).join(' ')
  if (!full) return { ...base, status: 'error', summary: 'RENIEC respondió sin nombre.' }
  return namesMatch(contactName, full)
    ? { ...base, status: 'ok', summary: `El DNI corresponde a ${full}.`, detail: { nombre: full } }
    : { ...base, status: 'revisar', summary: `El DNI está a nombre de ${full}, no coincide con el nombre cargado.`, detail: { nombre: full } }
}

export interface SunatRuc {
  razon_social?: string
  numero_documento?: string
  estado?: string
  condicion?: string
  direccion?: string
  distrito?: string
  provincia?: string
  departamento?: string
  es_buen_contribuyente?: boolean
  es_agente_retencion?: boolean
  // Solo en la ficha completa (/sunat/ruc/full)
  tipo?: string
  actividad_economica?: string
  numero_trabajadores?: string | number
  comercio_exterior?: string
}

/**
 * Estado del RUC. `derived` = RUC 10 calculado desde el DNI: que no exista es normal
 * (la persona no tiene negocio a su nombre), no una alerta.
 */
export function sunatFinding(ruc: string, data: SunatRuc | null, derived: boolean): Finding {
  const base = { key: 'sunat', label: 'Negocio (SUNAT)' }
  if (!data) {
    return derived
      ? { ...base, status: 'info', summary: `Sin RUC 10 (${ruc}): no tiene negocio inscrito como persona natural.` }
      : { ...base, status: 'revisar', summary: `El RUC ${ruc} no figura en SUNAT.` }
  }
  const estado = (data.estado ?? '').trim().toUpperCase()
  const condicion = (data.condicion ?? '').trim().toUpperCase()
  const place = [data.distrito, data.departamento].filter(Boolean).join(', ')
  const detail = {
    ruc,
    razonSocial: data.razon_social ?? '',
    estado,
    condicion,
    direccion: data.direccion ?? '',
    lugar: place,
    buenContribuyente: !!data.es_buen_contribuyente,
    agenteRetencion: !!data.es_agente_retencion,
    // Ficha completa: tamaño y rubro del negocio (vacío si el plan solo da la consulta básica)
    tipo: data.tipo ?? '',
    actividad: data.actividad_economica ?? '',
    trabajadores: data.numero_trabajadores == null ? '' : String(data.numero_trabajadores),
    comercioExterior: data.comercio_exterior ?? '',
  }
  const who = `RUC ${ruc}${data.razon_social ? ` · ${data.razon_social}` : ''}`
  // NO HABIDO / NO HALLADO: SUNAT no lo encuentra en su domicilio fiscal
  if (condicion.startsWith('NO ')) {
    return { ...base, status: 'descartar', summary: `${who}: condición ${condicion}. SUNAT no lo ubica en su domicilio fiscal.`, detail }
  }
  if (estado && estado !== 'ACTIVO') {
    return { ...base, status: 'revisar', summary: `${who}: estado ${estado} (no está activo).`, detail }
  }
  const extra = data.es_buen_contribuyente ? ' Buen contribuyente.' : ''
  return { ...base, status: 'ok', summary: `${who}: ACTIVO y ${condicion || 'sin condición informada'}.${extra}`, detail }
}

// ---------------------------------------------------------------------------------------------
// Fuentes manuales (páginas oficiales sin API pública o con captcha)
// ---------------------------------------------------------------------------------------------

export interface ManualSource {
  key: string
  label: string
  url: string
  /** Qué buscar y qué marcar */
  hint: string
  /** Cuánto pesa una alerta en el semáforo */
  onAlert: 'revisar' | 'descartar'
  /** Para quién aplica */
  appliesTo: 'persona' | 'ruc' | 'todos'
  /** Tiene costo por consulta */
  paid?: boolean
  /** Sin revisarla el semáforo no pasa de "preliminar" */
  required?: boolean
  /** Qué dato copiar para pegarlo en la página oficial */
  copy: 'ruc' | 'dni' | 'nombre'
}

export const MANUAL_SOURCES: ManualSource[] = [
  {
    key: 'sunat_deuda',
    label: 'Deuda coactiva (SUNAT)',
    url: 'https://e-consultaruc.sunat.gob.pe/cl-ti-itmrconsruc/FrameCriterioBusquedaWeb.jsp',
    hint: 'Busca el RUC y abre "Deuda coactiva" y "Omisiones tributarias". Marca alerta si tiene deuda en cobranza coactiva.',
    onAlert: 'descartar',
    appliesTo: 'ruc',
    required: true,
    copy: 'ruc',
  },
  {
    key: 'redam',
    label: 'Deudores alimentarios (REDAM)',
    url: 'https://casillas.pj.gob.pe/redam/',
    hint: 'Busca por DNI o nombre. Marca alerta si figura como deudor alimentario moroso.',
    onAlert: 'descartar',
    appliesTo: 'persona',
    required: true,
    copy: 'dni',
  },
  {
    key: 'cej',
    label: 'Procesos judiciales (CEJ)',
    url: 'https://cej.pj.gob.pe/cej/forms/busquedaform.html',
    hint: 'Busca por nombre o razón social. Marca alerta si tiene demandas de cobro, ejecuciones o embargos recientes.',
    onAlert: 'revisar',
    appliesTo: 'todos',
    copy: 'nombre',
  },
  {
    key: 'osce',
    label: 'Proveedor del Estado (OSCE)',
    url: 'https://apps.osce.gob.pe/perfilprov-ui/',
    hint: 'Busca el RUC: muestra socios, representantes y contratos con el Estado. "Sin problemas" si es proveedor vigente; alerta si está inhabilitado o sancionado.',
    onAlert: 'revisar',
    appliesTo: 'ruc',
    copy: 'ruc',
  },
  {
    key: 'sunarp',
    label: 'Propiedades (SUNARP)',
    url: 'https://sprl.sunarp.gob.pe/',
    hint: 'De pago (unos S/ 5–10 por búsqueda). Búsqueda por índice a su nombre. "Sin problemas" si tiene inmuebles sin cargas; alerta si tienen embargos o hipotecas fuertes.',
    onAlert: 'revisar',
    appliesTo: 'todos',
    paid: true,
    copy: 'nombre',
  },
]

/** Fuentes manuales que aplican al documento. Un DNI siempre tiene RUC 10 calculado, pero solo se usa si SUNAT lo confirmó. */
export function manualSourcesFor(p: ParsedDoc, hasRuc: boolean): ManualSource[] {
  return MANUAL_SOURCES.filter((s) => {
    if (s.appliesTo === 'persona') return !isCompanyRuc(p)
    if (s.appliesTo === 'ruc') return hasRuc
    return true
  })
}

/** ¿El análisis automático confirmó que el RUC existe? (para mostrar las fuentes que piden RUC) */
export const rucConfirmed = (p: ParsedDoc, auto: Finding[]) =>
  p.type === 'ruc' || auto.some((f) => f.key === 'sunat' && f.detail?.ruc && f.status !== 'info')

// ---------------------------------------------------------------------------------------------
// Semáforo
// ---------------------------------------------------------------------------------------------

export function computeVerdict(auto: Finding[], manual: Record<string, ManualMark>, sources: ManualSource[] = MANUAL_SOURCES): Verdict {
  const weights: FindingStatus[] = auto.map((f) => f.status)
  for (const [key, mark] of Object.entries(manual)) {
    const src = sources.find((s) => s.key === key)
    if (!src) continue
    weights.push(mark.status === 'alerta' ? src.onAlert : 'ok')
  }
  if (weights.includes('descartar')) return 'descartar'
  if (weights.includes('revisar')) return 'revisar'
  if (!weights.includes('ok')) return 'pendiente'
  // Identidad y negocio en regla no dicen nada de deudas: "viable" solo con las verificaciones clave hechas
  return missingRequired(manual, sources).length ? 'preliminar' : 'viable'
}

/** Verificaciones clave (deuda coactiva, REDAM) que aplican y aún no se marcaron */
export const missingRequired = (manual: Record<string, ManualMark>, sources: ManualSource[]) =>
  sources.filter((s) => s.required && !manual[s.key])
