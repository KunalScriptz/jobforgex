# AGENTS.md — JobForge

Self-hosted job search command center. Docker Compose monolith with React frontend + FastAPI backend.

## Stack

| Layer | Stack |
|---|---|
| Frontend | React 19 + Vite + React Router 7 + TanStack Query + TailwindCSS + shadcn/ui |
| Backend | FastAPI + SQLAlchemy 2.0 (async) + Pydantic v2 + python-jose |
| DB | PostgreSQL 17 (port 5433), Redis 8 (6380), MinIO (9002/9003) |
| Jobs | Celery + Celery Beat (Redis broker), LaTeX via latex-server (5959) |
| AI | Cerebras `gpt-oss-120b` (main) + DeepSeek (backup), OpenAI-compatible via httpx (`services/llm.py`) |
| Auth | Google OAuth 2.0 + email/password (one account per email, either method) |
| Email | Gmail SMTP (port 465), sent via background daemon thread (not Celery-dependent) |

## Services & Ports

`postgres:5433` `redis:6380` `minio:9002` `latex-server:5959` `backend:5454` `frontend:5173` `pgadmin:5051`

## Production

- Web: `https://jobforge.helixos.pro`, API: `https://jobforgeapi.helixos.pro`
- Nginx routes both via `infrastructure/nginx/jobforge.conf`
- `.env` on server overrides defaults — not committed

## CI/CD

- GitHub Actions on `migration/self-hosted` branch → Oracle Cloud self-hosted runner
- Runner runs `alembic upgrade head` first (while the old containers still serve, so a bad migration aborts the deploy), then `docker compose up -d --build`
- **Never manually restart containers** — the pipeline owns deployments

## Database Migrations

- Schema is owned by **Alembic** (`backend/alembic/`); the old `database/migrations/*.sql` are frozen (vendored as `backend/alembic/baseline_sql/`)
- `backend` runs `alembic upgrade head` on start (`RUN_MIGRATIONS=1`); worker/beat wait for it (`WAIT_FOR_MIGRATIONS=1`)
- Revisions are expand-only (no drops/renames/type narrowing) and idempotent; `jobs.status` is VARCHAR(20)
- New env vars need a `${VAR:-default}` entry in the `x-backend-env` anchor in `docker-compose.yml` and a line in the `.env` heredoc in `.github/workflows/ci.yml`

## Key Files

`backend/app/`
- `config.py` — Pydantic `BaseSettings`, loads `.env` via `dotenv`
- `middleware/cors.py` — `WildcardCORSMiddleware`: `*` becomes regex `.*` for CORS
- `middleware/setup.py` — `X-Frame-Options: DENY` (skipped for `/api/v1/files/stream/` paths)
- `services/auth.py` — bcrypt, Google OAuth, JWT (15min access + 7-day UUID refresh)
- `services/ai.py` — `call_ai()` runs a prompt (`config/prompts/*.yaml`) on the first provider in `AI_PROVIDER_ORDER` that has a key and answers (`services/llm.py`: retries 429/5xx 3×, then moves to the next provider). Structured prompts are listed in `services/ai_schemas.py:OUTPUTS` (one Pydantic model each): they are sent as a forced tool call (`strict` on Cerebras), validated, and returned as JSON text in `content`; prompts describe the task, never a JSON skeleton. A new structured prompt needs an `OUTPUTS` entry (`tests/test_llm.py` checks the strict-schema subset: every field required, `additionalProperties: false`, no `minItems`/`pattern`/`maxLength`)
- `services/email.py` — HTML templates in-file: `welcome`, `account_deleted`, `password_reset`, `digest`
- `tasks/digest.py` — Celery Beat at 7 AM / 6 PM IST (1:30 / 12:30 UTC); **off unless `DIGEST_ENABLED=true`** (task registration was broken until `celery_app.py` got an explicit `include=[...]`, so it never ran before). Per-user opt-out is `users.digest_enabled` (Settings switch + signed unsubscribe link, `/unsubscribe` page); at most one send per workspace per half-day slot (Redis claim); Settings has a "Send me a test digest" button
- `dependencies/workspace.py` — `current_workspace_id` dependency; every non-public route must be authenticated and workspace-scoped (`tests/test_foundations.py` fails on an open route)
- `services/job_state.py` — **the only place a job's status may change** (`change_status`): stamps `applied_at` / `last_reply_at` / `interview_at`, arms `follow_up_at`, writes a `job_events` row. Automated actors (gmail, pipeline, discovery) can only move forward and never touch saved/closed cards. Statuses: wishlist (shown as "Saved"), applied, acknowledged, screening, interview, offer, negotiating, rejected
- `services/job_url.py` — URL normalisation + `url_hash` / `content_hash` / `detect_source`. One posting per workspace (unique `(workspace_id, url_hash)`); `jobs.create_job` raises `DuplicateJobError` (router → 409), the extension endpoint answers `{ok, id, duplicate}`. Changing the normalisation needs a re-hash migration
- `services/metrics.py` + `routers/overview.py` — Overview funnel / per-source reply rates / weekly target / attention, Today, Setup checklist. `GET /jobs/cards` is the slim list for boards (no description); `GET /jobs/` still returns full jobs
- **Admin dashboard** (`/admin`, frontend `pages/admin.tsx` + `components/admin/`): `routers/admin.py` (every route behind `require_admin`; `tests/test_admin.py` fails on an unguarded one) and `services/admin.py` (cross-workspace queries, **metadata and aggregates only, never job/resume content**). Admins come from `ADMIN_EMAILS` (env/secret): `services/auth.py:resolve_role` makes a listed + `email_verified` user `admin` and demotes anyone not listed, at login/refresh. `get_current_user` reads the role from the DB (one PK lookup), so a deleted user's token dies at once and the JWT `role` claim is not trusted. Users get `is_admin` on `GET /users/me`; the sidebar link and `AdminRoute` use it (UI only)
- `services/instance_settings.py` — `instance_settings` key/value (`signup_mode` open|invite|closed, `default_ai_monthly_cap_usd`, `notify_*`) + `signup_allowlist`. `check_signup_allowed` runs only when creating a user (never blocks existing ones; admin emails always pass). Blocked Google signups redirect to `/auth?error=closed|not_invited`
- `services/ai.py:check_ai_budget` — monthly per-workspace cap (`workspaces.admin_ai_cap_usd`, else instance default; admins exempt), enforced after `check_entitlement` in `routers/ai.py:_guard_ai_use` (429). `_call_ai` writes failed calls to `ai_failure_log` through its own session (the request session is rolled back on error). `workspaces.monthly_budget_usd` is the user's own reminder, not this cap
- `services/health.py` — sync dependency checks (Postgres/Redis/MinIO/latex/Celery/AI key/SMTP) with a hard per-check deadline; shared by `GET /admin/health` and the daily summary
- Admin emails go **only** to `ADMIN_EMAILS` (`services/email.py:notify_admins_background`): instant new-signup / blocked-signup alert (`routers/auth.py`) and `tasks/admin_digest.py` daily summary (beat at 12:30 UTC whenever `ADMIN_EMAILS` is set, independent of `DIGEST_ENABLED`; once a day via Redis claim; toggles in Admin, Access). Admin hard-delete does not remove MinIO PDFs (same as self-service deletion)
- **Discovery** (`/discovery`, frontend `pages/discovery.tsx` + `components/discovery/`; **off unless `FEATURE_DISCOVERY=true`**, which gates UI, `/api/v1/discovery/*` (404 when off) and the beat schedule; each workspace also opts in via `workspace_settings.discovery_enabled`). Scrapes job boards into a per-workspace inbox (`discovered_jobs`), saved searches in `discovery_searches` (migration `0005_discovery`). Layout: `services/discovery_sources/` is the adapter layer (`DiscoverySource` protocol in `base.py`, registry in `__init__.py`; `jobspy_source.py` is the **only** module that imports `jobspy`, one board per call, NaN cleaned, proxy creds redacted); `services/discovery.py` (sync, runs in Celery: validate, run sources isolated, dedupe, keyword score, cleanup), `services/discovery_scoring.py` (batched DeepSeek fit score; descriptions are untrusted: delimited, reply validated, ids/scores clamped; stops on `check_ai_budget`), `services/discovery_inbox.py` + `routers/discovery.py` (async API; "Add" goes through `ingest_job(actor="discovery")`, dismissed/added rows are kept so nothing is suggested twice), `tasks/discovery.py` (daily `run_all_discovery` 02:30 UTC with a per-workspace-per-day Redis claim, `run_discovery_for_workspace` for "Run now" (4/h), `cleanup_discovery` drops `new` rows after `DISCOVERY_RETENTION_DAYS`). Tasks route to the `discovery` queue, consumed only by the dedicated `celery-discovery` compose service (`-Q discovery --concurrency=1`); the general worker has no `-Q` and never sees them. Env: `FEATURE_DISCOVERY`, `DISCOVERY_PROXIES` (secret, comma-separated, never log), `DISCOVERY_AI_MAX_PER_RUN`, `DISCOVERY_RETENTION_DAYS`. JobSpy: Indeed/Glassdoor need `country` (else USA), Naukri is India-only (`validate_search`), LinkedIn ignores the remote filter; the country list in `countries.py` is static and `tests/test_discovery.py` fails if it drifts from JobSpy. Add dependencies with `uv add` (never pip)
- `FEATURE_PIPELINE` / `FEATURE_GMAIL` — flags returned by `GET /workspace/features`; the sidebar hides pages whose flag is off
- **Gmail connector** (`/gmail`, frontend `pages/gmail.tsx`, Emails tab in `job-detail-dialog.tsx`; **off unless `FEATURE_GMAIL=true`**, which gates UI, `/api/v1/gmail/*` (404 when off) and the 15-min beat `app.tasks.gmail.sync_all_gmail`). Scope `gmail.readonly` only, one mailbox per workspace (`gmail_connections`, refresh token Fernet-encrypted with `GMAIL_TOKEN_KEY` or a key derived from `JWT_SECRET`), emails in `email_signals` (migration `0006_gmail`; bodies never stored, non-job mail keeps only its id). `services/gmail_api.py` (OAuth with signed `state`, Gmail REST via httpx, MIME to text), `services/gmail_sync.py` (backfill `GMAIL_BACKFILL_DAYS` then history API, header keyword filter, batched `gmail_triage` structured prompt with only the tracked jobs whose company appears in the batch, `decide()` rules, `change_status(actor="gmail")` at >= `GMAIL_AUTO_CONFIDENCE`, budget check per batch, `GMAIL_AI_MAX_PER_RUN` cap with `pending` rows), `services/gmail_inbox.py` (status, review/suggested/updates lists, confirm/dismiss/add/undo, disconnect revokes at Google). `GET /api/v1/gmail/callback` is public (state is the credential). Redirect URI defaults to `GOOGLE_REDIRECT_URI`'s host + `/api/v1/gmail/callback` and must be listed on the Google OAuth client. Unverified Google apps: max 100 users; Testing mode expires refresh tokens after 7 days. Tests: `tests/test_gmail.py`
- `config/prompts/pdf_to_latex.yaml` — full JobForge LaTeX template skeleton for PDF import

`frontend/src/`
- `lib/filenames.ts` — **single source of truth** for `extractResumeName()` and `tailoredDocFilename()`. Both `generate.tsx` and `job-detail-dialog.tsx` import from here. No duplicates.
- `components/page-title.tsx` — sets `document.title = "JobForge | Section"` per route
- `context/auth-context.tsx` — JWT in localStorage, auto-refresh via Axios interceptor

## Auth Gotchas

- Google OAuth users have `password_hash=""` — login checks this before bcrypt to avoid "Invalid salt"
- Frontend callback: `new_user=1` param routes to `/onboarding`, otherwise `/jobs`
- `/auth` offers Google and email/password (sign in, create account, forgot password); `/auth/reset-password` and `/auth/verify-email` are the emailed-link pages
- **One account per email** (lookups are case-insensitive via `services/auth.py:get_user_by_email`, new emails stored lowercase). `/register` never attaches a password to an existing account (409, takeover risk); a Google user gets a password only through the forgot-password link, which also marks the email verified and revokes all sessions. Google sign-in on an existing email links to that row (all data kept) but **drops the password and sessions if the email was never verified** (pre-hijacking), and refuses to link if Google says the email is unverified
- Settings "Sign-in & password" card: `PUT /users/me/password` (`services/auth.py:set_password`) sets a first password on a Google account (signed-in session + verified email is enough) or changes one (needs the current password); either way it revokes all sessions, returns fresh tokens for this one, and emails `password_changed`. `GET /users/me` returns `has_password` / `google_linked`
- Rate limits (Redis, fail open): login 10/15 min, register 5/h, forgot-password 3/h, all per email; set-password 5/15 min per user. Tests: `tests/test_auth_db.py`

## Onboarding

- Step 1: workspace name → `onboarding_step=2`
- Step 2: upload base LaTeX resume (paste textarea OR import PDF)
- On finish: POST `/api/v1/workspace/onboarding?step=4&complete=true` returns `{ok, step, complete}`
- Resumes page: if no base resume, shows "Complete your setup" button → `/onboarding`

## Filename Convention

`FirstName_LastName_Company_Role_DocumentType.pdf`
- `lib/filenames.ts` handles all naming — extract from `\textbf{\Huge ...}`, `\name{}`, `\resumeName{}` patterns

## PDF Preview

- `LatexPreview` component: compiles LaTeX → base64 blob URL (in-memory cache)
- Job detail dialog: fetches PDF via XHR with Bearer token, creates blob URL for iframe

## Chrome Extension

- Manifest V3 in `extension/`
- Saves jobs via `POST /api/v1/extension/jobs` with `jfx_` prefixed token
- Tokens SHA-256 hashed, generated in Settings
- `CORS_ORIGINS` must include `*` for `chrome-extension://` origin to pass preflight
- Fallback host: `https://jobforgeapi.helixos.pro`

## Billing

- No usage limit: `ai_service.check_entitlement()` allows every workspace (the old 2-app free trial was removed; `workspaces.trial_apps_limit` is now unused)
- Payments were removed: no billing/webhook routes, no paywall, no `RAZORPAY_*` settings (see git history). `/billing` redirects to `/jobs`. The `plans`, `geo_pricing`, `subscriptions` and `payment_events` tables and models stay (expand-only schema); signup still writes a `free` subscription row

## Email Sending Pattern

```python
# For critical user-facing emails (welcome, account_deleted) — use background thread:
_send_email_background(user_email, "welcome", frontend_url=url)
# Located in routers/auth.py — runs SMTP in daemon thread, no Celery needed
```
