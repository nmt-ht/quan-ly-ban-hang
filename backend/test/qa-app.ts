// Khung cho bài e2e chạy trên database riêng: tạo lại database, seed, mở ứng dụng, đăng nhập. Mỗi file một tên database nên chạy song song được.
import 'dotenv/config';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { createDatabase } from '../src/platform/platform-db.service.js';
import { withDatabase } from '../src/platform/secret-box.js';
import { errorTail, migrateDeploy, runScript } from '../src/platform/tenant-commands.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const PASSWORD = 'QaMatKhau2026';

export async function openQaApp(db: string) {
  const mainUrl = process.env.DATABASE_URL!;
  const url = withDatabase(mainUrl, db);
  const c = new pg.Client({ connectionString: mainUrl });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
  await c.end();
  await createDatabase(mainUrl, db);
  const steps = [
    () => migrateDeploy(url),
    () => runScript('prisma/seed.ts', { DATABASE_URL: url, SEED_ADMIN_PASSWORD: PASSWORD }),
    () => runScript('prisma/seed-demo.ts', { DATABASE_URL: url, DEMO_USER_PASSWORD: PASSWORD, SEED_DEMO: 'true', NODE_ENV: 'test' }),
  ];
  for (const step of steps) {
    const r = await step();
    if (!r.ok) throw new Error(errorTail(r.output));
  }
  process.env.DATABASE_URL = url;
  delete process.env.PLATFORM_DATABASE_URL;
  const app: INestApplication = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.setGlobalPrefix('api');
  await app.init();
  const api = () => request(app.getHttpServer());
  const as = async (email: string) => {
    const token = (await api().post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)).body.accessToken as string;
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    return {
      get: (u: string) => auth(api().get(u)), del: (u: string) => auth(api().delete(u)),
      post: (u: string, body: object = {}) => auth(api().post(u)).send(body), put: (u: string, body: object = {}) => auth(api().put(u)).send(body), patch: (u: string, body: object = {}) => auth(api().patch(u)).send(body),
    };
  };
  const prisma = app.get(PrismaService);
  return {
    app, prisma, as, manager: await as('quan.ly@ninhtrang.local'), sale: await as('sale1@ninhtrang.local'),
    /** Phát sinh Nợ − Có của một TK trong khoảng ngày. */
    net: async (code: string, from: string, to: string) => {
      const s = await prisma.journalLine.aggregate({ where: { accountCode: code, entry: { date: { gte: new Date(from), lte: new Date(to) } } }, _sum: { debit: true, credit: true } });
      return (s._sum.debit?.toNumber() ?? 0) - (s._sum.credit?.toNumber() ?? 0);
    },
    close: async () => {
      await app.close();
      process.env.DATABASE_URL = mainUrl;
    },
  };
}
export type QaApp = Awaited<ReturnType<typeof openQaApp>>;
