-- CreateIndex
CREATE INDEX "WarehouseVoucher_date_idx" ON "WarehouseVoucher"("date");

-- CreateIndex
CREATE INDEX "WarehouseVoucher_salesOrderId_idx" ON "WarehouseVoucher"("salesOrderId");

-- CreateIndex
CREATE INDEX "WarehouseVoucher_purchaseOrderId_idx" ON "WarehouseVoucher"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "WarehouseVoucher_productionOrderId_idx" ON "WarehouseVoucher"("productionOrderId");

-- CreateIndex
CREATE INDEX "WarehouseVoucher_deliveryTripId_idx" ON "WarehouseVoucher"("deliveryTripId");

-- CreateIndex
CREATE INDEX "WarehouseVoucherLine_voucherId_idx" ON "WarehouseVoucherLine"("voucherId");

-- CreateIndex
CREATE INDEX "WarehouseVoucherLine_productId_idx" ON "WarehouseVoucherLine"("productId");

-- CreateIndex
CREATE INDEX "ProductionOrder_sourceOrderId_idx" ON "ProductionOrder"("sourceOrderId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_supplierId_idx" ON "PurchaseOrder"("supplierId");

-- CreateIndex
CREATE INDEX "PurchaseOrderLine_orderId_idx" ON "PurchaseOrderLine"("orderId");

-- CreateIndex
CREATE INDEX "PurchaseReturnLine_returnId_idx" ON "PurchaseReturnLine"("returnId");

-- CreateIndex
CREATE INDEX "SalesOrder_customerId_idx" ON "SalesOrder"("customerId");

-- CreateIndex
CREATE INDEX "SalesOrder_orderDate_idx" ON "SalesOrder"("orderDate");

-- CreateIndex
CREATE INDEX "SalesOrderDelivery_date_idx" ON "SalesOrderDelivery"("date");

-- CreateIndex
CREATE INDEX "SalesOrderDeliveryLine_orderLineId_idx" ON "SalesOrderDeliveryLine"("orderLineId");

-- CreateIndex
CREATE INDEX "SalesOrderLine_orderId_idx" ON "SalesOrderLine"("orderId");

-- CreateIndex
CREATE INDEX "SalesOrderLine_productId_idx" ON "SalesOrderLine"("productId");

-- CreateIndex
CREATE INDEX "DeliveryTripOrder_orderId_idx" ON "DeliveryTripOrder"("orderId");

-- CreateIndex
CREATE INDEX "CashVoucher_date_idx" ON "CashVoucher"("date");

-- CreateIndex
CREATE INDEX "CashVoucher_customerId_idx" ON "CashVoucher"("customerId");

-- CreateIndex
CREATE INDEX "CashVoucher_supplierId_idx" ON "CashVoucher"("supplierId");

-- CreateIndex
CREATE INDEX "CashAllocation_voucherId_idx" ON "CashAllocation"("voucherId");

-- CreateIndex
CREATE INDEX "CashAllocation_ref_idx" ON "CashAllocation"("ref");

-- CreateIndex
CREATE INDEX "SalesReturnLine_returnId_idx" ON "SalesReturnLine"("returnId");

