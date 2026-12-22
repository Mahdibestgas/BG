import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

export type Tx = Prisma.TransactionClient;

/**
 * A sleeping database closes its connections (Neon free: after 5 idle minutes). Reopen any that sat idle for a
 * minute, so a request never picks up a dead one, and allow time for the database to wake.
 */
export function sleepSafe(url: string): string {
  const u = new URL(url);
  for (const [k, v] of [['max_idle_connection_lifetime', '60'], ['connect_timeout', '20'], ['pool_timeout', '20']]) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
  return u.toString();
}

/**
 * The API's only database client. It connects as cf13_app, which cannot bypass
 * row-level security; boot fails if it could. Company data is reached only
 * through inTenant(), which pins the transaction to one company.
 */
@Injectable()
export class Db extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Db');

  constructor() {
    const url = process.env.DATABASE_APP_URL;
    if (!url) throw new Error('DATABASE_APP_URL is not set');
    super({ datasourceUrl: sleepSafe(url) });
  }

  async onModuleInit(): Promise<void> {
    // a free database may still be waking as the app boots: retry the first connection rather than crash
    for (let i = 0; ; i++) {
      try { await this.$connect(); break; }
      catch (e) {
        if (i >= 10) throw e;
        this.log.warn(`database not ready (try ${i + 1}); retrying in 5s: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    const [role] = await this.$queryRaw<Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    if (!role || role.rolsuper || role.rolbypassrls) {
      throw new Error(`FATAL: connected as "${role?.rolname}", which can bypass row-level security. Use the cf13_app role.`);
    }
    this.log.log(`Database role "${role.rolname}" verified: row-level security is enforced`);
    // No keepalive on purpose: a free Neon database has 100 compute hours a month and must be allowed to sleep
    // when nobody is working. Nothing that runs on a timer or answers a monitor may query the database.
  }

  async onModuleDestroy(): Promise<void> { await this.$disconnect(); }

  /** True when the database answers (wakes it if it sleeps). Only for /api/health/db. */
  async ping(): Promise<boolean> { try { await this.$queryRaw`SELECT 1`; return true; } catch { return false; } }

  /** One transaction, one company. The setting is transaction-local, so it cannot leak to the next request. */
  inTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    }, { timeout: 20_000, maxWait: 20_000 });
  }
}
