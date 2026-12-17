# dbml-erd

Zero-dependency **PostgreSQL DDL, DBML, and Prisma** schema parser, bidirectional converter, and standalone SVG ERD renderer — built for local development and GitHub PR diffs.

- **Interactive Web Studio (no login, 100% browser-local)**: [https://dbml.ai/](https://dbml.ai/)
- **Runtime dependencies**: `0` (pure ES modules, Node 18+)
- **Privacy**: Your schema never leaves your machine or CI runner.

> **Domain & Turnkey Acquisition**: The exact-match domain **`dbml.ai`** (prepaid through May 25, 2028) is available for acquisition — **$988 Buy It Now** (or 9-month installments) via [Afternic / GoDaddy](https://www.afternic.com/domain/dbml.ai), or direct inquiry at `1go1ejapan@gmail.com`.

## Quick Start (CLI)

```bash
# Render a standalone SVG ERD from PostgreSQL DDL, DBML, or Prisma
node bin/dbml-erd.mjs examples/01-saas-billing.sql -o erd.svg

# Convert between dialects
node bin/dbml-erd.mjs examples/05-nextauth-teams.prisma --to dbml -o schema.dbml
node bin/dbml-erd.mjs examples/03-ecommerce-inventory.dbml --to postgres -o schema.sql

# Pipe from stdin
cat migrations/schema.sql | node bin/dbml-erd.mjs - --from postgres --to svg > docs/erd.svg
```

## Auto-Render ERDs in GitHub Pull Requests

```yaml
name: Update Schema ERD
on:
  pull_request:
    paths: ["db/schema.sql", "prisma/schema.prisma"]
jobs:
  erd:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npx dbml-erd db/schema.sql -o docs/erd.svg
```

## Programmatic API

```js
import { parseSchema, serializeSchema, renderErSvg } from "./src/schema-engine.mjs";

const { ast, errors } = parseSchema(sqlSource, "postgres");
const dbml = serializeSchema(ast, "dbml");
const svg = renderErSvg(ast);
```

## Included Production Examples (`examples/`)

| File | Dialect | Domain |
| :--- | :--- | :--- |
| `01-saas-billing.sql` | PostgreSQL | Multi-tenant organizations, memberships, subscriptions, invoices |
| `02-double-entry-ledger.sql` | PostgreSQL | Idempotent double-entry accounting ledger |
| `03-ecommerce-inventory.dbml` | DBML | Warehouses, SKUs, stock reservations, order lines |
| `04-rbac-audit-log.sql` | PostgreSQL | Tenant-scoped RBAC roles, permissions, audit events |
| `05-nextauth-teams.prisma` | Prisma | Auth sessions, teams, members, hashed API keys |
| `06-analytics-pipeline.sql` | PostgreSQL | Projects, visitor sessions, page events, goals |
| `07-clinic-scheduling.dbml` | DBML | Clinics, practitioners, patients, appointments |
| `08-code-review-prs.sql` | PostgreSQL | Repositories, pull requests, inline comments, check runs |
| `09-feature-flags.dbml` | DBML | Environments, flags, rollout rules, exposures |
| `10-marketplace-escrow.prisma` | Prisma | Merchants, buyers, listings, orders, escrow holds, payouts |

## Comparison

| Capability | dbml.ai / `dbml-erd` | Hosted SaaS ERD tools |
| :--- | :--- | :--- |
| Works 100% offline / behind NDA | Yes (zero server upload) | No (cloud storage required) |
| Login required to paste & export SVG | No | Usually required |
| PostgreSQL DDL ↔ DBML ↔ Prisma | Yes | Partial / paid tier |
| Zero-dependency CI SVG CLI | Yes (MIT) | Typically paid / heavy |

## Testing

```bash
npm test
```

## License

MIT — core parser, CLI, and interactive web studio at [dbml.ai](https://dbml.ai/) remain permanently free and local.
