import { Body, Controller, Inject, Param, Post } from '@nestjs/common';
import {
  billDraftSchema,
  cancelBillSchema,
  type BillCancellationView,
  type BillDraft,
  type CancelBillInput,
  type SavedBillView,
} from '@business-software/shared';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { UuidPipe } from '../http/uuid.pipe.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { BillsService } from './bills.service.js';
import { CancelBillService } from './cancel-bill.service.js';

/** Saving a bill (P1.14) and cancelling one (P1.16). Printing reads them in P1.15. */
@Controller('bills')
export class BillsController {
  constructor(
    @Inject(BillsService) private readonly bills: BillsService,
    @Inject(CancelBillService) private readonly cancellations: CancelBillService,
  ) {}

  /**
   * Saves a paid bill. A retry with the same bill key and the same request gets the saved bill
   * back (`201` again, as a stock retry does), so a lost answer never makes a second bill.
   */
  @Permission('billing.sell')
  @Post()
  save(
    @CurrentCaller() caller: Caller,
    @Body(new ZodBodyPipe(billDraftSchema)) body: BillDraft,
  ): Promise<SavedBillView> {
    return this.bills.save(caller, body);
  }

  /** Cancels a bill on its own day (P1.16); a retry with the same key gets the first answer. */
  @Permission('billing.cancel')
  @Post(':id/cancel')
  cancel(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(cancelBillSchema)) body: CancelBillInput,
  ): Promise<BillCancellationView> {
    return this.cancellations.cancel(caller, id, body);
  }
}
