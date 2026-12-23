// The business plan workbook: the same bytes out as in, owner and finance only, and one company never sees another's.
import path from 'node:path';
import dotenv from 'dotenv';
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
process.env.CF13_QUIET = '1';
process.env.CF13_RATE = 'off';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { PrismaClient } from '@prisma/client';
import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/app';

let app: INestApplication, base = '', tenantX = '';
const asApp = new PrismaClient({ datasourceUrl: process.env.DATABASE_APP_URL }), run = 'w' + Date.now().toString(36), PW = 'test-correct-horse-1';
class Client {
  cookie = '';
  async call(method: string, url: string, body?: unknown, type = 'application/json', csrf = true) {
    const r = await fetch(base + url, { method, headers: { 'content-type': type, ...(csrf ? { 'x-cf13': '1' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) }, body: body === undefined ? undefined : body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) this.cookie = set.split(';')[0];
    const raw = new Uint8Array(await r.arrayBuffer()), json = (r.headers.get('content-type') || '').includes('json');
    return { status: r.status, headers: r.headers, raw, body: json ? JSON.parse(new TextDecoder().decode(raw)) : null } as { status: number; headers: Headers; raw: Uint8Array; body: any };
  }
  send(file: Uint8Array, name = 'Plan – خطة.xlsx', type = 'application/octet-stream') { return this.call('POST', '/api/workbooks?name=' + encodeURIComponent(name), file, type); }
}
const O = new Client(), FIN = new Client(), VIEW = new Client(), HR = new Client(), X = new Client(), NOBODY = new Client();
const xlsx = (more: Record<string, Uint8Array> = {}) => zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'xl/workbook.xml': strToU8('<workbook/>'), 'xl/worksheets/sheet1.xml': strToU8('<worksheet/>'), 'xl/media/image1.png': new Uint8Array(randomBytes(2000)), ...more });

before(async () => {
  app = await createApp(); await app.listen(0, '127.0.0.1'); base = 'http://127.0.0.1:' + (app.getHttpServer().address() as any).port;
  for (const [c, who] of [[O, 'o'], [X, 'x']] as const) { const r = await c.call('POST', '/api/auth/signup', { company: `Book ${who} ${run}`, name: 'Owner', email: `test-${who}-${run}@example.com`, password: PW, template: 'generic' }); assert.equal(r.status, 201, JSON.stringify(r.body)); if (who === 'x') tenantX = r.body.tenant.id; }
  for (const [c, role, department] of [[FIN, 'finance', undefined], [VIEW, 'viewer', undefined], [HR, 'contributor', 'hr']] as const) {
    const inv = await O.call('POST', '/api/members/invites', { email: `test-${role}-${run}@example.com`, role, department }); assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal((await c.call('POST', '/api/auth/invite/accept', { token: inv.body.token, name: role, password: PW })).status, 201);
  }
});
after(async () => { await app.close(); await asApp.$disconnect(); });

test('the file comes back byte for byte, under its own name, and a new upload is a new version', async () => {
  const a = xlsx(); let r = await O.send(a); assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.workbook.version, 1); assert.equal(r.body.workbook.sheets, 1);
  const id = r.body.workbook.id, sha = createHash('sha256').update(a).digest('hex'); assert.equal(r.body.workbook.sha256, sha); assert.equal(r.body.workbook.data, undefined, 'the reply never carries the bytes');
  r = await FIN.call('GET', `/api/workbooks/${id}/file?save=1`); assert.equal(r.status, 200); assert.ok(Buffer.from(r.raw).equals(Buffer.from(a)), 'identical bytes');
  assert.equal(r.headers.get('x-workbook-sha256'), sha); assert.match(r.headers.get('content-disposition')!, /filename\*=UTF-8''Plan%20%E2%80%93%20/); assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.equal((await O.send(a)).body.error, 'same_file');
  r = await FIN.send(xlsx()); assert.equal(r.body.workbook.version, 2);
  r = await O.call('GET', '/api/workbooks'); assert.deepEqual(r.body.workbooks.map((w: any) => w.version), [2, 1]); assert.equal(r.body.workbooks[0].by, 'finance'); assert.equal(r.body.workbooks[0].data, undefined);
  const log = (await O.call('GET', '/api/audit')).body, text = JSON.stringify(log); assert.ok(text.includes('workbook_uploaded') && text.includes('workbook_exported'));
});

test('a change made in the app is one more version with its note, and never lands on top of someone else\'s', async () => {
  const url = (after: number, note: string) => `/api/workbooks?name=${encodeURIComponent('Plan – خطة.xlsx')}&after=${after}&note=${encodeURIComponent(note)}`;
  let r = await FIN.call('POST', url(1, 'Tariff: B'), xlsx(), 'application/octet-stream'); assert.equal(r.status, 409); assert.equal(r.body.error, 'newer_version');
  r = await FIN.call('POST', url(2, 'Tariff: A → B'), xlsx(), 'application/octet-stream'); assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.workbook.version, 3); assert.equal(r.body.workbook.note, 'Tariff: A → B');
  assert.equal((await O.call('GET', '/api/workbooks')).body.workbooks[0].note, 'Tariff: A → B'); assert.ok(JSON.stringify((await O.call('GET', '/api/audit')).body).includes('workbook_edited'));
  assert.equal((await FIN.call('POST', url(3, 'x'.repeat(601)), xlsx(), 'application/octet-stream')).status, 400);
});

test('the first version and the newest ten are kept', async () => {
  for (let i = 0; i < 9; i++) assert.equal((await O.send(xlsx())).status, 201);
  const v = (await O.call('GET', '/api/workbooks')).body.workbooks.map((w: any) => w.version); assert.deepEqual(v, [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 1]);
});

test('what is not a plain .xlsx, or is too large, is refused', async () => {
  assert.equal((await O.send(strToU8('not a workbook '.repeat(50)))).body.error, 'not_xlsx'); assert.equal((await O.send(xlsx(), 'plan.xlsm')).body.error, 'not_xlsx'); assert.equal((await O.send(new Uint8Array(0))).body.error, 'not_xlsx');
  assert.equal((await O.send(xlsx({ 'xl/vbaProject.bin': strToU8('x') }))).body.error, 'has_macros');
  assert.equal((await O.send(xlsx(), 'p.xlsx', 'text/plain')).body.error, 'not_xlsx');
  const big = await O.send(new Uint8Array(8 * 1024 * 1024 + 1)).catch(() => null); if (big) assert.equal(big.status, 413);
  assert.equal((await O.call('POST', '/api/workbooks?name=a.xlsx', xlsx(), 'application/octet-stream', false)).status, 403, 'a cross-site form cannot upload');
});

test('department heads, viewers, strangers and other companies are kept out, in the API and in the database', async () => {
  const id = (await O.call('GET', '/api/workbooks')).body.workbooks[0].id;
  for (const [c, s] of [[HR, 403], [VIEW, 403], [NOBODY, 401]] as const) { assert.equal((await c.call('GET', '/api/workbooks')).status, s); assert.equal((await c.call('GET', `/api/workbooks/${id}/file`)).status, s); assert.equal((await c.send(xlsx())).status, s); }
  assert.equal((await X.call('GET', `/api/workbooks/${id}/file`)).status, 404); assert.deepEqual((await X.call('GET', '/api/workbooks')).body.workbooks, []); assert.equal((await O.call('GET', '/api/workbooks/abc/file')).status, 404);
  const n = await asApp.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantX}, true)`; return tx.$queryRawUnsafe<Array<{ c: bigint }>>('SELECT count(*)::bigint AS c FROM workbooks'); });
  assert.equal(Number(n[0].c), 0); await assert.rejects(asApp.$queryRawUnsafe('SELECT 1 FROM workbooks LIMIT 1'), 'with no company set, reading fails');
});
