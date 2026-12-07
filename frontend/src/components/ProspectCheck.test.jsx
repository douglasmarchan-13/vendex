import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import ProspectCheck, { ProspectDot } from './ProspectCheck'

const api = vi.hoisted(() => ({ get: vi.fn(), run: vi.fn(), mark: vi.fn() }))
const app = vi.hoisted(() => ({ toast: vi.fn(), addSavedActivity: vi.fn(), setProspect: vi.fn() }))
vi.mock('../lib/api', () => ({ prospectApi: api }))
vi.mock('../store', () => ({ useApp: () => app }))

const contact = { id: 'c1', name: 'Roxana Delgado', country: 'PE', doc: '46027897' }
const doc = { type: 'dni', doc: '46027897', ruc: '10460278975' }
const sources = [
  { key: 'redam', label: 'Deudores alimentarios (REDAM)', url: 'https://casillas.pj.gob.pe/redam/', hint: 'Busca por DNI.', onAlert: 'descartar', required: true, copy: 'dni' },
  { key: 'sunarp', label: 'Propiedades (SUNARP)', url: 'https://sprl.sunarp.gob.pe/', hint: 'De pago.', onAlert: 'revisar', paid: true, copy: 'nombre' },
]
const checked = (verdict, manual = {}) => ({
  enabled: true,
  doc,
  autoConfigured: true,
  sources,
  check: {
    verdict,
    auto: [
      { key: 'reniec', label: 'Identidad (RENIEC)', status: 'ok', summary: 'El DNI corresponde a DELGADO HUAMANI ROXANA KARINA.' },
      { key: 'sunat', label: 'Negocio (SUNAT)', status: 'info', summary: 'Sin RUC 10 (10460278975): no tiene negocio inscrito como persona natural.' },
    ],
    manual,
    checkedAt: '2026-12-07T10:00:00Z',
    stale: false,
  },
})

beforeEach(() => vi.clearAllMocks())

it('pide el consentimiento antes de evaluar y luego muestra el semáforo', async () => {
  const user = userEvent.setup()
  api.get.mockResolvedValue({ enabled: true, doc, autoConfigured: true, sources, check: null })
  api.run.mockResolvedValue({ ...checked('viable'), activity: { id: 'a1', type: 'nota', text: 'Calificación…', at: 'x', by: 'andres' }, reused: false })
  render(<ProspectCheck contact={contact} />)

  const evaluate = await screen.findByRole('button', { name: /Evaluar prospecto/ })
  expect(evaluate).toBeDisabled()
  await user.click(screen.getByRole('checkbox'))
  await user.click(evaluate)

  expect(api.run).toHaveBeenCalledWith('c1', { consent: true, refresh: false })
  expect(await screen.findByText('Viable')).toBeInTheDocument()
  expect(screen.getByText(/DELGADO HUAMANI ROXANA KARINA/)).toBeInTheDocument()
  expect(screen.getByText('De pago')).toBeInTheDocument()
  expect(app.setProspect).toHaveBeenCalledWith('c1', { verdict: 'viable', at: '2026-12-07T10:00:00Z' })
  expect(app.addSavedActivity).toHaveBeenCalledWith('c1', expect.objectContaining({ id: 'a1' }))
})

it('marcar una alerta en una fuente manual actualiza el semáforo; pulsarla de nuevo la quita', async () => {
  const user = userEvent.setup()
  api.get.mockResolvedValue(checked('viable'))
  const alert = { status: 'alerta', note: '', by: 'andres', at: 'x' }
  api.mark.mockResolvedValueOnce(checked('descartar', { redam: alert })).mockResolvedValueOnce(checked('viable'))
  render(<ProspectCheck contact={contact} />)

  await screen.findByText('Viable')
  await user.click(screen.getAllByRole('button', { name: 'Alerta' })[0])
  expect(api.mark).toHaveBeenCalledWith('c1', 'redam', 'alerta', '')
  expect(await screen.findByText('Descartar')).toBeInTheDocument()
  expect(app.setProspect).toHaveBeenLastCalledWith('c1', { verdict: 'descartar', at: '2026-12-07T10:00:00Z' })

  await user.click(screen.getAllByRole('button', { name: 'Alerta' })[0])
  expect(api.mark).toHaveBeenLastCalledWith('c1', 'redam', null, '')
})

it('sin DNI ni RUC válido pide cargarlo', async () => {
  api.get.mockResolvedValue({ enabled: true, doc: null, autoConfigured: true, sources: [], check: null })
  render(<ProspectCheck contact={{ ...contact, doc: '123' }} />)
  expect(await screen.findByText(/carga en la ficha un/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Evaluar/ })).not.toBeInTheDocument()
})

it('el puntito solo aparece si el prospecto se evaluó', () => {
  const { rerender } = render(<ProspectDot prospect={undefined} />)
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  rerender(<ProspectDot prospect={{ verdict: 'revisar', at: null }} />)
  expect(screen.getByRole('img', { name: 'Calificación: Revisar' })).toBeInTheDocument()
})

it('"Preliminar" dice qué falta, muestra los datos del RUC y permite copiar y anotar', async () => {
  const user = userEvent.setup()
  const writeText = vi.fn().mockResolvedValue()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const base = checked('preliminar')
  base.check.missing = ['Deudores alimentarios (REDAM)']
  base.check.auto[0].detail = { nombre: 'DELGADO HUAMANI ROXANA KARINA' }
  base.check.auto[1] = {
    key: 'sunat', label: 'Negocio (SUNAT)', status: 'ok', summary: 'RUC 10460278975: ACTIVO y HABIDO.',
    detail: { ruc: '10460278975', estado: 'ACTIVO', direccion: 'AV. LOS INCAS 123', lugar: 'AREQUIPA, AREQUIPA', actividad: 'CULTIVO DE CEREALES', trabajadores: '12', buenContribuyente: true },
  }
  api.get.mockResolvedValue(base)
  const marked = checked('preliminar', { sunarp: { status: 'alerta', note: '', by: 'andres', at: 't1' } })
  api.mark.mockResolvedValue(marked)
  render(<ProspectCheck contact={contact} />)

  expect(await screen.findByText('Preliminar')).toBeInTheDocument()
  expect(screen.getByText('Deudores alimentarios (REDAM)', { selector: 'b' })).toBeInTheDocument()
  expect(screen.getByText(/AV. LOS INCAS 123 · AREQUIPA/)).toBeInTheDocument()
  expect(screen.getByText(/CULTIVO DE CEREALES/)).toBeInTheDocument()
  expect(screen.getByText('Buen contribuyente')).toBeInTheDocument()
  expect(screen.getByText('Clave')).toBeInTheDocument()

  // REDAM copia el DNI; SUNARP el nombre oficial de RENIEC
  await user.click(screen.getByRole('button', { name: '46027897' }))
  expect(writeText).toHaveBeenCalledWith('46027897')
  await user.click(screen.getByRole('button', { name: 'DELGADO HUAMANI ROXANA KARINA' }))
  expect(writeText).toHaveBeenLastCalledWith('DELGADO HUAMANI ROXANA KARINA')

  // Al marcar aparece la nota; se guarda al salir del campo
  await user.click(screen.getAllByRole('button', { name: 'Alerta' })[1])
  const note = await screen.findByPlaceholderText(/Qué encontraste/)
  await user.type(note, 'Hipoteca BCP{Enter}')
  expect(api.mark).toHaveBeenLastCalledWith('c1', 'sunarp', 'alerta', 'Hipoteca BCP')
})
