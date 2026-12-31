import { round4 } from './sales-order.rules.js';

/** Một công đoạn của lệnh với số đã ghi. */
export interface StepTotals {
  days: number;
  done: number; // đạt, chuyển được sang công đoạn sau
  scrap: number;
}

export interface StepFlow {
  /** Số đang nằm chờ công đoạn này làm. Âm = ghi quá số nhận được. */
  waiting: number;
  dueDate: string | null;
}

const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Dòng chảy qua các công đoạn: mỗi công đoạn chỉ làm trên số công đoạn trước đã đạt. Công đoạn đầu nhận số lượng của lệnh, cộng số hỏng ở
 * mọi công đoạn vì phần hỏng phải làm bù từ đầu. Hạn = ngày bắt đầu cộng dồn số ngày; chưa khai ngày nào thì không có hạn.
 */
export function stepFlow(orderQuantity: number, steps: StepTotals[], startDate: string | null): StepFlow[] {
  const scrapped = steps.reduce((s, x) => s + x.scrap, 0);
  let days = 0;
  return steps.map((x, i) => {
    const incoming = i ? steps[i - 1].done : orderQuantity + scrapped;
    days += x.days;
    return { waiting: round4(incoming - x.done - x.scrap), dueDate: startDate && days ? addDays(startDate, days) : null };
  });
}

/**
 * Vị trí công đoạn đầu tiên ghi quá số nhận được; −1 khi mọi công đoạn đều khớp. Trần của công đoạn đầu chỉ xét khi ghi thêm vào chính nó:
 * xoá một dòng hỏng sau khi đã làm bù làm nó dư ra, và dòng ghi sai vẫn phải xoá được.
 */
export const overflowAt = (flow: Pick<StepFlow, 'waiting'>[], checkFirst: boolean): number => flow.findIndex((f, i) => (i > 0 || checkFirst) && f.waiting < 0);
