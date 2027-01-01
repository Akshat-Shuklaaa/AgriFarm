# AgriFarm

AgriFarm helps a farm team record land and crops, schedule work, track supplies and follow a harvest through sale and payment. Each signup creates a private organization. An administrator can invite teammates and assign roles. A login belongs to one organization.

[Local setup and operations](WORKSPACES.md) · [Deployment](DEPLOYMENT.md) · [API notes](API_DOCUMENTATION.md)

## Try it locally

Use Docker Compose v2 with Linux containers. Run these commands from this directory.

```sh
docker compose up -d --build
docker compose ps
```

Open http://localhost:3000 and choose **Create a workspace**. The development configuration sends mail to a private file inside the API container. Read the last message on your machine.

```sh
docker compose exec backend tail -1 /tmp/agrifarm-inbox.jsonl
```

Open its URL in the same browser, choose a password and sign in. Never share the mailbox. Links expire after 30 minutes and work once. If a message has not arrived, wait a few seconds. Request another link from the sign-in screen if necessary.

1. Register a farmer, then link a farm to the farmer and a field to the farm.
2. Create a crop and season. Link them to the field using a crop season, then record a harvest.
3. Add a customer and sell part of the lot. Check the unsold quantity. Record the customer's payment separately.
4. Add a supplier and inventory item. Open **View Details** to record receipts or usage and review movement history.
5. Add workers and assign tasks in **Work schedule**. Worker records describe people working on the farm. **Team & access** controls who can sign in.
6. Review balances, alerts and reports. Export CSV or print to PDF from Reports.

Use `docker compose down` to stop development services and retain volumes. The development database password and mail file are for local use only.

## Project layout

- The Next.js frontend is in `frontend`. The Express API and integration tests are in `backend`.
- PostgreSQL stores accounts, organizations, JSONB records, indexed relationships, movements and activity history. Redis stores sessions and login counters and delivers update signals.
- The original coursework documentation is under `legacy`. Earlier DA2/DA3 submissions, seed utilities and legacy tests remain as reference material. The new setup replaces their deployment and authentication instructions.
