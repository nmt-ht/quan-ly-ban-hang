import { Module } from '@nestjs/common';
import { CashVouchersModule } from './cash-vouchers.module.js';
import { CashTransfersController, CashTransfersService } from './cash-transfers.js';
import { CashCountsController, CashCountsService } from './cash-counts.js';
import { AdvancesController, AdvancesService } from './advances.js';
import { AssetDisposalsController, AssetDisposalsService } from './asset-disposals.js';
import { AccountingModule } from '../accounting/accounting.module.js';
import { BankReconciliationController, BankReconciliationService } from './bank-reconciliation.js';

/** Chuyển tiền nội bộ, kiểm kê quỹ, tạm ứng, thanh lý tài sản và đối chiếu sao kê ngân hàng — dựng trên phiếu thu chi của CashVouchersModule. */
@Module({
  imports: [CashVouchersModule, AccountingModule],
  controllers: [CashTransfersController, CashCountsController, BankReconciliationController, AdvancesController, AssetDisposalsController],
  providers: [CashTransfersService, CashCountsService, BankReconciliationService, AdvancesService, AssetDisposalsService],
})
export class CashOpsModule {}
