import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import {
  cancelPurchaseSchema,
  purchaseDraftSchema,
  purchaseListQuerySchema,
  type CancelPurchaseInput,
  type PurchaseDraft,
  type PurchaseListPage,
  type PurchaseListQuery,
  type PurchaseView,
} from '@business-software/shared';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { UuidPipe } from '../http/uuid.pipe.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { CancelPurchaseService } from './cancel-purchase.service.js';
import { PurchasesReadService } from './purchases-read.service.js';
import { PurchasesService } from './purchases.service.js';

/** Purchase entries (P2.1; `04` #3-#15): who sees which ones is in the read service. */
@Controller('purchases')
export class PurchasesController {
  constructor(
    @Inject(PurchasesService) private readonly purchases: PurchasesService,
    @Inject(PurchasesReadService) private readonly reads: PurchasesReadService,
    @Inject(CancelPurchaseService) private readonly cancellations: CancelPurchaseService,
  ) {}

  @Permission('purchases.enter')
  @Get()
  list(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(purchaseListQuerySchema)) query: PurchaseListQuery,
  ): Promise<PurchaseListPage> {
    return this.reads.list(caller, query);
  }

  @Permission('purchases.enter')
  @Get(':id')
  one(@CurrentCaller() caller: Caller, @Param('id', UuidPipe) id: string): Promise<PurchaseView> {
    return this.reads.one(caller, id);
  }

  /** Saves a supplier's bill; a retry with the same key and request gets the saved entry back. */
  @Permission('purchases.enter')
  @Post()
  save(
    @CurrentCaller() caller: Caller,
    @Body(new ZodBodyPipe(purchaseDraftSchema)) body: PurchaseDraft,
  ): Promise<PurchaseView> {
    return this.purchases.save(caller, body);
  }

  /** Cancels an entry (`04` #11); a retry with the same key gets the first answer. */
  @Permission('purchases.cancel')
  @Post(':id/cancel')
  cancel(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(cancelPurchaseSchema)) body: CancelPurchaseInput,
  ): Promise<PurchaseView> {
    return this.cancellations.cancel(caller, id, body);
  }
}
