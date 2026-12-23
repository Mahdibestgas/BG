import { createHash } from 'node:crypto';
import { Controller, Get, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { inspect } from '@cf13/workbook';
import { Db } from './db';
import { AppError, Context, isUuid, Roles, str, type Ctx } from './http';

const MAX_BYTES = 8 * 1024 * 1024, KEEP = 10;
const META = { id: true, name: true, version: true, sha256: true, size: true, sheets: true, note: true, uploadedBy: true, uploadedAt: true } as const;

/** The upload itself, read only after the guards have let the person in, and never more than the limit. */
async function body(req: Request): Promise<Buffer> {
  if (!/^application\/octet-stream\b/.test(req.get('content-type') || '')) throw new AppError('not_xlsx');
  if (Number(req.get('content-length') || 0) > MAX_BYTES) throw new AppError('too_large', 413);
  const parts: Buffer[] = []; let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > MAX_BYTES) throw new AppError('too_large', 413); parts.push(c as Buffer); }
  return Buffer.concat(parts);
}

/** The business plan workbook. The server keeps the file and hands the same bytes back; reading and recalculating
 * it is the browser's work, so a change made in the app arrives as one more version, with a note of what was changed. */
@Controller('api/workbooks')
export class WorkbooksController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Get() @Roles('owner', 'finance')
  async list(@Context() ctx: Ctx) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const rows = await tx.workbook.findMany({ orderBy: { version: 'desc' }, select: META });
      const ids = [...new Set(rows.map((r) => r.uploadedBy).filter((x): x is string => !!x))];
      const who = await tx.membership.findMany({ where: { accountId: { in: ids } }, select: { accountId: true, account: { select: { name: true } } } });
      return { ok: true, keep: KEEP, workbooks: rows.map(({ uploadedBy, ...r }) => ({ ...r, by: who.find((w) => w.accountId === uploadedBy)?.account.name || '' })) };
    });
  }

  @Post() @Roles('owner', 'finance')
  async upload(@Context() ctx: Ctx, @Query('name') rawName: unknown, @Query('note') rawNote: unknown, @Query('after') after: unknown, @Req() req: Request) {
    const name = str(rawName, 'name', 200).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ');
    if (!/\.xlsx$/i.test(name)) throw new AppError('not_xlsx');
    const note = rawNote === undefined || rawNote === '' ? null : str(rawNote, 'note', 600);
    const data = await body(req), found = inspect(data);
    if (!found.ok) throw new AppError(found.error!);
    const sha256 = createHash('sha256').update(data).digest('hex');
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const last = await tx.workbook.findFirst({ orderBy: { version: 'desc' }, select: META });
      if (after !== undefined && String(last?.version || 0) !== after) throw new AppError('newer_version', 409);   // someone saved meanwhile
      if (last?.sha256 === sha256) throw new AppError('same_file', 409);
      const w = await tx.workbook.create({ data: { tenantId: ctx.tenantId, name, version: (last?.version || 0) + 1, sha256, size: data.length, sheets: found.sheets, note, data, uploadedBy: ctx.accountId }, select: META });
      await tx.workbook.deleteMany({ where: { version: { lte: w.version - KEEP, gt: 1 } } });
      await tx.auditEntry.create({ data: { tenantId: ctx.tenantId, actorId: ctx.accountId, action: note ? 'workbook_edited' : 'workbook_uploaded', entity: 'workbook', entityId: w.id, changes: { name, version: w.version, size: w.size, sha256, ...(note ? { note } : {}) } } });
      return { ok: true, workbook: w };
    });
  }

  /** The stored bytes, untouched. `save=1` marks a download in the activity log; the app reads the same address to show the sheets. */
  @Get(':id/file') @Roles('owner', 'finance')
  async file(@Context() ctx: Ctx, @Param('id') id: string, @Query('save') save: unknown, @Res() res: Response) {
    if (!isUuid(id)) throw new AppError('not_found', 404);
    const w = await this.db.inTenant(ctx.tenantId, async (tx) => {
      const x = await tx.workbook.findUnique({ where: { id } });
      if (!x) throw new AppError('not_found', 404);
      if (save === '1') await tx.auditEntry.create({ data: { tenantId: ctx.tenantId, actorId: ctx.accountId, action: 'workbook_exported', entity: 'workbook', entityId: id, changes: { name: x.name, version: x.version } } });
      return x;
    });
    const ascii = w.name.replace(/[^A-Za-z0-9 ()&,._-]+/g, '').trim() || 'workbook.xlsx';
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(w.name)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Workbook-Sha256': w.sha256 });
    res.send(Buffer.from(w.data));
  }
}
