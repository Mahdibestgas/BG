import { Controller, Get, Inject, Header } from '@nestjs/common';
import type { Response } from 'express';
import { Res } from '@nestjs/common';
import { Db } from './db';
import { Public } from './http';

/**
 * A public, unauthenticated liveness check. A free uptime monitor (UptimeRobot, cron-job.org, …) pings this
 * every few minutes: the request keeps the free web service awake, and the SELECT 1 keeps the database warm,
 * so neither idle-sleeps. Returns 200 when the database answers, 503 otherwise. No company data is exposed.
 */
@Controller('api')
export class HealthController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Public() @Get('health') @Header('Cache-Control', 'no-store')
  async health(@Res() res: Response) {
    const db = await this.db.ping();
    res.status(db ? 200 : 503).json({ ok: db, service: 'cf13-api', db, time: new Date().toISOString() });
  }

  // a second name some monitors and platforms expect
  @Public() @Get('healthz') @Header('Cache-Control', 'no-store')
  async healthz(@Res() res: Response) { return this.health(res); }
}
