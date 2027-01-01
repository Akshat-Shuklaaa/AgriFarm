# Workspace operations

## Run without Docker

Use Node 24, PostgreSQL 16 or later and Redis 7. Prepare an empty database and use a migration login with permission to create roles. Install dependencies and initialize the schema.

```sh
npm ci --prefix backend
npm ci --prefix frontend
cd backend
cp -n .env.example .env
# Set DATABASE_URL and REDIS_URL in .env before running the next command.
node migrate.mjs
npm run dev
```

In a second terminal run `npm run dev:frontend` from the repository root. The development inbox defaults to /tmp/agrifarm-inbox.jsonl. Production requires a separate API role and email configuration.

## Verify changes

Run `npm run typecheck` at the root. This checks the backend and builds the frontend. For API tests use a disposable local database and Redis database with NODE_ENV=test, no Resend key, and a private TEST_INBOX path shared by the test process and API. Start the API and run `npm run test:auth` from the root. The test creates persistent sample records. Set LOAD_TEST=yes for 180 additional reads from 12 concurrent clients. The workflow in .github/workflows/checks.yml shows a clean setup.

## Move existing business records

The importer assumes **one organization per isolated Redis source**. The old shared indexes cannot identify the rightful owner. Confirm ownership and split mixed sources before import. Accounts, sessions and legacy audit history are excluded. Invite people again. Use a dedicated read-only Redis snapshot and an empty target workspace with a verified owner. Find the UUID from the owner's authenticated /api/auth/me response under data.user.org.

Use a maintenance window with no writes. Set DATABASE_URL to the maintenance login, LEGACY_REDIS_URL to the snapshot and ORG to the target UUID. In backend run

```sh
npm run build
node transfer.mjs redis "$ORG"
```

The default run scans indexes, checks keys, validates the 28 original entity types in dependency order, runs constraints and rolls back. Review all counts, units, balances and any unmapped keys against the original. Bad links, unindexed rows, invalid amounts or missing required fields must be reconciled in a copy first. This tool expects the repository's hash prefixes and numeric IDs. It does not import Oracle tables or infer missing records.

After a verified backup, apply the validated import with `node transfer.mjs redis "$ORG" --apply`. It refuses an occupied workspace. Check counts, relationship lists, inventory and financial totals before reopening writes. An unsuccessful import rolls back its data. Preserve the old source and restore to a separate database if reconciliation fails.

## Backup and restore

Use encrypted provider backups and point-in-time recovery for production. The portable export is an additional offline copy. Stop writers, including the mail worker. Run as schema owner from backend after building. Keep backups outside the source tree and encrypt them at rest. They contain personal data and password hashes.

```sh
node transfer.mjs backup /secure/agrifarm.jsonl
# Use a separate empty database for the following commands.
DATABASE_URL="$RESTORE_DATABASE_URL" node migrate.mjs
DATABASE_URL="$RESTORE_DATABASE_URL" node transfer.mjs restore /secure/agrifarm.jsonl
```

Restore requires the same schema version, checks the file checksum, refuses populated tables, restores sequences, clears pending mail and invalidates old sessions by advancing account versions. Compare table counts and accounting totals before switching connections. Use a clean Redis instance and reissue any outstanding invitations through the recovery screen. Rehearse recovery regularly.

## Operating limits

One organization may manage many farms. Permissions apply across the organization. Workers with task access see the organization's schedule. A team's user account and a worker record are separate. Payments marked paid or completed count as receipts. Pending and failed payments do not. A pending sale reserves stock. A cancelled sale releases it. A sale with money collected must be reconciled before cancellation. Invoice totals use INR and round to two decimals. Dashboard harvest totals cover kg entries only. Cash flow equals collected payments less entered expenses. It excludes accruals, tax and unrecorded payroll. Printed invoices are basic record copies, not certified tax invoices.

Writes are serialized per organization. Record forms send versions to prevent stale saves. Live update signals refresh visible dashboards and entity lists with a ten-second reconciliation check. Alerts refresh separately every 30 seconds. Large reports and relationship menus load all pages into the browser. Benchmark with representative data before increasing user or record volume.

## Optional browser test

Run from the repository root with a disposable development Compose stack and Python Playwright with Chromium installed. Run `python3 tests/browser.py`. The test reads the development inbox using Docker Compose and creates a workspace with example.org data. For a non-container setup set TEST_INBOX to the local file path and WEB_URL to the local frontend URL. Set CHROMIUM_PATH to use an installed Chromium binary.

The recovery test in backend/recovery.test.mjs requires disposable copies only. Use a populated test database, a fresh RESTORE_DATABASE_URL database and an empty LEGACY_REDIS_URL instance. It writes synthetic records, compares restored data and checks Row Level Security with unfiltered queries. Run from backend after the API suite. See the workflow for commands.
