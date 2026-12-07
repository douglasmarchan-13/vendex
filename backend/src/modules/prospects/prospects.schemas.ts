import { z } from 'zod'

/** Evaluar: `consent` es obligatorio la primera vez; `refresh` vuelve a consultar aunque haya un análisis reciente */
export const runBody = z.object({
  consent: z.boolean().default(false),
  refresh: z.boolean().default(false),
})
export type RunBody = z.output<typeof runBody>

/** Resultado de una verificación manual. status null = quitar la marca */
export const manualBody = z.object({
  status: z.enum(['ok', 'alerta']).nullable(),
  note: z.string().trim().max(500).default(''),
})
export type ManualBody = z.output<typeof manualBody>

export const sourceKey = z.string().trim().regex(/^[a-z_]{2,30}$/)
