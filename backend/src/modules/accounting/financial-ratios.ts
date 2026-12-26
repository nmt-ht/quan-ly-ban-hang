import { BadRequestException, Controller, Get, Injectable, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../auth/permissions.guard.js';
import { RequirePermissions } from '../../auth/permissions.decorator.js';
import { daysBetween } from './loan.rules.js';
import { RatioInput, buildRatios } from './ratios.rules.js';
import type { StatementLine } from './statements.rules.js';
import { StatementsService, yearBefore } from './statements.js';

const byCode = (lines: StatementLine[], key: 'amount' | 'prior') => Object.fromEntries(lines.map((l) => [l.code, l[key] ?? 0]));

/** Phân tích tài chính: chỉ số từ đầu năm đến một ngày, kèm cùng kỳ năm trước. Số lấy nguyên từ B01b-DNN và B02-DNN. */
@Injectable()
export class FinancialRatiosService {
  constructor(private readonly statements: StatementsService) {}

  async analyse(date: string | undefined) {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('Chọn ngày phân tích.');
    const from = `${date.slice(0, 4)}-01-01`, priorDate = yearBefore(date), priorFrom = yearBefore(from);
    const [now, before, income] = await Promise.all([this.statements.financialPosition(date), this.statements.financialPosition(priorDate), this.statements.incomeStatement(from, date)]);
    const input = (p: typeof now, key: 'amount' | 'prior', start: string, end: string): RatioInput =>
      ({ closing: byCode(p.lines, 'amount'), opening: byCode(p.lines, 'prior'), income: byCode(income.lines, key), days: daysBetween(start, end) + 1 });
    const current = input(now, 'amount', from, date), prior = input(before, 'prior', priorFrom, priorDate);
    const figure = (label: string, of: (i: RatioInput) => number) => ({ label, value: of(current), prior: of(prior) });
    return {
      date, from, priorDate, priorFrom, balanced: now.balanced, unmapped: [...now.unmapped, ...income.unmapped],
      figures: [
        figure('Doanh thu thuần', (i) => i.income['10']), figure('Lợi nhuận gộp', (i) => i.income['20']), figure('Lợi nhuận sau thuế', (i) => i.income['60']),
        figure('Tổng tài sản', (i) => i.closing['300']), figure('Nợ phải trả', (i) => i.closing['400']), figure('Vốn chủ sở hữu', (i) => i.closing['500']),
      ],
      ratios: buildRatios(current, prior),
    };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('accounting/financial-ratios')
export class FinancialRatiosController {
  constructor(private readonly svc: FinancialRatiosService) {}

  @RequirePermissions('accounting.view')
  @Get()
  analyse(@Query('date') date?: string) {
    return this.svc.analyse(date?.trim());
  }
}
