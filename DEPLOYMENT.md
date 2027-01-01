# AgriFarm deployment

Use the production Compose file on a Linux host with Docker Compose v2. It serves one HTTPS site through Caddy. It expects an external PostgreSQL database, an isolated Redis instance and a verified Resend sender. Only the proxy publishes ports. Production and staging must have independent data stores and credentials.

## 1. Provision infrastructure

- Point the chosen domain to the host. Allow inbound TCP 80 and 443. Keep database endpoints private. Enable encrypted backups and point-in-time recovery, and set provider alerts for capacity, errors and connection saturation.
- Provision PostgreSQL 16 or newer with a migration principal that can create roles, grant memberships and own the schema. Use a dedicated cluster or review existing cluster-wide role names. Restrict schema creation to owners. Require TLS with certificate verification.
- Provision Redis 7 with TLS and authentication. Allow sessions, expiry, counters, scripting and channel access for workspace change notifications. Use a dedicated instance because Redis Pub/Sub channels span logical databases.
- Verify the sender domain with Resend. Use an API key restricted to sending from that domain. Keep secrets in a protected deployment environment outside source control.

## 2. Initialize PostgreSQL

From backend run `npm ci`, then `node migrate.mjs` with DATABASE_URL set to the owner connection. Apply this before starting any API instance. For the initial login, use an interactive owner psql connection.

```sql
ALTER ROLE agrifarm_api LOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER;
\password agrifarm_api
```

The service uses agrifarm_api for identity lookup and switches to agrifarm_workspace within authenticated transactions. The latter role has row-level policies keyed to the authenticated organization. Never grant the service login ownership, superuser or bypass privileges. Test the restricted role before accepting users. Pilot accounts created before verification was introduced need a new email link.

## 3. Start staging

Copy deploy/.env.example to deploy/.env and set the bare DOMAIN, runtime DATABASE_URL, REDIS_URL, MAIL_FROM and RESEND_API_KEY. Encode special characters in database URLs. Environment variables take precedence over Compose env files, so ensure no owner URL is inherited. Avoid printing resolved secrets.

```sh
chmod 600 deploy/.env
docker compose --env-file deploy/.env -f compose.production.yml config -q
docker compose --env-file deploy/.env -f compose.production.yml up -d --build
docker compose --env-file deploy/.env -f compose.production.yml ps
```

The API expects exactly one trusted reverse proxy. If changing the topology, configure the trust boundary accordingly. The web build calls /api on the same origin. Caddy streams /api/updates without exposing records in notifications. Monitor /api/health from outside the host. The readiness probe checks PostgreSQL and Redis. Monitor mail retries separately using the owner query below and the sender's delivery dashboard.

```sql
SELECT count(*) FILTER (WHERE attempts >= 5) AS failed,
       count(*) FILTER (WHERE mail_due < now() - interval '5 minutes') AS delayed
FROM accounts;
```

## 4. Launch checks and rollback

1. Verify TLS and run signup, invitation, password recovery, role change, stock and sale tests with approved staging addresses. Confirm mail delivery and link expiry. Confirm the second browser receives updates. Do not use the local test inbox in production.
2. Check tenant access tests, monitoring and backup restore. Review local privacy, retention and invoicing obligations. Test load against production-sized staging data. The single-host deployment is not highly available.
3. Freeze writes during imports and schema changes. Record the image tags and database recovery point. Keep the prior service isolated for rollback. Reconcile totals after migration and before directing live traffic.
4. On failure, stop writes, restore into an isolated database if necessary and point the matching previous application release at its compatible database. Reconcile any writes made after the recovery point before reopening.

Development Compose uses a sample password and local mail file. Keep it on localhost. In environments with an HTTPS inspection proxy, the Dockerfiles accept an optional BuildKit build secret named npm_ca containing a trusted CA certificate. It is mounted only during package installation.
