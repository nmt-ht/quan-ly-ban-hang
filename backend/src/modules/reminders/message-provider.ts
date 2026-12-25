// Gửi SMS thương hiệu và tin Zalo (ZNS) qua eSMS. Trường gửi đi theo tài liệu developers.esms.vn: SendMultipleMessage_V4_post_json, SendZaloMessage_V5_post.

export interface ProviderAccount { apiKey: string; secretKey: string; sandbox: boolean }
export type OutMessage =
  | { channel: 'SMS'; phone: string; requestId: string; brandname: string; content: string }
  | { channel: 'ZALO'; phone: string; requestId: string; oaId: string; templateId: string; params: { key: string; value: string }[] };
export type SendResult = { ok: true; id: string | null } | { ok: false; error: string; /** Không biết tin đã đi hay chưa: đừng gửi lại trong ngày. */ unsure?: boolean };

const base = () => (process.env.ESMS_URL?.trim() || 'https://rest.esms.vn/MainService.svc/json').replace(/\/+$/, '');

const REASON: Record<string, string> = {
  '101': 'Sai API Key hoặc Secret Key.', '104': 'Brandname chưa đăng ký hoặc đã bị khoá.', '124': 'Tin này đã được gửi trước đó.',
  '146': 'Nội dung không khớp mẫu tin đã đăng ký với nhà mạng.', '789': 'Mẫu Zalo chưa được cấu hình cho tài khoản này.',
};

export function requestOf(a: ProviderAccount, m: OutMessage): { path: string; body: Record<string, unknown> } {
  const common = { ApiKey: a.apiKey, SecretKey: a.secretKey, Phone: m.phone, RequestId: m.requestId, Sandbox: a.sandbox ? '1' : '0' };
  return m.channel === 'SMS'
    ? { path: 'SendMultipleMessage_V4_post_json/', body: { ...common, Content: m.content, Brandname: m.brandname, SmsType: '2', IsUnicode: '0' } }
    : { path: 'SendZaloMessage_V5_post/', body: { ...common, OAID: m.oaId, TempID: m.templateId, TempData: m.params, SendingMode: '1' } };
}

/** `ok` = nhà cung cấp đã nhận yêu cầu; tin tới máy khách hay chưa thì xem ở trang của họ. */
export async function sendMessage(a: ProviderAccount, m: OutMessage): Promise<SendResult> {
  const { path, body } = requestOf(a, m);
  try {
    const res = await fetch(`${base()}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000), redirect: 'error' });
    const r = (await res.json().catch(() => null)) as { CodeResult?: string | number; SMSID?: string; ErrorMessage?: string } | null;
    const code = String(r?.CodeResult ?? '');
    if (res.ok && code === '100') return { ok: true, id: r?.SMSID ?? null };
    return { ok: false, error: REASON[code] ?? (r?.ErrorMessage ? `${r.ErrorMessage}${code ? ` (mã ${code})` : ''}` : `Nhà cung cấp trả lời ${res.status}${code ? `, mã ${code}` : ''}.`).slice(0, 300) };
  } catch (e) {
    return (e as Error)?.name === 'TimeoutError'
      ? { ok: false, error: 'Nhà cung cấp không trả lời trong 20 giây; tin có thể đã được gửi.', unsure: true }
      : { ok: false, error: 'Không kết nối được nhà cung cấp tin nhắn.' };
  }
}
