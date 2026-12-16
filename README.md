# Nexora

An adaptive practical computer-skills learning platform for learners aged 10-18. A student works through lessons and activities; the server grades the answers, measures time and hints itself, and updates that student's skill mastery from the evidence, so the next thing they see is chosen by what they actually did.

This repository is the API. It is being built module by module by a small team.

## What is here today

- **The full PostgreSQL data model** (`prisma/schema.prisma`): 33 tables covering accounts, parent-student links, curriculum, lessons, activities, attempts, skill mastery, subscriptions, payments and audit logging.
- **A baseline migration and seed data** (`prisma/migrations`, `prisma/seeds`), loaded by `npm run db:seed`.
- **The agreed OpenAPI contract** (`docs/openapi.yaml`), which is the spec the endpoints are implemented against. Swagger UI serves it at `/api-docs`.
- **Docker Compose** for PostgreSQL and Redis, and **GitHub Actions CI** that starts both services, applies the migrations, checks the database and regenerates the OpenAPI document on every pull request.

The Express app and server are wired up; the route modules land as separate pull requests.

## Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node.js 22, TypeScript, Express 5 |
| Database | PostgreSQL 17, Prisma 7 (`@prisma/adapter-pg`) |
| Cache | Redis 7 |
| Auth | JWT access tokens, opaque rotating refresh tokens |
| Validation | Zod |
| Docs | OpenAPI 3 served through Swagger UI |
| CI | GitHub Actions with PostgreSQL and Redis service containers |

## Run it locally

Requirements: Node.js 22 or newer, Docker, and npm.

```bash
git clone https://github.com/Ramymohamed1/Nexora.git
cd Nexora
npm ci

docker compose up -d          # PostgreSQL on localhost:5433, Redis on 6379
cp .env.example .env          # then uncomment the docker compose DATABASE_URL line

npm run db:generate           # Prisma client
npm run db:deploy             # apply the migrations
npm run db:seed               # achievements and curriculum seed data
npm run dev                   # API on :3000, Swagger UI at /api-docs
```

If you already run PostgreSQL on 5432, use the first `DATABASE_URL` in `.env.example` instead of the compose one.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Start the API with `tsx watch` on port 3000 |
| `npm start` | Start the API without watching |
| `npm run db:generate` | Generate the Prisma client |
| `npm run db:deploy` | Apply pending migrations |
| `npm run db:seed` | Load the SQL seed files in `prisma/seeds` |
| `npm run db:check` | Connect to the database and count users |
| `npm run openapi` | Regenerate `docs/openapi.yaml` from the code |

## Contributing

Work on a branch and open a pull request; `main` stays deployable. The CI job runs `npm ci`, generates the Prisma client, applies the migrations against a fresh PostgreSQL, checks the connection and regenerates the OpenAPI document, so a red check means something in the change does not run.

## Licence

ISC. See [LICENSE](LICENSE).
