import { Injectable, Logger, NotImplementedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { currentTenantCode } from '../platform/tenant.context.js';
import type { ParsedImage, StoredFile } from './image-data.js';

export type ImageFolder = 'products' | 'logo' | 'proofs';

/**
 * Cloudflare R2 (S3-compatible) for product photos and the logo, so they stay out of the database.
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET — the bucket and an API token with Object Read & Write
 *   R2_PUBLIC_URL — where the browser reads files (the bucket's custom domain, or its r2.dev address), no trailing slash
 * With any of them missing, `enabled` is false and the app keeps images as data: URLs, exactly as before.
 */
@Injectable()
export class StorageService {
  private readonly log = new Logger(StorageService.name);
  private client?: S3Client;

  get publicBase(): string {
    return (process.env.R2_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  }

  get enabled(): boolean {
    const e = process.env;
    return !!(e.R2_ACCOUNT_ID && e.R2_ACCESS_KEY_ID && e.R2_SECRET_ACCESS_KEY && e.R2_BUCKET && this.publicBase);
  }

  private s3(): S3Client {
    this.client ??= new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
    });
    return this.client;
  }

  /** Object key: one folder per doanh nghiệp, a random name (the address is the only secret a photo has). */
  keyFor(ext: string, tenant = currentTenantCode(), folder: ImageFolder = 'products'): string {
    return `${tenant ?? 'main'}/${folder}/${randomUUID()}.${ext}`;
  }

  /** Stores one checked image and returns the URL the browser reads it from. */
  async putImage(img: ParsedImage, tenant?: string, folder?: ImageFolder): Promise<string> {
    if (!this.enabled) throw new NotImplementedException('Chưa cấu hình kho lưu ảnh (Cloudflare R2)');
    const key = this.keyFor(img.ext, tenant ?? currentTenantCode(), folder);
    await this.s3().send(new PutObjectCommand({
      Bucket: process.env.R2_BUCKET, Key: key, Body: img.bytes, ContentType: img.mime, CacheControl: 'public, max-age=31536000, immutable',
    }));
    this.log.log(`Lưu ảnh ${key} (${img.bytes.length} byte)`);
    return `${this.publicBase}/${key}`;
  }

  /** Đã đọc rồi thì giữ lại: địa chỉ mỗi file là ngẫu nhiên và nội dung không đổi. Chỉ dùng cho logo nên không lớn. */
  private readonly dataUrls = new Map<string, string>();

  remember(url: string, dataUrl: string): void {
    if (this.dataUrls.size >= 200) this.dataUrls.clear();
    this.dataUrls.set(url, dataUrl);
  }

  /**
   * Một file trong kho ở dạng data: URL. Bản in, PDF và biểu tượng tab vẽ logo lên canvas, trình duyệt chặn việc đó với ảnh của tên miền khác,
   * nên máy chủ đọc hộ. Không đọc được thì trả lại chính địa chỉ đó: màn hình vẫn hiện logo.
   */
  async asDataUrl(url: string): Promise<string> {
    if (!this.enabled || !url.startsWith(`${this.publicBase}/`)) return url;
    const known = this.dataUrls.get(url);
    if (known) return known;
    try {
      const r = await this.s3().send(new GetObjectCommand({ Bucket: process.env.R2_BUCKET, Key: url.slice(this.publicBase.length + 1) }), { abortSignal: AbortSignal.timeout(8_000) });
      const dataUrl = `data:${r.ContentType ?? 'image/png'};base64,${Buffer.from(await r.Body!.transformToByteArray()).toString('base64')}`;
      this.remember(url, dataUrl);
      return dataUrl;
    } catch (e) {
      this.log.warn(`Không đọc được ${url}: ${(e as Error).message}`);
      return url;
    }
  }

  async list(prefix: string): Promise<StoredFile[]> {
    const out: StoredFile[] = [];
    let token: string | undefined;
    do {
      const r = await this.s3().send(new ListObjectsV2Command({ Bucket: process.env.R2_BUCKET, Prefix: prefix, ContinuationToken: token }));
      for (const o of r.Contents ?? []) if (o.Key) out.push({ key: o.Key, size: o.Size ?? 0, modified: o.LastModified ?? new Date() });
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out;
  }

  async remove(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const r = await this.s3().send(new DeleteObjectsCommand({ Bucket: process.env.R2_BUCKET, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
      if (r.Errors?.length) throw new Error(`${r.Errors.length} file không xoá được: ${r.Errors[0].Message}`);
    }
  }
}
