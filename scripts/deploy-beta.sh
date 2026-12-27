#!/usr/bin/env bash
# Deploys ONLY the free beta Worker and its own D1 database. Refuses any other target.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
node -e '
const c=JSON.parse(require("fs").readFileSync("apps/beta/wrangler.jsonc","utf8")),a=JSON.parse(require("fs").readFileSync("tob-resources.json","utf8")).beta,d=c.d1_databases;
const bad=c.name!==a.worker||d.length!==1||d[0].database_id!==a.d1_id||d[0].database_name!==a.d1_name||c.routes||c.route||c.env;
if(bad){console.error("BLOCKED: beta config does not match tob-resources.json");process.exit(1)}'
[ "$(node -p 'require("./package.json").name')" = tob-ai ] || { echo "BLOCKED: wrong project"; exit 1; }
npm run -s build:d1
cd apps/beta
export CLOUDFLARE_ACCOUNT_ID="$(node -p 'require("../../tob-resources.json").beta.cloudflare_account_id')"
CI=1 npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
# In Cloudflare Workers Builds the code is set separately, so it never appears in build logs.
if [ -z "${WORKERS_CI:-}" ] && ! npx wrangler secret list 2>/dev/null | grep -q BETA_INVITE_CODE; then
  CODE="BETA-$(node -p 'require("crypto").randomBytes(6).toString("hex").toUpperCase()')"
  printf '%s' "$CODE" | npx wrangler secret put BETA_INVITE_CODE >/dev/null
  echo "Invitation code (share only with testers): $CODE"
fi
