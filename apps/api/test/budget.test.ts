// Department budgets end to end: deny by default for department heads, one department each,
// owner-only approval, immutable approved revisions, and company separation for the new tables.
import path from 'node:path';
import dotenv from 'dotenv';
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
process.env.CF13_QUIET = '1';
process.env.CF13_RATE = 'off';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/app';

let app: INestApplication, base = '';
const asApp = new PrismaClient({ datasourceUrl: process.env.DATABASE_APP_URL });
const run = 'b' + Date.now().toString(36);
const PW = 'test-correct-horse-1';

class Client {
  cookie = '';
  async call(method: string, url: string, body?: unknown) {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-cf13': '1' };
    if (this.cookie) headers.cookie = this.cookie;
    const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : null } as { status: number; body: any };
  }
}
const O = new Client(), HR = new Client(), OPS = new Client(), X = new Client();
let tenant = '', tenantX = '', cycle = '';

async function join(owner: Client, who: Client, email: string, role: string, department?: string) {
  const inv = await owner.call('POST', '/api/members/invites', { email, role, department });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  const acc = await who.call('POST', '/api/auth/invite/accept', { token: inv.body.token, name: 'Head ' + role, password: PW });
  assert.equal(acc.status, 201, JSON.stringify(acc.body));
}
const twelve = (x: number) => new Array(12).fill(x);

before(async () => {
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = 'http://127.0.0.1:' + (app.getHttpServer().address() as any).port;
  let r = await O.call('POST', '/api/auth/signup', { company: 'Budget Gas ' + run, name: 'Owner', email: `test-o-${run}@example.com`, password: PW, template: 'lpg-distribution' });
  assert.equal(r.status, 201); tenant = r.body.tenant.id;
  r = await X.call('POST', '/api/auth/signup', { company: 'Other Co ' + run, name: 'Other', email: `test-x-${run}@example.com`, password: PW, template: 'generic' });
  assert.equal(r.status, 201); tenantX = r.body.tenant.id;
  await join(O, HR, `test-hr-${run}@example.com`, 'contributor', 'hr');
  await join(O, OPS, `test-ops-${run}@example.com`, 'contributor', 'operations');
});
after(async () => { await app.close(); await asApp.$disconnect(); });

test('a department head without a department cannot be invited', async () => {
  const r = await O.call('POST', '/api/members/invites', { email: `test-nodept-${run}@example.com`, role: 'contributor' });
  assert.equal(r.status, 400); assert.equal(r.body.error, 'invalid_department');
});

test('a department head is denied everything except their own account, the company look and their budget', async () => {
  const me = await HR.call('GET', '/api/auth/me');
  assert.equal(me.status, 200); assert.equal(me.body.role, 'contributor'); assert.equal(me.body.department, 'hr');
  assert.equal((await HR.call('GET', '/api/tenant')).status, 200);
  for (const [m, u] of [['GET', '/api/plans'], ['GET', '/api/audit'], ['GET', '/api/members'], ['GET', '/api/keys'], ['PUT', '/api/tenant/branding'], ['POST', '/api/budget/cycles']] as const)
    assert.equal((await HR.call(m, u, m === 'GET' ? undefined : {})).status, 403, `${m} ${u}`);
  const plans = await O.call('GET', '/api/plans');
  assert.equal((await HR.call('GET', `/api/plans/${plans.body.plans[0].id}/forecast`)).status, 403, 'no cash plan for a department head');
});

test('the owner opens a 2027 cycle; each head sees only their own department and items', async () => {
  const c = await O.call('POST', '/api/budget/cycles', { name: 'Budget 2027', startMonth: '2027-01', months: 12, deadline: '2026-12-15' });
  assert.equal(c.status, 201, JSON.stringify(c.body)); cycle = c.body.id;
  const meta = await HR.call('GET', '/api/budget/meta');
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.body.pack.departments.map((d: any) => d.id), ['hr']);
  assert.ok(meta.body.pack.items.every((i: any) => i.dept === 'hr'));
  assert.equal(meta.body.cycles[0].monthKeys[11], '2027-12');
  assert.equal((await HR.call('GET', `/api/budget/cycles/${cycle}/departments/operations`)).status, 403);
  assert.equal((await HR.call('PUT', `/api/budget/cycles/${cycle}/departments/operations`, { version: 0, body: { lines: [] } })).status, 403);
  assert.equal((await HR.call('GET', `/api/budget/cycles/${cycle}/status`)).status, 403);
  assert.equal((await HR.call('GET', `/api/budget/cycles/${cycle}/consolidated`)).status, 403);
});

test('HR budgets positions; the server writes every HR line and keeps to versions', async () => {
  const pos = { id: 'drv', title: 'Driver', forDept: 'operations', region: 'riyadh', saudi: false, headcount: 10, basic: 2000, housing: 500, transport: 300, other: 0, from: 0, to: 11 };
  const forged = { id: 'f', item: 'hr_salaries', region: 'riyadh', desc: 'x', amounts: twelve(1), posId: 'drv' };
  let r = await HR.call('PUT', `/api/budget/cycles/${cycle}/departments/hr`, { version: 0, body: { positions: [pos], lines: [forged] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.body.lines.find((l: any) => l.item === 'hr_salaries').amounts[0], 28000);
  assert.equal((await HR.call('PUT', `/api/budget/cycles/${cycle}/departments/hr`, { version: 0, body: { positions: [pos] } })).status, 409, 'a stale save is refused');
  r = await HR.call('PUT', `/api/budget/cycles/${cycle}/departments/hr`, { version: 1, body: { positions: [pos], lines: [{ id: 'ot', item: 'op_fuel', region: 'riyadh', amounts: twelve(1) }] } });
  assert.equal(r.body.error, 'item_not_in_department:lines.0', 'HR cannot budget fuel');
});

test('submit, return with a comment, resubmit, approve: owner only, and an approved budget never changes', async () => {
  const dept = `/api/budget/cycles/${cycle}/departments/hr`;
  let r = await HR.call('POST', dept + '/submit', { version: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.status, 'submitted');
  assert.equal((await HR.call('PUT', dept, { version: 2, body: { positions: [] } })).status, 409, 'locked while waiting');
  assert.equal((await HR.call('POST', dept + '/approve', { version: 2 })).status, 403, 'a head cannot approve');
  assert.equal((await O.call('POST', dept + '/return', { version: 2 })).status, 400, 'a return needs a comment');
  r = await O.call('POST', dept + '/return', { version: 2, comment: 'Add the medical policy' });
  assert.equal(r.body.status, 'returned');
  const back = await HR.call('GET', dept);
  assert.equal(back.body.submission.reviewComment, 'Add the medical policy');
  const pos = { ...back.body.submission.body.positions[0], medicalAnnual: 1200 };
  r = await HR.call('PUT', dept, { version: 3, body: { positions: [pos] } });
  assert.equal(r.status, 200); assert.ok(r.body.body.lines.some((l: any) => l.item === 'hr_medical'));
  r = await HR.call('POST', dept + '/submit', { version: 4 }); assert.equal(r.body.status, 'submitted');
  r = await O.call('POST', dept + '/approve', { version: 5 }); assert.equal(r.status, 201); assert.equal(r.body.status, 'approved');
  r = await HR.call('PUT', dept, { version: 6, body: { positions: [] } });
  assert.equal(r.body.error, 'budget_approved_start_revision');
  r = await HR.call('POST', dept + '/revise', { version: 6 });
  assert.equal(r.body.revision, 2);
  const now = await HR.call('GET', dept);
  assert.equal(now.body.submission.revision, 2); assert.equal(now.body.approvedRevision, 1);
});

test('the company budget adds up the approved departments; the status board shows every department', async () => {
  const ops = `/api/budget/cycles/${cycle}/departments/operations`;
  let r = await OPS.call('PUT', ops, { version: 0, body: { lines: [
    { id: 'fuel', item: 'op_fuel', region: 'riyadh', desc: 'Trucks', amounts: twelve(30000) },
    { id: 'dyna', item: 'op_capex_vehicles', region: 'qassim', desc: '2 Dyna', basis: { qty: [0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0], price: 75000 } }] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await OPS.call('POST', ops + '/submit', { version: 1 });
  let c = await O.call('GET', `/api/budget/cycles/${cycle}/consolidated`);
  assert.deepEqual(c.body.included.map((x: any) => x.department), ['hr'], 'only approved counts');
  c = await O.call('GET', `/api/budget/cycles/${cycle}/consolidated?include=submitted`);
  assert.deepEqual(c.body.included.map((x: any) => x.department).sort(), ['hr', 'operations']);
  await O.call('POST', ops + '/approve', { version: 2 });
  c = await O.call('GET', `/api/budget/cycles/${cycle}/consolidated`);
  assert.equal(c.body.budget.kpi.capex, 150000);
  assert.equal(c.body.budget.byRegion.qassim.capex[2], 150000);
  assert.equal(c.body.budget.total.opex[0] > 30000, true);
  assert.equal(c.body.budget.headcount[0].nonSaudi, 10);
  const st = await O.call('GET', `/api/budget/cycles/${cycle}/status`);
  assert.equal(st.body.departments.length, 7);
  assert.equal(st.body.departments.find((d: any) => d.department === 'sales').status, 'not_started');
  assert.equal(st.body.departments.find((d: any) => d.department === 'hr').approvedRevision, 1);
  const audit = await O.call('GET', '/api/audit');
  assert.ok(audit.body.audit.some((a: any) => a.action === 'budget_approved'), 'approvals are in the audit trail');
});

test('another company cannot see this cycle, and the database refuses it too', async () => {
  assert.equal((await X.call('GET', `/api/budget/cycles/${cycle}/status`)).status, 404);
  assert.equal((await X.call('GET', `/api/budget/cycles/${cycle}/departments/hr`)).status, 404);
  const n = await asApp.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantX}, true)`;
    const rows = await tx.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM budget_submissions WHERE tenant_id = ${tenant}::uuid`;
    return Number(rows[0].n);
  });
  assert.equal(n, 0, 'row-level security hides the other company');
  await assert.rejects(asApp.$queryRawUnsafe('SELECT count(*) FROM budget_cycles'), /app.tenant_id is not set/);
});

test('settings: owner only, version-checked, HR confirmation kept, and a city in use cannot be removed', async () => {
  const meta = await O.call('GET', '/api/budget/meta');
  const regions = meta.body.regions.map((r: any) => (r.id === 'arar' ? { ...r, name: { en: "Ar'ar city", ar: 'مدينة عرعر' } } : r));
  const params = { ...meta.body.params, medicalAnnual: 1500, confirmed: true };
  assert.equal((await HR.call('PUT', '/api/budget/settings', { version: meta.body.settingsVersion, regions, params })).status, 403, 'a head cannot change rates');
  let r = await O.call('PUT', '/api/budget/settings', { version: meta.body.settingsVersion, regions, params });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await O.call('PUT', '/api/budget/settings', { version: meta.body.settingsVersion, regions, params })).status, 409, 'a stale save is refused');
  const after = await HR.call('GET', '/api/budget/meta');
  assert.equal(after.body.params.confirmed, true); assert.equal(after.body.params.medicalAnnual, 1500);
  assert.equal(after.body.regions.find((x: any) => x.id === 'arar').name.en, "Ar'ar city", 'renamed, same id');
  r = await O.call('PUT', '/api/budget/settings', { version: r.body.version, regions: regions.filter((x: any) => x.id !== 'riyadh'), params });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'region_in_use:riyadh');
  const hr = await O.call('GET', `/api/budget/cycles/${cycle}/departments/hr`);
  assert.equal(hr.body.submission.body.lines.find((l: any) => l.item === 'hr_medical').amounts[0], 1000, 'a saved budget is not redrawn when the company rates change (1,200 a head, 10 people, /12)');
});

test('actuals: owner and finance only, a month is replaced as a whole, and bad rows are refused with their line', async () => {
  const a = `/api/budget/cycles/${cycle}/actuals`;
  assert.equal((await HR.call('GET', a)).status, 403, 'a department head cannot read actuals');
  assert.equal((await HR.call('PUT', a, { rows: [] })).status, 403);
  let r = await O.call('PUT', a, { rows: [{ month: '2027-01', item: 'op_fuel', region: 'riyadh', amount: 5000 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.rows, 1);
  r = await O.call('PUT', a, { rows: [{ month: '2027-01', item: 'op_fuel', region: 'riyadh', amount: 7000 }], source: 'csv' });
  assert.equal(r.status, 200);
  r = await O.call('GET', a);
  assert.equal(r.body.rows.length, 1, 're-importing a month never doubles it'); assert.equal(r.body.rows[0].amount, 7000);
  r = await O.call('PUT', a, { rows: [{ month: '2026-12', item: 'op_fuel', region: 'riyadh', amount: 1 }] });
  assert.equal(r.status, 400); assert.equal(r.body.error, 'month_outside_cycle:rows.0');
  r = await O.call('PUT', a, { rows: [{ month: '2027-01', item: 'nope', region: 'riyadh', amount: 1 }] });
  assert.equal(r.body.error, 'unknown_item:rows.0');
  const other = await X.call('GET', a);
  assert.ok([403, 404].includes(other.status), 'another company cannot reach this round');
  const n = await asApp.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantX}, true)`;
    return tx.$queryRawUnsafe<Array<{ c: bigint }>>('SELECT count(*)::bigint AS c FROM budget_actuals');
  });
  assert.equal(Number(n[0].c), 0, 'the database hides the actuals from another company');
});

test('budget against actual uses only approved departments and the months that have actuals', async () => {
  assert.equal((await HR.call('GET', `/api/budget/cycles/${cycle}/variance`)).status, 403);
  const r = await O.call('GET', `/api/budget/cycles/${cycle}/variance`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.actualMonths, ['2027-01']);
  assert.ok(r.body.included.length >= 1 && r.body.included.every((x: any) => typeof x.revision === 'number'));
  const fuel = r.body.rows.find((x: any) => x.item === 'op_fuel' && x.region === 'riyadh');
  assert.ok(fuel, 'an actual with no budget still shows'); assert.equal(fuel.actual[0], 7000);
});

test('branches, explorer and Excel: a branch belongs to its city, heads see and export only their own department', async () => {
  let m = (await O.call('GET', '/api/budget/meta')).body;
  const regions = m.regions.map((r: any) => (r.id === 'riyadh' ? { ...r, branches: [{ id: 'r-north', name: { en: 'North', ar: 'الشمال' } }, { id: 'r-south', name: { en: 'South', ar: 'الجنوب' } }] } : r));
  let r = await O.call('PUT', '/api/budget/settings', { version: m.settingsVersion, regions: [...regions.slice(0, -1), { ...regions[regions.length - 1], branches: [{ id: 'r-north', name: { en: 'X', ar: 'X' } }] }], params: m.params });
  assert.equal(r.status, 400, 'one branch id cannot sit in two cities');
  r = await O.call('PUT', '/api/budget/settings', { version: m.settingsVersion, regions, params: m.params });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const round = await O.call('POST', '/api/budget/cycles', { name: 'Branch round', startMonth: '2028-01', months: 12 });
  assert.equal(round.status, 201, JSON.stringify(round.body)); const id = round.body.id || round.body.cycle?.id; assert.ok(id);
  const url = `/api/budget/cycles/${id}/departments/operations`, line = (x: object) => ({ version: 0, body: { positions: [], lines: [{ id: 'a', item: 'op_fuel', region: 'riyadh', desc: '', amounts: twelve(1000.01), ...x }] } });
  r = await OPS.call('PUT', url, line({ branch: 'nope' })); assert.equal(r.status, 400); assert.match(r.body.error, /^unknown_branch/);
  r = await OPS.call('PUT', url, line({ region: 'company', branch: 'r-north' })); assert.equal(r.status, 400, 'a whole-company line has no branch');
  const good = line({ branch: 'r-north' }); good.body.lines.push({ id: 'b', item: 'op_rent', region: 'company', desc: '=1+1', amounts: twelve(50) } as any);
  r = await OPS.call('PUT', url, good); assert.equal(r.status, 200, JSON.stringify(r.body));
  m = (await O.call('GET', '/api/budget/meta')).body;
  r = await O.call('PUT', '/api/budget/settings', { version: m.settingsVersion, regions: m.regions, params: m.params }); assert.equal(r.status, 200, 'whole-company lines do not block saving settings: ' + JSON.stringify(r.body));
  m = (await O.call('GET', '/api/budget/meta')).body;
  r = await O.call('PUT', '/api/budget/settings', { version: m.settingsVersion, regions: m.regions.map((x: any) => ({ ...x, branches: [] })), params: m.params });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'branch_in_use:r-north');
  r = await O.call('GET', `/api/budget/cycles/${id}/explore?scope=latest`); assert.equal(r.status, 200); assert.equal(r.body.rows.length, 2); assert.equal(r.body.rows[0].branch, 'r-north');
  r = await O.call('GET', `/api/budget/cycles/${id}/explore?scope=approved`); assert.equal(r.body.rows.length, 0, 'a draft is not approved');
  r = await HR.call('GET', `/api/budget/cycles/${id}/explore`); assert.equal(r.status, 200); assert.equal(r.body.rows.length, 0, 'HR sees no operations line'); assert.deepEqual(r.body.statuses.map((x: any) => x.dept), ['hr']);
  assert.ok([403, 404].includes((await X.call('GET', `/api/budget/cycles/${id}/explore`)).status));
  const { unzipSync, strFromU8 } = await import('fflate');
  const file = async (c: Client, q: string) => { const x = await fetch(`${base}/api/budget/cycles/${id}/export.xlsx?${q}`, { headers: { cookie: c.cookie } }); if (x.status !== 200) return { status: x.status, all: '', files: [] as string[] }; const z = unzipSync(new Uint8Array(await x.arrayBuffer())); return { status: 200, all: Object.entries(z).filter(([k]) => k.endsWith('.xml')).map(([, v]) => strFromU8(v)).join(' '), files: Object.keys(z) }; };
  const own = await file(O, 'scope=latest'); assert.equal(own.status, 200); assert.ok(own.all.includes('Riyadh · North')); assert.ok(own.files.some((f) => f.startsWith('xl/charts/chart')));
  assert.ok(!own.all.includes('<f>1+1</f>'), 'typed text never becomes a formula');
  const hr = await file(HR, 'scope=latest&dept=operations'); assert.equal(hr.status, 200); assert.ok(!hr.all.includes('1000.01') && !hr.all.includes('Riyadh · North'), 'a head asking for another department still gets only their own');
  assert.equal((await file(O, 'region=mars')).status, 404); assert.ok([403, 404].includes((await file(X, '')).status)); assert.equal((await fetch(`${base}/api/budget/cycles/${id}/export.xlsx`)).status, 401);
});

test('variance commentary: each head explains only their own lines, finance accepts or asks again, other companies see nothing', async () => {
  const dv = `/api/budget/cycles/${cycle}/departments/operations/variance`;
  assert.equal((await HR.call('GET', dv)).status, 403, 'HR cannot see operations');
  let r = await OPS.call('GET', dv);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fuel = r.body.rows.find((x: any) => x.item === 'op_fuel' && x.region === 'riyadh');
  const t = fuel?.toDate; assert.ok(t && t.needs, 'a big underspend needs an explanation too'); assert.equal(t.fav, t.budget - 7000); assert.ok(t.fav > 0); assert.equal(t.asOf, '2027-01'); assert.equal(fuel.budget.length, 12, 'monthly figures stay as they are');
  const c = `/api/budget/cycles/${cycle}/commentary`;
  const body = { item: 'op_fuel', region: 'riyadh', cause: 'price', explanation: 'Diesel price rose in January.', action: 'Fuel cards from February.' };
  assert.equal((await HR.call('PUT', c, body)).status, 403, 'a head cannot explain another department');
  r = await OPS.call('PUT', c, { ...body, explanation: '  ' });
  assert.equal(r.status, 400); assert.equal(r.body.error, 'required:explanation');
  r = await OPS.call('PUT', c, { ...body, region: 'mars' }); assert.equal(r.body.error, 'unknown_region');
  r = await OPS.call('PUT', c, body);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.comments.length, 1); assert.equal(r.body.comments[0].status, 'explained'); assert.equal(r.body.comments[0].gap, t.fav); assert.equal(r.body.comments[0].explainedBy, 'Head contributor');
  const rv = c + '/review';
  assert.equal((await OPS.call('POST', rv, { item: 'op_fuel', region: 'riyadh', status: 'reviewed' })).status, 403, 'a head cannot review');
  r = await O.call('POST', rv, { item: 'op_fuel', region: 'riyadh', status: 'reopened' });
  assert.equal(r.status, 400, 'asking again needs a question');
  r = await O.call('POST', rv, { item: 'op_fuel', region: 'riyadh', status: 'reopened', reply: 'How much of it is price?' });
  assert.equal(r.status, 201); assert.equal(r.body.comments[0].status, 'reopened');
  r = await OPS.call('PUT', c, { ...body, explanation: 'All of it: 8% price rise.' });
  assert.equal(r.body.comments[0].status, 'explained'); assert.equal(r.body.comments[0].reply, null, 'explaining again asks for a fresh review');
  r = await O.call('POST', rv, { item: 'op_fuel', region: 'riyadh', status: 'reviewed', reply: 'Agreed.' });
  assert.equal(r.body.comments[0].status, 'reviewed');
  r = await O.call('GET', `/api/budget/cycles/${cycle}/variance`);
  assert.equal(r.body.comments.length, 1); assert.equal(r.body.rule.pct, 5);
  r = await O.call('GET', `/api/budget/cycles/${cycle}/departments/hr/variance`);
  assert.equal(r.body.comments.length, 0, 'each department sees only its own explanations');
  const n = await asApp.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantX}, true)`;
    return tx.$queryRawUnsafe<Array<{ c: bigint }>>('SELECT count(*)::bigint AS c FROM budget_comments');
  });
  assert.equal(Number(n[0].c), 0, 'the database hides the explanations from another company');
});

test('tasks and reviews: handed out, done in step with the budget, signed only by the reviewer, private to the department', async () => {
  const FIN = new Client(); await join(O, FIN, `test-fin-${run}@example.com`, 'finance');
  let r = await O.call('POST', '/api/budget/cycles', { name: 'Tasks round', startMonth: '2028-01', months: 12 });
  assert.equal(r.status, 201, JSON.stringify(r.body)); const c = r.body.id, U = '/api/budget/tasks';
  r = await O.call('GET', `${U}?cycle=${c}`); assert.equal(r.status, 200, JSON.stringify(r.body));
  const fin = r.body.people.find((p: any) => p.role === 'finance').id, ops = r.body.people.find((p: any) => p.department === 'operations').id;
  assert.ok(!JSON.stringify(r.body.people).includes('@'), 'no email addresses in the list of people');
  // only owner and finance hand out work, and only to people who may see it
  assert.equal((await HR.call('POST', U, { cycle: c, kind: 'task', title: 'x', department: 'hr' })).status, 403);
  assert.equal((await HR.call('POST', U + '/setup', { cycle: c })).status, 403);
  assert.equal((await O.call('POST', U, { cycle: c, kind: 'task', title: 'x', department: 'hr', assigneeId: ops })).body.error, 'assignee_other_department');
  assert.equal((await O.call('POST', U, { cycle: c, kind: 'review', department: 'operations', assigneeId: ops })).body.error, 'assignee_other_department');
  assert.equal((await O.call('POST', U, { cycle: c, kind: 'review', department: 'hr' })).body.error, 'reviewer_required');
  assert.equal((await O.call('POST', U, { cycle: c, kind: 'task', department: 'hr' })).status, 400, 'a task needs a title');
  assert.equal((await O.call('POST', U, { cycle: c, kind: 'task', title: 'x', department: 'hr', dueDate: '2027-02-30' })).status, 400);
  assert.equal((await O.call('POST', U + '/setup', { cycle: c, prepareBy: '2027-12-10', reviewBy: '2027-12-01' })).body.error, 'review_before_submit');
  r = await O.call('POST', U + '/setup', { cycle: c, prepareBy: '2027-12-01', reviewBy: '2027-12-10', reviewers: [fin] });
  assert.equal(r.status, 201, JSON.stringify(r.body)); const made = r.body.made; assert.ok(made >= 4 && made % 2 === 0);
  assert.equal((await O.call('POST', U + '/setup', { cycle: c, reviewers: [fin] })).body.made, 0, 'running it again adds nothing');
  // a department head sees their own department only
  r = await HR.call('GET', `${U}?cycle=${c}`);
  assert.deepEqual([...new Set(r.body.tasks.map((t: any) => t.department))], ['hr']); assert.equal(r.body.people.length, 0); assert.equal(r.body.canAssign, false);
  const prep = r.body.tasks.find((t: any) => t.kind === 'prepare'), rev = r.body.tasks.find((t: any) => t.kind === 'review');
  assert.equal(prep.mine, true); assert.equal(rev.canAct, false);
  assert.ok((await HR.call('GET', U + '/count')).body.open >= 1);
  assert.equal((await OPS.call('PATCH', `${U}/${prep.id}`, { status: 'doing' })).status, 404, 'another department does not even see it');
  assert.equal((await HR.call('PATCH', `${U}/${rev.id}`, { status: 'done', outcome: 'ok' })).status, 403, 'nobody reviews their own budget');
  assert.equal((await HR.call('PATCH', `${U}/${prep.id}`, { dueDate: '2029-01-01' })).status, 403, 'nor moves their own date');
  assert.equal((await HR.call('PATCH', `${U}/${prep.id}`, { status: 'done' })).body.error, 'not_submitted_yet');
  assert.equal((await FIN.call('PATCH', `${U}/${rev.id}`, { status: 'done', outcome: 'ok' })).body.error, 'not_submitted_yet');
  // submitting closes "prepare"; the reviewer asks for changes, finance returns it, the round trip reopens both
  const D = `/api/budget/cycles/${c}/departments/hr`, state = async () => { const x = (await O.call('GET', `${U}?cycle=${c}`)).body.tasks.filter((t: any) => t.department === 'hr'); return Object.fromEntries(x.map((t: any) => [t.kind, t.status + (t.outcome ? ':' + t.outcome : '')])); };
  const item = (await HR.call('GET', '/api/budget/meta')).body.pack.items.find((i: any) => i.dept === 'hr').id;
  r = await HR.call('PUT', D, { version: 0, body: { lines: [{ id: '1', item, region: 'riyadh', desc: 'x', amounts: twelve(1000) }], positions: [] } }); assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await HR.call('POST', D + '/submit', { version: r.body.version }); assert.equal(r.status, 201, JSON.stringify(r.body)); let v = r.body.version;
  assert.deepEqual(await state(), { prepare: 'done', review: 'open' });
  assert.equal((await O.call('PATCH', `${U}/${rev.id}`, { status: 'done', outcome: 'ok' })).body.error, 'only_reviewer_signs', 'not even the owner signs for the reviewer');
  assert.equal((await FIN.call('PATCH', `${U}/${rev.id}`, { status: 'done', outcome: 'changes' })).body.error, 'comment_required');
  assert.equal((await FIN.call('PATCH', `${U}/${rev.id}`, { status: 'done', outcome: 'changes', reply: 'Split by city' })).status, 200);
  r = await FIN.call('POST', D + '/return', { version: v, comment: 'Split by city' }); v = r.body.version;
  assert.deepEqual(await state(), { prepare: 'open', review: 'done:changes' });
  r = await HR.call('POST', D + '/submit', { version: v }); v = r.body.version;
  assert.deepEqual(await state(), { prepare: 'done', review: 'open' }, 'the reviewer looks again after a correction');
  assert.equal((await FIN.call('PATCH', `${U}/${rev.id}`, { status: 'done', outcome: 'ok', reply: 'Agreed' })).body.task.outcome, 'ok');
  assert.equal((await O.call('POST', D + '/approve', { version: v })).status, 201);
  assert.deepEqual(await state(), { prepare: 'done', review: 'done:ok' }, 'approval keeps the signature');
  // company separation, through the API and in the database itself
  assert.equal((await X.call('GET', `${U}?cycle=${c}`)).status, 404); assert.equal((await X.call('PATCH', `${U}/${rev.id}`, { status: 'open' })).status, 404);
  const n = await asApp.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantX}, true)`; return tx.$queryRawUnsafe<Array<{ c: bigint }>>('SELECT count(*)::bigint AS c FROM budget_tasks'); });
  assert.equal(Number(n[0].c), 0, 'the database hides the tasks from another company');
  await assert.rejects(asApp.$queryRawUnsafe('SELECT 1 FROM budget_tasks LIMIT 1'), 'with no company set, reading fails');
});

test('the approved budget becomes a cash plan: owner only, checked by the engine, a second run is a new version', async () => {
  const p = `/api/budget/cycles/${cycle}/to-plan`;
  assert.equal((await HR.call('POST', p, { openingCash: 100000 })).status, 403);
  assert.equal((await O.call('POST', p, { openingCash: 'lots' })).status, 400);
  let r = await O.call('POST', p, { openingCash: 100000 });
  assert.equal(r.status, 201, JSON.stringify(r.body)); const id = r.body.planId;
  assert.ok(Number.isFinite(r.body.closing) && Number.isFinite(r.body.lowest));
  r = await O.call('POST', p, { openingCash: 150000 });
  assert.equal(r.body.planId, id, 'same plan'); assert.equal(r.body.version, 2, 'new version');
  const plans = await O.call('GET', '/api/plans');
  const plan = plans.body.plans.find((x: any) => x.id === id);
  assert.equal(plan.template, 'bank-history'); assert.ok(plan.name.endsWith('budget cash view'));
  const f = await O.call('GET', `/api/plans/${id}/forecast`);
  assert.equal(f.status, 200); assert.ok(f.body.forecast.checks.every((c: any) => c.ok), 'the engine checks pass');
});

test('only the system owner adds companies; each new company is its own space with them as owner', async () => {
  const body = { company: 'Second Co ' + run, companyAr: 'شركة ثانية', template: 'generic' };
  process.env.CF13_PLATFORM_OWNERS = `test-o-${run}@example.com`;
  try {
    assert.equal((await X.call('POST', '/api/auth/companies', body)).status, 403, 'another company owner is not the system owner');
    assert.equal((await HR.call('POST', '/api/auth/companies', body)).status, 403, 'a department head cannot');
    const me = await O.call('GET', '/api/auth/me'); assert.equal(me.body.platformOwner, true);
    const r = await O.call('POST', '/api/auth/companies', body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const now = await O.call('GET', '/api/auth/me');
    assert.equal(now.body.tenantId, r.body.tenant.id, 'the session moves to the new company'); assert.equal(now.body.role, 'owner');
    assert.equal(now.body.companies.length, 2);
    assert.equal((await O.call('GET', `/api/budget/cycles/${cycle}/variance`)).status, 404, 'the first company data is not visible from the new one');
    await O.call('POST', '/api/auth/switch', { tenantId: tenant });
  } finally { delete process.env.CF13_PLATFORM_OWNERS; }
});

test('a plan file uploads only when every engine check passes, and then hides the demo plan', async () => {
  const fs = await import('node:fs');
  const file = path.resolve(__dirname, '../../../../bank/out/bestgas_plan_unitcost_to2027_2026-11-18.json');
  if (!fs.existsSync(file)) return;   // the bank output lives beside the repository, not in it
  const model = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal((await HR.call('POST', '/api/plans/import', { model })).status, 403, 'a department head cannot load plans');
  assert.equal((await O.call('POST', '/api/plans/import', { model: { meta: {} } })).status, 400);
  const broken = JSON.parse(JSON.stringify(model)); broken.template = 'nope';
  assert.equal((await O.call('POST', '/api/plans/import', { model: broken })).body.error, 'unknown_template');
  let r = await O.call('POST', '/api/plans/import', { model });
  assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.version, 1); assert.equal(r.body.weeks, 60);
  const plans = await O.call('GET', '/api/plans');
  assert.ok(!plans.body.plans.some((p: any) => p.demo), 'the demo plan is hidden');
  r = await O.call('POST', '/api/plans/import', { model });
  assert.equal(r.body.version, 2, 'same name: a new version, not a copy');
});

test('my account: change email needs the password, a taken email is refused, email codes need a mail service', async () => {
  const D = new Client();
  await join(O, D, `test-acct-${run}@example.com`, 'finance');
  const sec = await D.call('GET', '/api/auth/security');
  assert.equal(sec.status, 200); assert.equal(sec.body.emailOtp, false); assert.equal(sec.body.totp, false);
  assert.equal((await D.call('POST', '/api/auth/email', { current: 'wrong-password-123', email: `test-new-${run}@example.com` })).status, 403);
  assert.equal((await D.call('POST', '/api/auth/email', { current: PW, email: `test-o-${run}@example.com` })).status, 409, 'someone else has that email');
  const ok = await D.call('POST', '/api/auth/email', { current: PW, email: `test-new-${run}@example.com` });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await D.call('GET', '/api/auth/me')).body.account.email, `test-new-${run}@example.com`, 'the session carries on');
  const fresh = new Client();
  assert.equal((await fresh.call('POST', '/api/auth/login', { email: `test-acct-${run}@example.com`, password: PW })).status, 401, 'the old email no longer signs in');
  assert.equal((await fresh.call('POST', '/api/auth/login', { email: `test-new-${run}@example.com`, password: PW })).status, 201);
  const saved = process.env.RESEND_API_KEY; delete process.env.RESEND_API_KEY;
  try { assert.equal((await D.call('POST', '/api/auth/email-otp', { password: PW, enabled: true })).body.error, 'email_not_configured'); }
  finally { if (saved) process.env.RESEND_API_KEY = saved; }
  assert.equal((await D.call('POST', '/api/auth/email-otp', { password: PW, enabled: false })).status, 201, 'turning it off always works');
});

test('guidance: owner and finance load it, each head sees only their own items, settings saves keep it, it can be removed', async () => {
  const body = { source: 'Bank cash flow', period: 'Sep to Nov 2026', items: { hr_salaries: 585775.5, op_rent: 254987, pr_gas: 17945596 } };
  assert.equal((await HR.call('PUT', '/api/budget/guidance', body)).status, 403, 'a head cannot load guidance');
  assert.equal((await O.call('PUT', '/api/budget/guidance', { ...body, items: { no_such_item: 1 } })).status, 400, 'unknown items are refused');
  assert.equal((await O.call('PUT', '/api/budget/guidance', { ...body, items: { op_rent: -5 } })).status, 400, 'negative amounts are refused');
  let r = await O.call('PUT', '/api/budget/guidance', body);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.items, 3);
  assert.deepEqual((await HR.call('GET', '/api/budget/meta')).body.guidance.items, { hr_salaries: 585775.5 }, 'HR sees only HR items');
  assert.deepEqual((await OPS.call('GET', '/api/budget/meta')).body.guidance.items, { op_rent: 254987 });
  const meta = (await O.call('GET', '/api/budget/meta')).body;
  assert.equal(Object.keys(meta.guidance.items).length, 3); assert.equal(meta.guidance.source, 'Bank cash flow');
  r = await O.call('PUT', '/api/budget/settings', { version: meta.settingsVersion, regions: meta.regions, params: meta.params });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(Object.keys((await O.call('GET', '/api/budget/meta')).body.guidance.items).length, 3, 'a settings save keeps the guidance');
  assert.equal((await X.call('GET', '/api/budget/meta')).body.guidance, null, 'another company sees none');
  r = await O.call('PUT', '/api/budget/guidance', { source: 'x', items: {} });
  assert.equal(r.status, 200); assert.equal((await O.call('GET', '/api/budget/meta')).body.guidance, null, 'removed');
});

test('backup: only the system owner downloads it; it holds the company and its budgets, and no passwords', async () => {
  const prev = process.env.CF13_PLATFORM_OWNERS;
  process.env.CF13_PLATFORM_OWNERS = `test-o-${run}@example.com`;
  try {
    assert.equal((await HR.call('GET', '/api/platform/backup')).status, 403, 'a department head cannot');
    assert.equal((await X.call('GET', '/api/platform/backup')).status, 403, 'another company owner cannot');
    const st = await O.call('GET', '/api/platform/backup-status');
    assert.equal(st.status, 200); assert.ok(st.body.to.includes(`test-o-${run}@example.com`));
    const r = await fetch(base + '/api/platform/backup', { headers: { cookie: O.cookie } });
    assert.equal(r.status, 200);
    const { gunzipSync } = await import('node:zlib');
    const doc = JSON.parse(gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8'));
    assert.equal(doc.format, 'khitta-backup');
    const mine = doc.companies.find((c: any) => c.company.id === tenant);
    assert.ok(mine, 'my company is in it'); assert.equal(mine.budgetComments.length, 1, 'variance explanations are backed up'); assert.ok(mine.budgetCycles.length >= 1); assert.ok(mine.members.length >= 3);
    assert.ok(!doc.companies.some((c: any) => c.company.id === tenantX), 'a company I am not in is not');
    assert.ok(!/passwordHash|password_hash/.test(JSON.stringify(doc)), 'no password hashes');
  } finally { process.env.CF13_PLATFORM_OWNERS = prev; }
});

test('targets: owner loads them, a head sees only lines fully their own, guidance and targets do not erase each other', async () => {
  const line = (id: string, items: string[]) => ({ id, name: { en: id, ar: id }, kind: 'opex', items, amounts: [100, 200] });
  const body = { source: 'Plan', scenario: 'Base', years: ['2027', '2028'], lines: [line('rent', ['op_rent']), line('people', ['hr_salaries']), line('mixed', ['op_fuel', 'st_fuel'])] };
  assert.equal((await HR.call('PUT', '/api/budget/targets', body)).status, 403, 'a head cannot load targets');
  assert.equal((await O.call('PUT', '/api/budget/targets', { ...body, lines: [line('x', ['no_such'])] })).status, 400);
  assert.equal((await O.call('PUT', '/api/budget/targets', { ...body, lines: [null] })).status, 400);
  assert.equal((await O.call('PUT', '/api/budget/targets', body)).status, 200);
  const meta = async (who: typeof O) => (await who.call('GET', '/api/budget/meta')).body;
  assert.equal((await meta(O)).guidance, null, 'targets alone are not guidance');
  assert.equal((await O.call('PUT', '/api/budget/guidance', { source: 'Bank', items: { op_rent: 5 } })).status, 200);
  let m = await meta(O);
  assert.equal(m.targets.lines.length, 3, 'guidance keeps the targets'); assert.equal(m.guidance.items.op_rent, 5); assert.equal(m.guidance.targets, undefined);
  assert.deepEqual((await meta(HR)).targets.lines.map((l: any) => l.id), ['people']);
  assert.ok(!JSON.stringify((await meta(HR)).guidance ?? {}).includes('mixed'), 'nothing leaks through guidance');
  assert.deepEqual((await meta(OPS)).targets.lines.map((l: any) => l.id), ['rent']);
  assert.equal((await meta(X)).targets, null, 'another company sees none');
  assert.equal((await O.call('PUT', '/api/budget/targets', { ...body, lines: [] })).status, 200);
  m = await meta(O); assert.equal(m.targets, null); assert.equal(m.guidance.items.op_rent, 5, 'removing targets keeps guidance');
  assert.equal((await O.call('PUT', '/api/budget/guidance', { source: 'x', items: {} })).status, 200);
});

test('a first budget: preview saves nothing, loading fills drafts only, entered work and submitted budgets are safe', async () => {
  const id = (await O.call('POST', '/api/budget/cycles', { name: 'First budget round', startMonth: '2030-01', months: 12 })).body.id, m12 = (x: number) => new Array(12).fill(x);
  const file = {
    kind: 'khitta-budget', source: 'Made-up plan', startMonth: '2030-01', months: 12,
    targets: { source: 'Made-up plan', years: ['2030'], lines: [{ id: 'sales', name: { en: 'Sales', ar: 'المبيعات' }, kind: 'revenue', items: ['sa_branch_cash'], amounts: [1200] }] },
    regions: [{ id: 'riyadh', name: { en: 'Riyadh', ar: 'الرياض' }, branches: [{ id: 'fb1', name: { en: 'First', ar: 'الأول' }, area: { en: 'East', ar: 'الشرق' }, ops: { stores: 1, cars: 4 }, units: [{ kind: 'car', name: 'First car', plate: 'XYZ 9' }], costCentre: 'First centre' }] }],
    structure: { source: 'x', note: '', nodes: [{ id: 'ceo', parent: '', title: { en: 'CEO', ar: 'الرئيس' }, own: 1, outsourced: 0 }] },
    departments: { sales: { lines: [{ id: 'a', item: 'sa_branch_cash', region: 'riyadh', branch: 'fb1', point: 'cars', desc: '', amounts: m12(100) }] }, operations: { lines: [{ id: 'a', item: 'op_rent', region: 'riyadh', branch: 'fb1', desc: '', amounts: m12(10) }] }, marketing: { lines: [{ id: 'a', item: 'mk_digital', region: 'company', desc: '', amounts: m12(1) }] } }
  };
  const url = `/api/budget/cycles/${id}/first-budget`, meta = async (c: Client) => (await c.call('GET', '/api/budget/meta')).body, dept = async (d: string) => (await O.call('GET', `/api/budget/cycles/${id}/departments/${d}`)).body.submission;
  for (const c of [HR, OPS]) assert.equal((await c.call('POST', url, { file })).status, 403, 'owner only');
  assert.ok([403, 404].includes((await X.call('POST', url, { file })).status), 'another company cannot reach the round');
  // operations typed something already, marketing is submitted
  assert.equal((await O.call('PUT', `/api/budget/cycles/${id}/departments/operations`, { version: 0, body: { lines: [{ id: 'mine', item: 'op_rent', region: 'company', desc: 'typed', amounts: m12(7) }], positions: [] } })).status, 200);
  assert.equal((await O.call('PUT', `/api/budget/cycles/${id}/departments/marketing`, { version: 0, body: { lines: [{ id: 'mine', item: 'mk_digital', region: 'company', desc: '', amounts: m12(7) }], positions: [] } })).status, 200);
  const sb = await O.call('POST', `/api/budget/cycles/${id}/departments/marketing/submit`, { version: (await dept('marketing')).version }); assert.ok(sb.status < 300, JSON.stringify(sb.body));
  const before = await meta(O), look = await O.call('POST', url, { file, preview: true });
  assert.equal(look.status, 201, JSON.stringify(look.body)); assert.equal(look.body.saved, false);
  assert.deepEqual(look.body.plan.map((x: any) => x.action), ['fill', 'keep', 'locked']); assert.deepEqual([look.body.years[0].revenue, look.body.years[0].planRevenue], [1200, 1200]);
  assert.deepEqual(await meta(O), before, 'a preview changes nothing'); assert.equal(await dept('sales'), null);
  const load = await O.call('POST', url, { file, replace: ['marketing'] }); assert.equal(load.status, 201, JSON.stringify(load.body));
  assert.equal((await dept('sales')).status, 'draft'); assert.equal((await dept('sales')).body.lines[0].point, 'cars');
  assert.equal((await dept('operations')).body.lines[0].desc, 'typed', 'work already entered stays'); assert.equal((await dept('marketing')).status, 'submitted'); assert.equal((await dept('marketing')).body.lines[0].amounts[0], 7, 'a submitted budget is never replaced');
  assert.equal((await O.call('POST', url, { file, replace: ['operations'] })).status, 201); assert.equal((await dept('operations')).body.lines[0].amounts[0], 10, 'replaced only when named');
  const m = await meta(O); assert.equal(m.structure.nodes.length, 1); assert.equal(m.targets.lines.length, 1);
  assert.ok(before.regions.every((r: any) => m.regions.some((y: any) => y.id === r.id)), 'no city is lost'); assert.deepEqual(m.regions.find((r: any) => r.id === 'riyadh').branches.find((b: any) => b.id === 'fb1').ops, { stores: 1, cars: 4 });
  const h = await meta(OPS); assert.equal(h.structure, null); assert.ok(!/XYZ 9|First centre/.test(JSON.stringify(h.regions)) && JSON.stringify(m.regions).includes('XYZ 9'), 'plates and cost centres neither'); assert.ok(!JSON.stringify(h.regions).includes('"ops"'), 'staffing is not for department heads');
  assert.equal((await O.call('PUT', '/api/budget/guidance', { source: 'Bank', items: { op_rent: 5 } })).status, 200); assert.equal((await meta(O)).structure.nodes.length, 1, 'guidance keeps the structure');
  assert.equal((await O.call('PUT', '/api/budget/structure', { nodes: [{ id: 'a', parent: 'zz', title: { en: 'A' } }] })).status, 400); assert.equal((await OPS.call('PUT', '/api/budget/structure', { nodes: [] })).status, 403);
  for (const bad of [null, {}, { ...file, startMonth: '2026-01' }, { ...file, departments: { nope: {} } }, { ...file, regions: 'x' }, { ...file, structure: null }]) assert.equal((await O.call('POST', url, { file: bad })).status, 400, JSON.stringify(bad)?.slice(0, 60));
  const x = await fetch(`${base}/api/budget/cycles/${id}/export.xlsx?lang=ar`, { headers: { cookie: O.cookie } }); assert.equal(x.status, 200); assert.ok((await x.arrayBuffer()).byteLength > 20000);
});

test('a full-size first budget loads: three years, forty branches, 700 lines and 250 employees', async () => {
  const id = (await O.call('POST', '/api/budget/cycles', { name: 'Full size round', startMonth: '2031-01', months: 36 })).body.id, m36 = (x: number) => Array.from({ length: 36 }, (_, i) => x + i / 100);
  const branches = Array.from({ length: 40 }, (_, i) => ({ id: 'fs' + i, name: { en: 'Site ' + i, ar: 'موقع ' + i }, area: { en: 'Area ' + (i % 6), ar: 'منطقة ' + (i % 6) }, ops: { stores: 1, cars: i % 9, own: 3, outsourced: 2 } }));
  const lines = (n: number, item: string) => Array.from({ length: n }, (_, i) => ({ id: 'l' + i, item, region: 'riyadh', branch: 'fs' + (i % 40), desc: 'A line from the plan, row ' + i, amounts: m36(1000 + i) }));
  const file = { kind: 'khitta-budget', source: 'Full size', startMonth: '2031-01', months: 36, regions: [{ id: 'riyadh', name: { en: 'Riyadh', ar: 'الرياض' }, branches }],
    targets: { source: 'Full size', years: ['2031', '2032', '2033'], lines: [{ id: 'rent', name: { en: 'Rent', ar: 'إيجار' }, kind: 'opex', items: ['op_rent'], amounts: [1, 1, 1] }] }, structure: { source: 'x', nodes: [{ id: 'ceo', parent: '', title: { en: 'CEO', ar: 'الرئيس' }, own: 1, outsourced: 0 }] },
    departments: { sales: { lines: lines(200, 'sa_branch_cash') }, operations: { lines: lines(400, 'op_rent') }, procurement: { lines: lines(100, 'pr_gas') },
      hr: { positions: Array.from({ length: 255 }, (_, i) => ({ id: 'E' + i, title: 'Driver E' + i, forDept: 'operations', region: 'riyadh', branch: 'fs' + (i % 40), saudi: i % 5 === 0, headcount: 1, basic: 2000, housing: 500, transport: 500, other: 0, from: 0, to: 35, eosbFullMonth: false, outsourced: i % 3 === 0 })) } } };
  const url = `/api/budget/cycles/${id}/first-budget`, look = await O.call('POST', url, { file, preview: true });
  assert.equal(look.status, 201, JSON.stringify(look.body).slice(0, 300));
  const load = await O.call('POST', url, { file }); assert.equal(load.status, 201, JSON.stringify(load.body).slice(0, 300)); assert.ok(load.body.plan.every((x: any) => x.action === 'fill'));
  // what was loaded can be opened, changed and saved again by hand
  for (const d of ['hr', 'operations']) {
    const s = (await O.call('GET', `/api/budget/cycles/${id}/departments/${d}`)).body.submission; assert.equal(d === 'hr' ? s.body.positions.length : s.body.lines.length, d === 'hr' ? 255 : 400);
    const again = await O.call('PUT', `/api/budget/cycles/${id}/departments/${d}`, { version: s.version, body: { ...s.body, lines: s.body.lines.filter((l: any) => !l.posId) } }); assert.equal(again.status, 200, JSON.stringify(again.body).slice(0, 300));
  }
  const ex = await O.call('GET', `/api/budget/cycles/${id}/explore?scope=latest`); assert.equal(ex.status, 200); assert.ok(ex.body.rows.length > 1200);
  const x = await fetch(`${base}/api/budget/cycles/${id}/export.xlsx?lang=en`, { headers: { cookie: O.cookie } }); assert.equal(x.status, 200); assert.ok((await x.arrayBuffer()).byteLength > 500000);
});
