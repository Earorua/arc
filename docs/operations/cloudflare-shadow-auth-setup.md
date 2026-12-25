# Local authentication and database setup

1. Install dependencies with `npm ci`. Copy [the environment template](../../.env.example) to `.dev.vars`. Keep the development origin consistent across the application and your OAuth providers. The default is `http://localhost:3000`.
2. Use [the local target](../../cloudflare.local.json) with `ARC_CLOUDFLARE_TARGET` unset. Check the target name, D1 database and private bucket before applying any migration. Keep local data separate from other environments.
3. Initialize the local D1 binding from the ordered SQL migrations under [drizzle](../../drizzle/). If using Wrangler, use an ignored local configuration with the local database ID and name from the local target, binding `DB` and migrations directory `drizzle`. Restrict migration commands to `--local`. Verify the local state directory matches the dev server.
4. Set `BETTER_AUTH_URL` to the origin and generate a private random `BETTER_AUTH_SECRET` of at least 32 characters. Configure at least one complete client ID and client secret pair for a separate development OAuth app. Use the matching server-side variable names in the template.
5. Register the exact callback, run `npm run dev` and test sign-in, refresh, sign-out and separation between two test accounts. Use synthetic data. See [authentication policy](../../app/server/auth/policy.ts).

| Provider | Callback at the default origin | Environment variable prefix |
| --- | --- | --- |
| Google | `http://localhost:3000/api/auth/callback/google` | `GOOGLE_` |
| GitHub | `http://localhost:3000/api/auth/callback/github` | `GITHUB_` |

Use separate secrets, origins and exact redirect URLs for staging and production. Production requires HTTPS. Keep credentials in the appropriate secret store. Never reuse a provider key, signing secret or login session from another installation. For a release, verify that all required secret **names** remain bound and that the configured origin matches the intended site.
