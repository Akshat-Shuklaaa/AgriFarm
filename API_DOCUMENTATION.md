# AgriFarm API

All paths below use /api as the base. The API accepts JSON, returns a success boolean and data or an error, and uses the token HttpOnly cookie. Send cookies with requests. For authenticated changes include X-CSRF-Token from login or GET /auth/me. Reauthenticate after a 401. Validation failures and business rule failures normally return 400, permissions return 403, stale edits return 409 and throttling returns 429.

## Account lifecycle

| Method and path | JSON fields or result |
|---|---|
| POST /auth/register | name, organization, email. No role or password. Returns the same acknowledgement for a duplicate email. |
| POST /auth/recover | email. Requests another activation, invitation or recovery link. |
| POST /auth/redeem | token and password. A single-use link expires in 30 minutes. Passwords require at least 10 characters and at most 72 bytes. |
| POST /auth/login | email and password. Sets a 24-hour cookie and returns user and csrfToken. |
| GET /auth/me | Current account, organization and csrfToken |
| POST /auth/logout | Invalidates the session |
| POST /users | Admin invitation with name, email, role. The recipient chooses a password. |
| GET /users | Admin list filtered by search, role or status |
| PATCH /users/{id}/role | role from admin, farm_manager, inventory_manager or worker |
| PATCH /users/{id}/status | status from active or inactive |
| DELETE /users/{id} | Removes another workspace account |
| GET /audit-logs | Admin activity history, optionally filtered by action or entityType |
| PATCH /workspace | Admin workspace rename with name |
| GET /workspace/alerts | Role-filtered stock, task and invoice alerts |

## Records

Use GET and POST on collections and GET, PUT and DELETE on individual records. List requests accept page, limit from 1 to 100, search, sortBy and sortOrder. Send the numeric _version from the fetched row as X-Record-Version on PUT to detect stale forms. Refresh on conflict. JSON field definitions are in backend/src/validation/schemas.ts and backend/src/routes/operations.ts.

| Group | Collections |
|---|---|
| Land | farmers, farms, fields, soil-tests, water-sources, irrigation |
| Crops | crops, crop-varieties, seasons, crop-seasons, harvests |
| Supplies | suppliers, inventory, seeds, fertilizers, pesticides |
| Work | workers, attendance, equipment, maintenance, worker-equipment, tasks |
| Finance | customers, sales, payments, expenses |
| Phone numbers | phones/farmer, phones/supplier, phones/worker, phones/customer support collection GET and POST and item DELETE |

GET /workspace/stock/{id} returns the most recent 50 movements. PATCH the same path with a signed numeric delta and reason to receive or consume stock. Negative balances are rejected. Inventory quantity and unit cannot be edited through a normal PUT. Use a separate item for a different unit.

GET /dashboard/stats returns authorized counts and aggregates. GET /updates streams refresh signals to authenticated browsers via server-sent events. GET /revision returns the workspace revision for reconciliation. GET /health checks database connectivity.

Only authenticated workspace membership determines data access. Do not send an organization ID to select a workspace. The API does not use bearer JWTs or client-selected roles at signup.

## Retry protection

For POST /payments, /sales and /expenses and PATCH /workspace/stock/{id}, send a unique UUID in Idempotency-Key for each logical submission. Retry an uncertain result with the same key, URL and JSON body. For 24 hours a repeated successful request returns its original status and body without another write or audit event. Reusing the key with a different request returns 409. Keys are scoped to the signed-in account and organization. Refresh the record to see changes made after the original request. Apply backend/schema.sql before deploying this version.
