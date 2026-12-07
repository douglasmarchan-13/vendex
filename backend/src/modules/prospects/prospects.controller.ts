import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { CurrentTenant, type Tenant, wholeCompany } from '../../common/auth/tenant.js'
import { id } from '../../common/validation/schemas.js'
import { ZBody, ZParam } from '../../common/validation/zod.js'
import { type ManualBody, manualBody, type RunBody, runBody, sourceKey } from './prospects.schemas.js'
import { ProspectsService } from './prospects.service.js'

/** Calificación del prospecto (Perú). El vendedor solo la de sus contactos. */
@ApiTags('contacts')
@Controller('contacts/:id/prospect')
export class ProspectsController {
  constructor(private readonly prospects: ProspectsService) {}

  /** { enabled, doc, autoConfigured, sources, check } */
  @Get()
  get(@CurrentTenant() t: Tenant, @ZParam('id', id) cid: string) {
    return this.prospects.get(wholeCompany(t), cid)
  }

  /** Evalúa (RENIEC / SUNAT) → misma forma que GET + { activity, reused } */
  @Post()
  @HttpCode(200)
  run(@CurrentTenant() t: Tenant, @ZParam('id', id) cid: string, @ZBody(runBody) b: RunBody) {
    return this.prospects.run(wholeCompany(t), cid, b)
  }

  /** Marca una verificación manual (REDAM, CEJ, OSCE, SUNARP…) */
  @Put('manual/:key')
  mark(@CurrentTenant() t: Tenant, @ZParam('id', id) cid: string, @ZParam('key', sourceKey) key: string, @ZBody(manualBody) b: ManualBody) {
    return this.prospects.mark(wholeCompany(t), cid, key, b)
  }
}
