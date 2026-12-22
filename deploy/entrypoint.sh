#!/bin/sh
# On every start: apply database migrations, re-apply the row-level security rules, then run the API.
set -e
# hosts that give one database URL and random secrets (Render): derive the app login and hex keys
if [ -z "$DATABASE_APP_URL" ] || [ -z "$APP_DB_PW" ]; then
  eval "$(node /app/deploy/render-env.mjs)"
fi
cd /app/apps/api
# A free database can be asleep and waking when the app boots. Retry rather than crash: this prevents the
# restart loop that leaves the service stuck on Render's "waking up" screen, and it self-heals once the
# database answers. Up to 12 tries, 10s apart (about two minutes).
n=0
until npx prisma migrate deploy; do
  n=$((n + 1))
  [ "$n" -ge 12 ] && { echo "database still unreachable after $n tries; giving up so Render restarts the service"; exit 1; }
  echo "database not ready yet (try $n/12); waiting 10s for it to wake..."
  sleep 10
done
npx tsx prisma/harden.ts
exec npx tsx src/main.ts
