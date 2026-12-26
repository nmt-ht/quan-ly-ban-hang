// Một hoá đơn đầu vào chỉ kê khai một lần (khấu trừ thuế hai lần là sai tờ khai). Hoá đơn vào phần mềm bằng ba đường: lần nhận hàng,
// hoá đơn mua hàng HM…, quyết toán tạm ứng TU…. Cùng NCC thì nhận hàng và HM… dùng chung số được (một hoá đơn phủ nhiều lần nhận);
// giữa tạm ứng và hai đường kia thì không.
import { Prisma } from '@prisma/client';

export interface InvoiceKey { series: string | null; no: string }
export interface Seller { name: string | null; taxCode: string | null }
type Tx = Prisma.TransactionClient;

const same = (value: string) => ({ equals: value, mode: 'insensitive' as const });
const invoiceOf = (i: InvoiceKey) => ({ invoiceNo: same(i.no), invoiceSeries: i.series ? same(i.series) : null });

/** Mã tạm ứng đang giữ hoá đơn này; null khi chưa có. Người bán so theo mã số thuế, dòng thiếu mã số thuế thì so theo tên. */
export async function advanceHolding(tx: Tx, invoice: InvoiceKey, seller: Seller): Promise<string | null> {
  const { name, taxCode } = seller;
  const who: Prisma.AdvanceSettlementLineWhereInput[] = [
    ...(taxCode ? [{ sellerTaxCode: taxCode }] : []),
    ...(name ? [{ sellerName: same(name), ...(taxCode ? { sellerTaxCode: null } : {}) }] : []),
  ];
  const line = await tx.advanceSettlementLine.findFirst({
    where: { ...invoiceOf(invoice), OR: who, settlement: { isCancelled: false } }, select: { settlement: { select: { advance: { select: { code: true } } } } },
  });
  return line?.settlement.advance.code ?? null;
}

/** Mã hoá đơn mua hoặc đơn nhập đang giữ hoá đơn này; null khi chưa có. */
export async function purchaseHolding(tx: Tx, invoice: InvoiceKey, seller: Seller): Promise<string | null> {
  const { name, taxCode } = seller;
  const supplier: Prisma.SupplierWhereInput = {
    OR: [
      ...(taxCode ? [{ taxCode }] : []),
      ...(name ? [{ name: same(name), ...(taxCode ? { OR: [{ taxCode: null }, { taxCode: '' }] } : {}) }] : []),
    ],
  };
  const bill = await tx.purchaseBill.findFirst({ where: { ...invoiceOf(invoice), isCancelled: false, isImport: false, supplier }, select: { code: true } });
  if (bill) return bill.code;
  const receipt = await tx.purchaseOrderReceipt.findFirst({ where: { ...invoiceOf(invoice), order: { supplier } }, select: { order: { select: { code: true } } } });
  return receipt?.order.code ?? null;
}
