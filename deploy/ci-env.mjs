// GitHub Actions only: writes the .env the API tests need. The database lives for one run and trusts local
// connections, and the app keys are random each time, so nothing here is a secret and nothing is stored.
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

if (!process.env.GITHUB_ACTIONS) { console.error('for GitHub Actions only: it would overwrite your .env'); process.exit(1); }
const hex = (n) => randomBytes(n).toString('hex');
const url = (user) => { const u = new URL('postgresql://127.0.0.1:5432/cf13'); u.username = user; return u.toString(); };
const values = { APP_DB_PW: hex(24), SESSION_KEY: hex(32), DATABASE_URL: url('postgres'), DATABASE_APP_URL: url('cf13_app') };
writeFileSync(new URL('../.env', import.meta.url), Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
