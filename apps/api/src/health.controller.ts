import { Controller, Get, Header, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Db } from './db';
import { Public } from './http';

/**
 * Public checks, no company data. Monitors ping /api/health every few minutes to keep the free web service awake;
 * it must never query the database, or the free database could not sleep and would use up its monthly hours.
 * /api/health/db is for a person who wants to know whether the database answers: do not put a monitor on it.
 */
@Controller('api')
export class HealthController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Public() @Get(['health', 'healthz']) @Header('Cache-Control', 'no-store')
  health() { return { ok: true, service: 'cf13-api', time: new Date().toISOString() }; }

  @Public() @Get('health/db') @Header('Cache-Control', 'no-store')
  async database(@Res() res: Response) {
    const db = await this.db.ping();
    res.status(db ? 200 : 503).json({ ok: db, db, time: new Date().toISOString() });
  }
}
