import { Body, Controller, Get, Inject, Param, Post } from '@nestjs/common';
import {
  billDraftSchema,
  cancelBillSchema,
  creditNoteDraftSchema,
  type BillCancellationView,
  type BillDraft,
  type CancelBillInput,
  type CreditNoteDraft,
  type CreditNoteView,
  type ReturnOptionsView,
  type SavedBillView,
} from '@business-software/shared';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { UuidPipe } from '../http/uuid.pipe.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { BillsService } from './bills.service.js';
import { CancelBillService } from './cancel-bill.service.js';
import { CreditNotesService } from './credit-notes.service.js';

/** Saving a bill (P1.14), cancelling one and returning its goods (P1.16). Printing reads them in P1.15. */
@Controller('bills')
export class BillsController {
  constructor(
    @Inject(BillsService) private readonly bills: BillsService,
    @Inject(CancelBillService) private readonly cancellations: CancelBillService,
    @Inject(CreditNotesService) private readonly creditNotes: CreditNotesService,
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

  /** What the Return items box opens with (P1.16; `02` #15): what is left, and why not. */
  @Permission('billing.return')
  @Get(':id/return-options')
  returnOptions(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<ReturnOptionsView> {
    return this.creditNotes.options(caller, id);
  }

  /** Takes goods back on a credit note; a retry with the same key gets the first answer. */
  @Permission('billing.return')
  @Post(':id/credit-notes')
  returnItems(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(creditNoteDraftSchema)) body: CreditNoteDraft,
  ): Promise<CreditNoteView> {
    return this.creditNotes.create(caller, id, body);
  }
}
