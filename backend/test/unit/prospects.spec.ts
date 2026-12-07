import { describe, expect, it } from 'vitest'
import { decolecta, DecolectaError } from '../../src/modules/prospects/decolecta.js'
import {
  computeVerdict, type Finding, isValidRuc, manualSourcesFor, missingRequired, namesMatch, parseDoc, reniecFinding, rucCheckDigit, rucConfirmed,
  rucFromDni, sunatFinding,
} from '../../src/modules/prospects/peru.js'

describe('documento peruano', () => {
  it('calcula el dígito verificador del RUC (ejemplo de la documentación de SUNAT/Decolecta)', () => {
    expect(rucCheckDigit('2060103001')).toBe(3)
    expect(isValidRuc('20601030013')).toBe(true)
    expect(isValidRuc('20601030014')).toBe(false)
    expect(isValidRuc('30601030013')).toBe(false)
  })

  it('arma el RUC 10 desde el DNI con un verificador válido', () => {
    const ruc = rucFromDni('46027897')
    expect(ruc).toMatch(/^1046027897\d$/)
    expect(isValidRuc(ruc)).toBe(true)
  })

  it('reconoce DNI y RUC aunque vengan con puntos, guiones o texto', () => {
    expect(parseDoc('DNI 46.027.897')).toEqual({ type: 'dni', doc: '46027897', ruc: rucFromDni('46027897') })
    expect(parseDoc('20601030013')).toEqual({ type: 'ruc', doc: '20601030013', ruc: '20601030013' })
    expect(parseDoc('1234567')).toBeNull()
    expect(parseDoc('20601030014')).toBeNull()
    expect(parseDoc('')).toBeNull()
  })
})

describe('hallazgos', () => {
  it('RENIEC: compara el nombre sin tildes ni orden', () => {
    expect(namesMatch('Roxana Delgado', 'DELGADO HUAMANI ROXANA KARINA')).toBe(true)
    expect(namesMatch('José Pérez', 'JOSE PEREZ ROJAS')).toBe(true)
    expect(namesMatch('Carlos Quispe', 'DELGADO HUAMANI ROXANA KARINA')).toBe(false)
    expect(reniecFinding({ full_name: 'DELGADO HUAMANI ROXANA KARINA' }, 'Roxana Delgado').status).toBe('ok')
    expect(reniecFinding({ full_name: 'DELGADO HUAMANI ROXANA KARINA' }, 'Carlos Quispe').status).toBe('revisar')
    expect(reniecFinding(null, 'x').status).toBe('revisar')
  })

  it('SUNAT: no habido descarta, baja pide revisar, activo y habido suma', () => {
    const base = { razon_social: 'REXTIE S.A.C.', estado: 'ACTIVO', condicion: 'HABIDO' }
    expect(sunatFinding('20601030013', base, false).status).toBe('ok')
    expect(sunatFinding('20601030013', { ...base, condicion: 'NO HABIDO' }, false).status).toBe('descartar')
    expect(sunatFinding('20601030013', { ...base, condicion: 'NO HALLADO' }, false).status).toBe('descartar')
    expect(sunatFinding('20601030013', { ...base, estado: 'BAJA DE OFICIO' }, false).status).toBe('revisar')
  })

  it('SUNAT: guarda los datos de la ficha completa cuando vienen', () => {
    const f = sunatFinding('20601030013', { estado: 'ACTIVO', condicion: 'HABIDO', actividad_economica: 'CULTIVO DE CEREALES', numero_trabajadores: '45' }, false)
    expect(f.detail).toMatchObject({ actividad: 'CULTIVO DE CEREALES', trabajadores: '45' })
  })

  it('SUNAT: un RUC 10 inexistente es neutro (no tiene negocio); un RUC cargado inexistente pide revisar', () => {
    expect(sunatFinding('10460278975', null, true).status).toBe('info')
    expect(sunatFinding('20601030013', null, false).status).toBe('revisar')
  })
})

describe('fuentes manuales y semáforo', () => {
  const dni = parseDoc('46027897')!
  const ruc20 = parseDoc('20601030013')!

  it('una empresa (RUC 20) no pasa por REDAM; una persona sin RUC no ve las fuentes de RUC', () => {
    expect(manualSourcesFor(ruc20, true).map((s) => s.key)).not.toContain('redam')
    const persona = manualSourcesFor(dni, false).map((s) => s.key)
    expect(persona).toContain('redam')
    expect(persona).not.toContain('sunat_deuda')
    expect(persona).not.toContain('osce')
  })

  it('el RUC 10 solo cuenta como confirmado si SUNAT lo encontró', () => {
    const found: Finding = { key: 'sunat', label: '', status: 'ok', summary: '', detail: { ruc: dni.ruc } }
    const missing: Finding = { key: 'sunat', label: '', status: 'info', summary: '' }
    expect(rucConfirmed(dni, [found])).toBe(true)
    expect(rucConfirmed(dni, [missing])).toBe(false)
    expect(rucConfirmed(ruc20, [])).toBe(true)
  })

  it('descartar > revisar > viable / preliminar > pendiente', () => {
    const ok: Finding = { key: 'sunat', label: '', status: 'ok', summary: '' }
    const off: Finding = { key: 'auto', label: '', status: 'off', summary: '' }
    const mark = (status: 'ok' | 'alerta') => ({ status, note: '', by: null, at: '' })
    expect(computeVerdict([off], {})).toBe('pendiente')
    // Identidad y negocio en regla no bastan: faltan las deudas
    expect(computeVerdict([ok], {})).toBe('preliminar')
    expect(computeVerdict([off], { cej: mark('ok') })).toBe('preliminar')
    expect(computeVerdict([ok], { sunat_deuda: mark('ok'), redam: mark('ok') })).toBe('viable')
    // Persona sin RUC: solo REDAM es clave
    expect(computeVerdict([ok], { redam: mark('ok') }, manualSourcesFor(parseDoc('46027897')!, false))).toBe('viable')
    expect(missingRequired({}, manualSourcesFor(parseDoc('46027897')!, true)).map((s) => s.key)).toEqual(['sunat_deuda', 'redam'])
    expect(computeVerdict([ok], { cej: mark('alerta') })).toBe('revisar')
    expect(computeVerdict([ok], { cej: mark('alerta'), redam: mark('alerta') })).toBe('descartar')
    // Una marca de una fuente desconocida no pesa
    expect(computeVerdict([off], { otra: mark('alerta') })).toBe('pendiente')
  })
})

describe('cliente Decolecta', () => {
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

  it('devuelve los datos con 200 y null si el documento no existe', async () => {
    expect(await decolecta.dni('t', '46027897', reply(200, { full_name: 'X Y' }))).toEqual({ full_name: 'X Y' })
    expect(await decolecta.ruc('t', '20601030013', reply(422, { message: 'ruc no valido' }))).toBeNull()
    expect(await decolecta.ruc('t', '20601030013', reply(404, {}))).toBeNull()
  })

  it('token inválido o cupo agotado → error con mensaje claro', async () => {
    await expect(decolecta.dni('t', '46027897', reply(401, {}))).rejects.toThrow(DecolectaError)
    await expect(decolecta.rucFull('t', '20601030013', reply(403, {}))).rejects.toMatchObject({ status: 403 })
    await expect(decolecta.dni('t', '46027897', reply(429, {}))).rejects.toThrow(/consultas del mes/)
  })

  it('envía el token como Bearer', async () => {
    let auth = ''
    const spy = (async (_url: string, init: RequestInit) => {
      auth = (init.headers as Record<string, string>).Authorization!
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    await decolecta.ruc('abc', '20601030013', spy)
    expect(auth).toBe('Bearer abc')
  })
})
