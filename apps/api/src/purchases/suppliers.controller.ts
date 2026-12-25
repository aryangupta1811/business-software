import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import {
  supplierSchema,
  suppliersQuerySchema,
  supplierUpdateSchema,
  type SupplierInput,
  type SuppliersQuery,
  type SupplierUpdateInput,
  type SupplierView,
} from '@business-software/shared';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { UuidPipe } from '../http/uuid.pipe.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { SuppliersService } from './suppliers.service.js';

/** The supplier list (P2.1; `04` #1), for whoever enters their bills. */
@Permission('purchases.enter')
@Controller('suppliers')
export class SuppliersController {
  constructor(@Inject(SuppliersService) private readonly suppliers: SuppliersService) {}

  @Get()
  find(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(suppliersQuerySchema)) query: SuppliersQuery,
  ): Promise<SupplierView[]> {
    return this.suppliers.find(caller, query);
  }

  @Get(':id')
  one(@CurrentCaller() caller: Caller, @Param('id', UuidPipe) id: string): Promise<SupplierView> {
    return this.suppliers.one(caller, id);
  }

  @Post()
  create(
    @CurrentCaller() caller: Caller,
    @Body(new ZodBodyPipe(supplierSchema)) body: SupplierInput,
  ): Promise<SupplierView> {
    return this.suppliers.create(caller, body);
  }

  @Put(':id')
  update(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(supplierUpdateSchema)) body: SupplierUpdateInput,
  ): Promise<SupplierView> {
    return this.suppliers.update(caller, id, body);
  }

  @HttpCode(200)
  @Post(':id/archive')
  archive(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<SupplierView> {
    return this.suppliers.setArchived(caller, id, true);
  }

  @HttpCode(200)
  @Post(':id/restore')
  restore(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<SupplierView> {
    return this.suppliers.setArchived(caller, id, false);
  }
}
