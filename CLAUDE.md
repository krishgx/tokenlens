# TokenLens — Claude Code Context File

## Project
AI cost governance SaaS. Proxy gateway + analytics dashboard.
Stack: TypeScript monorepo. Hono gateway / Next.js 15 web / BullMQ worker.
DB: ClickHouse (analytics) + PostgreSQL (users/config) + DragonflyDB (cache/queues).

## Monorepo structure
```
tokenlens/
├── gateway/          ← Hono proxy (port 8787)
├── web/              ← Next.js 15 dashboard (port 3000)
├── worker/           ← BullMQ async processor (port 3001)
└── packages/shared/  ← Drizzle schema, ClickHouse client, types
```

## Critical conventions
- Layering: Route → Service → Repository → DB. Never skip layers.
- tRPC for dashboard UI calls. REST for public gateway API. Same service layer underneath.
- ClickHouse = request logs only. Postgres = users/keys/workspaces/config.
- All async work goes in BullMQ jobs — never block request handlers.
- Virtual keys encrypted AES-256-GCM. Real provider API keys never logged.
- DragonflyDB is the cache/queue. Never call it "Redis" in code or comments.
- ALWAYS run tests after changes: `bun test --cwd [package]`

## Gateway middleware chain (exact order — do not reorder)
1. `requestIdMiddleware` — nanoid, sets `c.set('requestId')` + header `X-Request-Id`
2. `rateLimiter` — DragonflyDB sliding window
3. `requestValidator` — Zod body shape + SSRF IP check
4. `virtualKeyResolver` — DragonflyDB cache → Postgres decrypt → `c.set('ctx')`
5. `budgetEnforcer` — INCRBYFLOAT check → 429 BEFORE provider call
6. `providerProxy` — actual LLM call (stream or JSON)

After response: async log push to DragonflyDB queue (non-blocking)

## Cache key registry (DragonflyDB)
- `vk:{virtualKeyId}` — resolved key context (provider key stored encrypted, decrypted per request), TTL 300s
- `spend:key:{YYYYMM}:{virtualKeyId}` — monthly spend counter, TTL 35d
- `spend:ws:{YYYYMM}:{workspaceId}` — workspace monthly spend, TTL 35d
- `wscap:{workspaceId}` — workspace budget cap, TTL 300s
- `alert:sent:{virtualKeyId}:{configId}:{YYYYMMDDHH}` — per-key alert dedup, TTL = config cooldown
- `alert:sent:ws:{workspaceId}:{configId}:{YYYYMMDDHH}` — workspace alert dedup, TTL = config cooldown
- `alert:sent:anomaly:{virtualKeyId}:{configId}:{YYYYMMDDHH}` — anomaly alert dedup, TTL = config cooldown
- `rl:{ip}:{minute}` — rate limit window

## Current build state
Day 19 complete.
Done: monorepo scaffold, docker-compose, Drizzle+ClickHouse schema, Zod env validation, GitHub Actions CI, Hono gateway with full middleware chain, OpenAI/Anthropic/Gemini providers, KeyVault, virtualKeyRepo (+ updateBudget), WorkspaceContext, proxyHandler, streamHandler, buildIngestionJob, BullMQ ingestionQueue, pricingRepo (cache→regex match), costCalculator (pure), ClickhouseWriter (buffer+flush 2s/200), ingestionProcessor, worker/src/index.ts (SIGTERM graceful shutdown), Better Auth (email+password+Google OAuth), workspaceRepo, auth pages (login/register), protected dashboard layout, WorkspaceProvider, tRPC v11 (protectedWorkspaceProcedure, cost router, virtualKey router), ClickHouse query service (getDailySpend/getTopModels/getSummaryStats), TRPCProvider in dashboard layout, /dashboard/keys page (create/list/delete with reveal dialog), DashboardNav sidebar, dashboard analytics UI (SummaryCards + DailySpendChart + TopModelsTable + URL-synced date range via nuqs).
Working: 47 gateway / 23 shared / 5 worker tests passing, tsc clean on all packages.
Broken/stubbed: none — budgetEnforcer now does atomic INCRBYFLOAT reserve-then-check (worker adjusts estimate to actual via adjustSpend). Gateway env TRUST_PROXY_HEADERS gates forwarding-header trust for rate limiting (default false). ClickHouse virtual_key_id stores hashVirtualKeyId() digest, never the raw tl-vk token. Provider-chain hardening: Gemini key sent via x-goog-api-key header (never URL; model URL-encoded), vk:* cache keeps provider key encrypted (decrypt per request), upstream error statuses map to generic 502 (429 passes through), mid-stream upstream error events replaced with generic SSE event. tRPC router hardening: virtualKey create/delete/updateBudget are admin-only, errorFormatter masks INTERNAL_SERVER_ERROR messages + strips stacks, repos throw AppError subclasses (ValidationError → BAD_REQUEST via rethrowAsTRPC in workspace router), invite emails lowercased, ids validated .uuid(), budget router logic lives in @tokenlens/shared/services/budgetStatusService. Worker hardening: all job payloads Zod-validated (schemas in @tokenlens/shared/queues/types, types inferred), AlertJobData/AnomalyJobData are discriminated unions (budget_sweep + scope:'all' broadcasts, no more '_' sentinels), anomaly fan-out goes to anomalyQueue (was silently no-oping on alertQueue), anomaly ClickHouse queries use hashVirtualKeyId digests, alert webhooks SSRF-guarded (@tokenlens/shared/services/ssrfGuard: DNS-resolve + private-IP block + redirect:'error'; config-time literal-host check in alertConfig router), alert emails HTML-escaped, queues have defaultJobOptions (attempts 3, exp backoff, removeOnComplete/Fail caps), budget-sweep recurring job added (budget alerts previously had no producer). Run `bunx better-auth migrate` in web/ before first use to create ba_* tables.
Shared subpath exports: @tokenlens/shared/keyVault, @tokenlens/shared/virtualKeyRepo, @tokenlens/shared/pricingRepo, @tokenlens/shared/clickhouse/writer, @tokenlens/shared/clickhouse/queries, @tokenlens/shared/queues/definitions, @tokenlens/shared/queues/types, @tokenlens/shared/workspaceRepo, @tokenlens/shared/workspaceMemberRepo, @tokenlens/shared/alertConfigRepo, @tokenlens/shared/inviteRepo, @tokenlens/shared/services/budgetService, @tokenlens/shared/services/budgetStatusService, @tokenlens/shared/services/ssrfGuard.
Next session: request logs table (Developer View) — Day 20

## Local demo runbook (added 2026-12-03)
- Start everything: `bun run demo` (= `scripts/demo.sh up`). Status: `bun run demo:status`. Refresh demo data: `bun run demo:seed`. Stop apps: `bun run demo:down`.
- Web runs on http://localhost:3200 (3000 and 3100 belong to other local projects), gateway on 8787.
- The `.env` files point at default ports 5432 / 6379, which other projects' containers use. TokenLens data containers (`tokenlens-alt-*`) publish Postgres 15432, ClickHouse 18123, DragonflyDB 16379; `scripts/demo.sh` passes those in. Plain `bun dev` would hit the wrong databases.
- Demo login is in `demo-account.local` (git-ignored). Demo data comes from `packages/shared/src/db/seedDemo.ts` (real rows, caps sized from the trailing 30 days).
- No real provider key and no email key are configured locally: gateway calls end in a generic 502 (and are logged as failed), invites are shared by "Copy link".

## State after the 2026-12-03 demo-readiness pass (uncommitted at time of writing)
- Fixed: request logs reach ClickHouse (timestamp format), blocked (429) and failed (502/499) requests are logged with exact spend accounting, key delete and cap changes apply immediately (cache invalidation), `tl-vk-<uuid>` and bare uuid tokens both accepted, 2 MiB body limit, streamed requests metered for all three providers, latency stats count served requests only, free tier quota counts served requests only.
- Fixed: invites work without email (copyable link), login/register honour `?callbackUrl=`, sign-up name is stored, active workspace cookie `tl_ws` + sidebar workspace switcher, explicit "Accept invite" step, server-side CSV export at `GET /api/export/requests`, readable form errors, gateway URL from `NEXT_PUBLIC_GATEWAY_URL`, chart label fixes.
- Tests: gateway 134 / shared 128 / web 121 / worker 37, tsc clean.
- Known gaps, deliberately left (local demo only, owner's call on 2026-12-03): a key's secret equals its database id and `virtualKey.list` returns it to every member; admin controls are visible to members (server rejects with "Admin role required"); nobody can be promoted to admin; sign-up has no email verification; ClickhouseWriter drops rows during a long ClickHouse outage; a stale second tab acts on the newly active workspace; interrupted streams cost $0; Gemini streaming is not real SSE; plan limits on the Billing page are not enforced; no phone layout for the dashboard; provider 429s count as "blocked"; model pricing rows cover older models only (unpriced models log $0).

## Do not touch
- `packages/shared/src/db/schema.ts` — only via drizzle-kit migrate
- `gateway/src/providers/*` — follow existing provider module pattern exactly
- `.env*` files — never commit, always use `.env.example`

## Test commands
```bash
bun test               # all packages
bun test --cwd web     # web only
bun dev                # start all (docker compose up first)
```
