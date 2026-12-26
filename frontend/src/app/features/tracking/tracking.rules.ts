import { StatusStep, stepsAt } from '../../shared/status-steps/status-steps';

/** Dạng server trả về ở /tracking/:token (khoá null có thể có hoặc vắng). */
export interface TrackedOrder {
  company: { name: string; phone?: string | null; logo?: string | null };
  code: string; orderDate: string; neededByDate?: string | null; status: string;
  lines: { name: string; unit: string; quantity: number; received: number }[];
  /** Ngày xe rời kho của các chuyến đang chở đơn này. */
  onTheWay: string[];
  delivered: string[];
}

export interface TrackingState { title: string; tone: 'success' | 'warning' | 'muted' | 'danger'; steps: StatusStep[] }
const STEPS = ['Đã nhận đơn', 'Đang giao', 'Đã giao'];

/** Đơn đang ở đâu, nói theo cách khách hiểu: chỉ dựa vào chuyến đang chạy và số khách đã nhận, không lộ bước nội bộ. */
export function trackingState(o: TrackedOrder): TrackingState {
  if (o.status === 'HUY') return { title: 'Đơn đã huỷ', tone: 'danger', steps: stepsAt(STEPS, -1) };
  if (o.onTheWay.length) return { title: 'Đang giao hàng', tone: 'warning', steps: stepsAt(STEPS, 1) };
  if (o.lines.every((l) => l.received >= l.quantity)) return { title: 'Đã giao đủ', tone: 'success', steps: stepsAt(STEPS, 2, { finished: true }) };
  if (o.lines.some((l) => l.received > 0)) return { title: 'Đã giao một phần', tone: 'warning', steps: stepsAt(STEPS, 1, { hint: 'còn hàng chưa giao' }) };
  if (o.status === 'TRA_TOAN_BO') return { title: 'Hàng đã trả lại', tone: 'muted', steps: stepsAt(STEPS, -1) };
  return { title: 'Đang chuẩn bị hàng', tone: 'muted', steps: stepsAt(STEPS, 0) };
}
