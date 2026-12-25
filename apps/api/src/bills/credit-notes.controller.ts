import { Controller, Get, Inject, Param, Post } from '@nestjs/common';
import type { CreditNoteView, ReprintView } from '@business-software/shared';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { UuidPipe } from '../http/uuid.pipe.js';
import { CreditNotesService } from './credit-notes.service.js';

/** Reading and printing a credit note (P1.16), for whoever may open its bill. */
@Controller('credit-notes')
export class CreditNotesController {
  constructor(@Inject(CreditNotesService) private readonly creditNotes: CreditNotesService) {}

  @Permission('billing.sell')
  @Get(':id')
  one(@CurrentCaller() caller: Caller, @Param('id', UuidPipe) id: string): Promise<CreditNoteView> {
    return this.creditNotes.one(caller, id);
  }

  /** A copy was printed again: logged, and answered with the moment for the "Reprint" line. */
  @Permission('billing.sell')
  @Post(':id/reprints')
  reprint(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<ReprintView> {
    return this.creditNotes.reprint(caller, id);
  }
}
