import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, CircleDashed, ExternalLink, Info, Loader2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react'
import { useApp } from '../store'
import { prospectApi } from '../lib/api'
import { rel } from '../lib/dates'
import { Button, cx } from './ui'

/** Semáforo de la calificación del prospecto */
const VERDICT_UI = {
  viable: { label: 'Viable', dot: 'bg-emerald-500', badge: 'bg-emerald-50 text-emerald-700 ring-emerald-200', text: 'No hay señales en contra.' },
  revisar: { label: 'Revisar', dot: 'bg-amber-400', badge: 'bg-amber-50 text-amber-700 ring-amber-200', text: 'Hay algo que conviene revisar antes de avanzar.' },
  descartar: { label: 'Descartar', dot: 'bg-rose-500', badge: 'bg-rose-50 text-rose-700 ring-rose-200', text: 'Hay una señal fuerte en contra.' },
  pendiente: { label: 'Pendiente', dot: 'bg-slate-300', badge: 'bg-slate-100 text-slate-600 ring-slate-200', text: 'Falta revisar al menos una fuente.' },
}

/** Puntito para las listas (solo si el prospecto ya se evaluó) */
export function ProspectDot({ prospect, className }) {
  const v = prospect && VERDICT_UI[prospect.verdict]
  if (!v) return null
  return (
    <span
      className={cx('inline-block h-2 w-2 shrink-0 rounded-full', v.dot, className)}
      title={`Calificación: ${v.label}`}
      aria-label={`Calificación: ${v.label}`}
      role="img"
    />
  )
}

const FINDING_UI = {
  ok: { icon: CheckCircle2, cls: 'text-emerald-600' },
  info: { icon: Info, cls: 'text-slate-400' },
  revisar: { icon: AlertTriangle, cls: 'text-amber-500' },
  descartar: { icon: XCircle, cls: 'text-rose-600' },
  error: { icon: AlertTriangle, cls: 'text-slate-400' },
  off: { icon: CircleDashed, cls: 'text-slate-400' },
}

/**
 * Calificación del prospecto (Perú) en la ficha del cliente.
 * Automático: RENIEC (nombre del DNI) y SUNAT (estado del RUC). Manual: el vendedor abre la página
 * oficial (REDAM, CEJ, OSCE, SUNARP…) y marca lo que vio. Úsalo con key={contact.id}.
 */
export default function ProspectCheck({ contact }) {
  const { toast, addSavedActivity, setProspect } = useApp()
  const [state, setState] = useState(null) // null = cargando
  const [error, setError] = useState('')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState('') // 'run' | key de la fuente
  const cid = contact.id

  useEffect(() => {
    let alive = true
    prospectApi
      .get(cid)
      .then((r) => alive && setState(r))
      .catch((e) => alive && setError(e.message))
    return () => {
      alive = false
    }
    // contact.doc: si se edita el documento, se vuelve a leer (el análisis anterior queda "desactualizado")
  }, [cid, contact.doc])

  const sync = (r) => {
    setState(r)
    if (r.check) setProspect(cid, { verdict: r.check.verdict, at: r.check.checkedAt })
  }

  const run = async (refresh = false) => {
    setBusy('run')
    try {
      const r = await prospectApi.run(cid, { consent, refresh })
      sync(r)
      if (r.activity) addSavedActivity(cid, r.activity)
      if (r.reused && refresh) toast('Se consultó hace poco: se muestra el último resultado')
    } catch (e) {
      toast(`No se pudo evaluar: ${e.message}`)
    } finally {
      setBusy('')
    }
  }

  const mark = async (key, status) => {
    setBusy(key)
    try {
      sync(await prospectApi.mark(cid, key, status))
    } catch (e) {
      toast(`No se pudo guardar: ${e.message}`)
    } finally {
      setBusy('')
    }
  }

  if (error) {
    return (
      <Section>
        <p className="text-sm text-slate-500">No se pudo cargar la calificación: {error}</p>
      </Section>
    )
  }
  if (!state) {
    return (
      <Section>
        <p className="text-sm text-slate-400">Cargando…</p>
      </Section>
    )
  }
  if (!state.enabled) return null

  if (!state.doc) {
    return (
      <Section>
        <p className="rounded-xl border border-dashed border-slate-200 p-3 text-sm text-slate-500">
          Para evaluarlo, carga en la ficha un <b>DNI</b> (8 dígitos) o un <b>RUC</b> válido (11 dígitos).
        </p>
      </Section>
    )
  }

  const { check, doc, sources } = state
  const docLabel = doc.type === 'dni' ? `DNI ${doc.doc}` : `RUC ${doc.doc}`

  // Aún no se evaluó: consentimiento + botón
  if (!check) {
    return (
      <Section>
        <div className="rounded-xl border border-slate-200 p-3">
          <p className="text-sm text-slate-600">
            Revisa en fuentes públicas si hay una posibilidad real de venta: identidad (RENIEC), negocio (SUNAT),
            deudas, procesos judiciales y propiedades. Se consultará el <b>{docLabel}</b>.
          </p>
          <label className="mt-3 flex items-start gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
            <span>El prospecto autorizó consultar sus datos en fuentes públicas y centrales de riesgo (Ley 29733).</span>
          </label>
          <Button size="sm" variant="primary" className="mt-3 w-full" disabled={!consent || busy === 'run'} onClick={() => run(false)}>
            {busy === 'run' ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={14} />}
            {busy === 'run' ? 'Consultando…' : 'Evaluar prospecto'}
          </Button>
          {!state.autoConfigured && (
            <p className="mt-2 text-[11px] text-slate-400">La consulta automática no está configurada: se usarán las verificaciones manuales.</p>
          )}
        </div>
      </Section>
    )
  }

  const v = VERDICT_UI[check.verdict] ?? VERDICT_UI.pendiente
  const reviewed = sources.filter((s) => check.manual[s.key]).length

  return (
    <Section
      action={
        <Button size="sm" variant="ghost" className="-mr-2 text-indigo-600" disabled={busy === 'run'} onClick={() => run(true)} title="Volver a consultar RENIEC y SUNAT">
          {busy === 'run' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Actualizar
        </Button>
      }
    >
      <div className="rounded-xl border border-slate-200">
        <div className="flex items-center gap-2 border-b border-slate-100 p-3">
          <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', v.badge)}>
            <span className={cx('h-2 w-2 rounded-full', v.dot)} /> {v.label}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-slate-500">{docLabel}{check.checkedAt && ` · ${rel(check.checkedAt)}`}</span>
        </div>
        <p className="px-3 pt-2 text-xs text-slate-500">{v.text}</p>

        {check.stale && (
          <p className="mx-3 mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-700">
            El documento cambió desde el último análisis. Pulsa <b>Actualizar</b>.
          </p>
        )}

        <ul className="space-y-2 p-3">
          {check.auto.map((f) => {
            const ui = FINDING_UI[f.status] ?? FINDING_UI.info
            return (
              <li key={f.key} className="flex items-start gap-2 text-sm">
                <ui.icon size={15} className={cx('mt-0.5 shrink-0', ui.cls)} />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-500">{f.label}</p>
                  <p className="text-slate-700">{f.summary}</p>
                </div>
              </li>
            )
          })}
        </ul>

        {sources.length > 0 && (
          <div className="border-t border-slate-100 p-3">
            <p className="text-xs font-medium text-slate-500">
              Verificaciones manuales · {reviewed} de {sources.length}
            </p>
            <ul className="mt-2 space-y-3">
              {sources.map((s) => {
                const m = check.manual[s.key]
                const set = (status) => mark(s.key, m?.status === status ? null : status)
                return (
                  <li key={s.key}>
                    <div className="flex items-center gap-2">
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-1 items-center gap-1 text-sm font-medium text-slate-800 hover:text-indigo-600">
                        <span className="truncate">{s.label}</span> <ExternalLink size={12} className="shrink-0 text-slate-400" />
                      </a>
                      {s.paid && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">De pago</span>}
                      {busy === s.key && <Loader2 size={13} className="animate-spin text-slate-400" />}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">{s.hint}</p>
                    <div className="mt-1.5 flex gap-1.5">
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => set('ok')}
                        aria-pressed={m?.status === 'ok'}
                        className={cx('h-7 rounded-lg px-2.5 text-xs font-medium ring-1 ring-inset transition', m?.status === 'ok' ? 'bg-emerald-50 text-emerald-700 ring-emerald-300' : 'text-slate-500 ring-slate-200 hover:bg-slate-50')}
                      >
                        Sin problemas
                      </button>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => set('alerta')}
                        aria-pressed={m?.status === 'alerta'}
                        className={cx('h-7 rounded-lg px-2.5 text-xs font-medium ring-1 ring-inset transition', m?.status === 'alerta' ? 'bg-rose-50 text-rose-700 ring-rose-300' : 'text-slate-500 ring-slate-200 hover:bg-slate-50')}
                      >
                        Alerta
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
    </Section>
  )
}

function Section({ children, action }) {
  return (
    <section aria-label="Calificación del prospecto">
      <div className="mt-6 flex items-center justify-between">
        <h3 className="text-xs font-semibold text-slate-400">Calificación del prospecto</h3>
        {action}
      </div>
      <div className="mt-2">{children}</div>
    </section>
  )
}
