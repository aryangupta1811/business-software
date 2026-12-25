import type { ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  statementPeriodSchema,
  type DocumentRequestView,
  type StatementPeriod,
} from '@business-software/shared';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { UuidPipe } from '../http/uuid.pipe.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { DocumentsService, type DocumentFile } from './documents.service.js';

/**
 * PDFs (P1.15 PR 2; `02` #30, `03` #14, `05` #24; ADR 0055), each with the permission of the page it is on.
 * Asking is a POST, because each time is written in the entry log; it answers `{ id, status }` at
 * once. The file is at `/<id>` below it: `200` with the PDF, `202 { status: 'waiting' }` while the
 * worker makes it, `409 document_failed` when it couldn't.
 */
@Controller()
export class DocumentsController {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  @Permission('billing.sell')
  @Post('bills/:id/pdf')
  @HttpCode(200)
  bill(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<DocumentRequestView> {
    return this.documents.bill(caller, id);
  }

  @Permission('billing.sell')
  @Get('bills/:id/pdf/:documentId')
  async billFile(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Param('documentId', UuidPipe) documentId: string,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return answerFile(response, await this.documents.billFile(caller, id, documentId));
  }

  @Permission('billing.sell')
  @Post('credit-notes/:id/pdf')
  @HttpCode(200)
  creditNote(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<DocumentRequestView> {
    return this.documents.creditNote(caller, id);
  }

  @Permission('billing.sell')
  @Get('credit-notes/:id/pdf/:documentId')
  async creditNoteFile(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Param('documentId', UuidPipe) documentId: string,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return answerFile(response, await this.documents.creditNoteFile(caller, id, documentId));
  }

  @Permission('customers.view')
  @Post('udhaar/customers/:id/statement')
  @HttpCode(200)
  statement(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(statementPeriodSchema)) period: StatementPeriod,
  ): Promise<DocumentRequestView> {
    return this.documents.statement(caller, id, period);
  }

  @Permission('customers.view')
  @Get('udhaar/customers/:id/statement/:documentId')
  async statementFile(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Param('documentId', UuidPipe) documentId: string,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return answerFile(response, await this.documents.statementFile(caller, id, documentId));
  }

  /** A finalized month's slip. Always your own; anyone else's needs `salary.view` (`05` #25). */
  @Permission('session.own')
  @Post('salary/slips/:id/pdf')
  @HttpCode(200)
  salarySlip(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<DocumentRequestView> {
    return this.documents.salarySlip(caller, id);
  }

  @Permission('session.own')
  @Get('salary/slips/:id/pdf/:documentId')
  async salarySlipFile(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Param('documentId', UuidPipe) documentId: string,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return answerFile(response, await this.documents.salarySlipFile(caller, id, documentId));
  }
}

function answerFile(response: ServerResponse, { status, fileName, pdf }: DocumentFile) {
  if (pdf === null) {
    response.statusCode = HttpStatus.ACCEPTED;
    return { status };
  }
  return new StreamableFile(pdf, {
    type: 'application/pdf',
    disposition: `attachment; filename="${fileName}"`,
  });
}
