/**
 * Cliente mínimo de Decolecta (https://decolecta.gitbook.io/docs): datos públicos de RENIEC y SUNAT.
 *  · GET /v1/reniec/dni?numero=XXXXXXXX → { first_name, first_last_name, second_last_name, full_name, document_number }
 *  · GET /v1/sunat/ruc?numero=XXXXXXXXXXX → { razon_social, estado, condicion, direccion, distrito, … }
 *  · GET /v1/sunat/ruc/full?numero=…      → lo mismo + { tipo, actividad_economica, numero_trabajadores, comercio_exterior, … }
 * Autenticación: Authorization: Bearer <token>. El plan gratuito trae 100 consultas al mes.
 */
import type { ReniecPerson, SunatRuc } from './peru.js'

const BASE = 'https://api.decolecta.com/v1'
const TIMEOUT_MS = 15_000

export class DecolectaError extends Error {
  constructor(
    message: string,
    /** Código HTTP de la respuesta (0 si no hubo respuesta) */
    readonly status = 0,
  ) {
    super(message)
  }
}

export type Fetcher = typeof fetch

/** null = el documento no existe en la fuente. Lanza DecolectaError si no se pudo consultar. */
async function get<T>(token: string, path: string, fetcher: Fetcher): Promise<T | null> {
  let res: Response
  try {
    res = await fetcher(`${BASE}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (e) {
    const timeout = (e as Error).name === 'TimeoutError'
    throw new DecolectaError(timeout ? 'el servicio no respondió a tiempo' : 'no hay conexión con el servicio')
  }
  if (res.status === 200) {
    const data = (await res.json().catch(() => null)) as T | null
    if (!data || typeof data !== 'object') throw new DecolectaError('respuesta no válida')
    return data
  }
  // Documento inexistente: la API responde 404, 422 ("ruc no valido") o 400 ("Invalid request")
  if ([400, 404, 422].includes(res.status)) return null
  if (res.status === 401 || res.status === 402 || res.status === 403) throw new DecolectaError('el token de Decolecta no es válido o el plan no incluye esta consulta', res.status)
  if (res.status === 429) throw new DecolectaError('se acabaron las consultas del mes en Decolecta', 429)
  throw new DecolectaError(`el servicio respondió HTTP ${res.status}`, res.status)
}

export const decolecta = {
  dni: (token: string, dni: string, fetcher: Fetcher = fetch) => get<ReniecPerson>(token, `/reniec/dni?numero=${dni}`, fetcher),
  ruc: (token: string, ruc: string, fetcher: Fetcher = fetch) => get<SunatRuc>(token, `/sunat/ruc?numero=${ruc}`, fetcher),
  /** Ficha RUC completa (actividad, trabajadores…). Puede no estar incluida en el plan: responde 401/402/403 */
  rucFull: (token: string, ruc: string, fetcher: Fetcher = fetch) => get<SunatRuc>(token, `/sunat/ruc/full?numero=${ruc}`, fetcher),
}
