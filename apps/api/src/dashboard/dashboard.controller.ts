import { Body, Controller, Get, Inject, Put, Query } from '@nestjs/common';
import {
  dashboardLayoutSchema,
  dashboardQuerySchema,
  type AttendanceWidget,
  type DashboardLayout,
  type DashboardQuery,
  type PaymentsWidget,
  type ProfitWidget,
  type SalesWidget,
  type StockWidget,
  type TopItemsWidget,
  type UdhaarWidget,
} from '@business-software/shared';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { DashboardService } from './dashboard.service.js';

/**
 * The owner's dashboard (P2.9, Module 08): one route for each widget, so a widget that fails
 * shows its own error and the others keep working (#16). `settings.manage` is a switch no staff
 * login can hold, so these are the owner's alone; the staff dashboard is P2.10.
 */
@Controller('dashboard/owner')
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Permission('settings.manage')
  @Get('sales')
  sales(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<SalesWidget> {
    return this.dashboard.sales(caller, query);
  }

  @Permission('settings.manage')
  @Get('profit')
  profit(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<ProfitWidget> {
    return this.dashboard.profit(caller, query);
  }

  @Permission('settings.manage')
  @Get('payments')
  payments(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<PaymentsWidget> {
    return this.dashboard.payments(caller, query);
  }

  @Permission('settings.manage')
  @Get('udhaar')
  udhaar(@CurrentCaller() caller: Caller): Promise<UdhaarWidget> {
    return this.dashboard.udhaar(caller);
  }

  @Permission('settings.manage')
  @Get('stock')
  stock(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<StockWidget> {
    return this.dashboard.stock(caller, query);
  }

  @Permission('settings.manage')
  @Get('attendance')
  attendance(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<AttendanceWidget> {
    return this.dashboard.attendance(caller, query);
  }

  @Permission('settings.manage')
  @Get('top-items')
  topItems(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<TopItemsWidget> {
    return this.dashboard.topItems(caller, query);
  }

  /** The widgets this person hid (08 #12). */
  @Permission('settings.manage')
  @Get('layout')
  layout(@CurrentCaller() caller: Caller): Promise<DashboardLayout> {
    return this.dashboard.layout(caller);
  }

  @Permission('settings.manage')
  @Put('layout')
  saveLayout(
    @CurrentCaller() caller: Caller,
    @Body(new ZodBodyPipe(dashboardLayoutSchema)) body: DashboardLayout,
  ): Promise<DashboardLayout> {
    return this.dashboard.saveLayout(caller, body);
  }
}
