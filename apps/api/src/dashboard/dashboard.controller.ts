import { Body, Controller, Get, Inject, Put, Query } from '@nestjs/common';
import {
  dashboardLayoutSchema,
  dashboardQuerySchema,
  WIDGET_PERMISSIONS,
  type AttendanceWidget,
  type BranchesWidget,
  type DashboardLayout,
  type DashboardQuery,
  type MySalesWidget,
  type PaymentsWidget,
  type ProfitWidget,
  type SalaryWidget,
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
 * The dashboard (P2.9, P2.10; Module 08): one route for each widget, so a widget that fails shows
 * its own error and the others keep working (#16). A staff login opens a widget only with every
 * permission it needs (#10, #11), and always for the branch it is logged in at. Choosing which
 * widgets show is the owner's alone (#12): no staff login can hold `settings.manage`.
 */
@Controller('dashboard')
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Permission(...WIDGET_PERMISSIONS.sales)
  @Get('sales')
  sales(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<SalesWidget> {
    return this.dashboard.sales(caller, query);
  }

  @Permission(...WIDGET_PERMISSIONS.profit)
  @Get('profit')
  profit(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<ProfitWidget> {
    return this.dashboard.profit(caller, query);
  }

  @Permission(...WIDGET_PERMISSIONS.branches)
  @Get('branches')
  branches(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<BranchesWidget> {
    return this.dashboard.branches(caller, query);
  }

  /** The caller's own bills today (#10): own sales need the sell permission (#11). */
  @Permission('billing.sell')
  @Get('my-sales')
  mySales(@CurrentCaller() caller: Caller): Promise<MySalesWidget> {
    return this.dashboard.mySales(caller);
  }

  @Permission(...WIDGET_PERMISSIONS.payments)
  @Get('payments')
  payments(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<PaymentsWidget> {
    return this.dashboard.payments(caller, query);
  }

  @Permission(...WIDGET_PERMISSIONS.udhaar)
  @Get('udhaar')
  udhaar(@CurrentCaller() caller: Caller): Promise<UdhaarWidget> {
    return this.dashboard.udhaar(caller);
  }

  @Permission(...WIDGET_PERMISSIONS.stock)
  @Get('stock')
  stock(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<StockWidget> {
    return this.dashboard.stock(caller, query);
  }

  @Permission(...WIDGET_PERMISSIONS.attendance)
  @Get('attendance')
  attendance(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<AttendanceWidget> {
    return this.dashboard.attendance(caller, query);
  }

  @Permission(...WIDGET_PERMISSIONS.salary)
  @Get('salary')
  salary(
    @CurrentCaller() caller: Caller,
    @Query(new ZodBodyPipe(dashboardQuerySchema)) query: DashboardQuery,
  ): Promise<SalaryWidget> {
    return this.dashboard.salary(caller, query);
  }

  @Permission(...WIDGET_PERMISSIONS.top_items)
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
