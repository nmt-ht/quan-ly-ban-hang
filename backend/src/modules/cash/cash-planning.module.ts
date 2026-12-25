import { Module } from '@nestjs/common';
import { PurchasingModule } from '../purchasing/purchasing.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { CashForecastController, CashForecastService } from './cash-forecast.js';
import { CollectionPlansController, CollectionPlansService } from './collection-plans.js';

/** Dự báo dòng tiền và kế hoạch thu nợ — đọc công nợ của mua hàng và bán hàng, không lập chứng từ. */
@Module({
  imports: [SalesModule, PurchasingModule],
  controllers: [CashForecastController, CollectionPlansController],
  providers: [CashForecastService, CollectionPlansService],
})
export class CashPlanningModule {}
