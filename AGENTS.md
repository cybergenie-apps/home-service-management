# Work in this repository

This is one independently deployable Cyber Genie application. Use Node 24 and npm. Read [the setup guide](docs/DEPLOY.md) for commands and environment setup, and [the feature map](docs/FEATURES.md) before editing a workflow.

## Commands

- `npm ci` installs the exact versions in the lockfile.
- `node scripts/local.mjs` starts local Supabase, applies migrations for a new stack, and seeds a synthetic demo. Run from the repository root.
- `npm run dev -- --hostname 127.0.0.1` serves the local workspace and public pages.
- `npm run check` runs lint, types, unit tests, and a production build.
- With local Supabase seeded, `npm run test:db` checks real row access, capacity contention, and reconciliation. `PLAYWRIGHT_CHROME=1 npm run test:e2e` uses an installed Chrome. Otherwise, use installed Playwright Chromium.
- Check the browser evidence under `artifacts/` and the GitHub Actions `verification` artifact.

## Changes

- The category data model and navigation live in `lib/definition.ts`. Keep the UI, form constraints, feature map, and tests aligned.
- Protect writes at the API boundary. Keep resource capacity, claims, credits, and payment reconciliation transactional in Supabase. Customer-facing responses expose only the fields a guest can use.
- Add forward migrations for database changes once a baseline is in use. Check a fresh database and any existing data relevant to the change.
- Store real secrets in provider settings or an ignored environment file. Use synthetic accounts for CI and avoid printing real secrets or customer data.
- Work with the operator before enabling production mail, SMS, payments, or hosted project changes. Derive local demo settings from local Supabase only.
