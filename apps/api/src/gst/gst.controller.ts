import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  gstExportQuerySchema,
  type GstExportQuery,
  type GstSummaryView,
} from '@business-software/shared';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { GstService } from './gst.service.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * The GST summary for the accountant (P1.17; `02` #18). It shows every sale, business customer and
 * purchase cost, so it is the owner's alone: no staff login can hold `settings.manage`.
 */
@Controller('gst')
export class GstController {
  constructor(@Inject(GstService) private readonly gst: GstService) {}

  @Permission('settings.manage')
  @Get('summary')
  summary(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(gstExportQuerySchema)) query: GstExportQuery,
  ): Promise<GstSummaryView> {
    return this.gst.summary(caller, query);
  }

  /** A POST, because each download is written in the entry log. */
  @Permission('settings.manage')
  @Post('export')
  @HttpCode(200)
  async export(
    @CurrentCaller() caller: Caller,
    @Body(new ZodBodyPipe(gstExportQuerySchema)) query: GstExportQuery,
  ): Promise<StreamableFile> {
    const { name, content } = await this.gst.export(caller, query);
    return new StreamableFile(content, {
      type: XLSX,
      disposition: `attachment; filename="${name}"`,
    });
  }
}
