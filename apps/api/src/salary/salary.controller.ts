// Salary months, advances and payments (P2.4 design section 6; Module 05 #16–#27; ADR 0054).
// Whose salary a caller may touch is the service's to say (`rules.ts`).
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import {
  advanceWriteOffSchema,
  finalizeMonthSchema,
  recoveryPlanSchema,
  salaryAdjustmentSchema,
  salaryMoneySchema,
  salaryMonthQuerySchema,
  salaryReversalSchema,
  type AdvanceWriteOffInput,
  type FinalizeMonthInput,
  type RecoveryPlan,
  type SalaryAdjustmentInput,
  type SalaryAdjustmentView,
  type SalaryEntryView,
  type SalaryMoneyInput,
  type SalaryMonthQuery,
  type SalaryMonthView,
  type SalaryPersonView,
  type SalaryReversalInput,
  type SalarySlip,
} from '@business-software/shared';
import { answer } from '../auth/session.controller.js';
import { MonthPipe } from '../http/month.pipe.js';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { UuidPipe } from '../http/uuid.pipe.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { SalaryService } from './salary.service.js';

@Controller('salary')
export class SalaryController {
  constructor(@Inject(SalaryService) private readonly salary: SalaryService) {}

  /** Everyone's slip for a month: worked out now, or as it was finalized. */
  @Permission('salary.view')
  @Get('months/:month')
  month(
    @CurrentCaller() caller: Caller,
    @Param('month', MonthPipe) month: string,
    @Query(new ZodBodyPipe(salaryMonthQuerySchema)) query: SalaryMonthQuery,
  ): Promise<SalaryMonthView> {
    return this.salary.month(caller, month, query);
  }

  /** Balances, finalized slips and the ledger. Always your own; anyone else's needs `salary.view`. */
  @Permission('session.own')
  @Get('people/:id')
  person(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<SalaryPersonView> {
    return this.salary.person(caller, id);
  }

  @Permission('salary.set')
  @Post('people/:id/adjustments')
  addAdjustment(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(salaryAdjustmentSchema)) body: SalaryAdjustmentInput,
  ): Promise<SalaryAdjustmentView> {
    return this.salary.addAdjustment(caller, id, body);
  }

  @Permission('salary.set')
  @Post('adjustments/:id/remove')
  @HttpCode(204)
  removeAdjustment(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<void> {
    return this.salary.removeAdjustment(caller, id);
  }

  @Permission('salary.pay')
  @Post('people/:id/months/:month/finalize')
  finalize(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Param('month', MonthPipe) month: string,
    @Body(new ZodBodyPipe(finalizeMonthSchema)) body: FinalizeMonthInput,
  ): Promise<SalarySlip> {
    return this.salary.finalize(caller, id, month, body);
  }

  @Permission('salary.pay')
  @Post('people/:id/payments')
  pay(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(salaryMoneySchema)) body: SalaryMoneyInput,
  ): Promise<SalaryEntryView> {
    return this.salary.moveMoney(caller, id, 'salary_paid', body);
  }

  @Permission('salary.advance')
  @Post('people/:id/advances')
  giveAdvance(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(salaryMoneySchema)) body: SalaryMoneyInput,
  ): Promise<SalaryEntryView> {
    return this.salary.moveMoney(caller, id, 'advance_given', body);
  }

  @Permission('salary.advance')
  @Post('people/:id/repayments')
  repayAdvance(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(salaryMoneySchema)) body: SalaryMoneyInput,
  ): Promise<SalaryEntryView> {
    return this.salary.moveMoney(caller, id, 'advance_repaid', body);
  }

  /** Owner only: `staff.manage` is a switch no staff login can hold (`05` #21). */
  @Permission('staff.manage')
  @Put('people/:id/recovery')
  setRecovery(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(recoveryPlanSchema)) body: RecoveryPlan,
  ): Promise<RecoveryPlan> {
    return this.salary.setRecovery(caller, id, body);
  }

  /** Owner only, with their password and a reason (`05` #4). */
  @Permission('staff.manage')
  @Post('people/:id/write-off')
  writeOff(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(advanceWriteOffSchema)) body: AdvanceWriteOffInput,
  ): Promise<SalaryEntryView> {
    return answer(() => this.salary.writeOff(caller, id, body));
  }

  /** Owner only, with their password and a reason: a payment or an advance typed by mistake. */
  @Permission('staff.manage')
  @Post('entries/:id/reverse')
  reverse(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodBodyPipe(salaryReversalSchema)) body: SalaryReversalInput,
  ): Promise<SalaryEntryView> {
    return answer(() => this.salary.reverse(caller, id, body));
  }
}
