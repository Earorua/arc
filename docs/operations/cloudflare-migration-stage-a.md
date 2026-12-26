# Cloudflare build targets

For local development leave `ARC_CLOUDFLARE_TARGET` unset. The build reads [the local inventory](../../cloudflare.local.json). It needs no remote account, database, bucket or API token. See [local setup](cloudflare-shadow-auth-setup.md) for authentication.

## Private shadow inventory

Create a file outside the checkout, or use the ignored path `private/cloudflare.shadow.json`. The example uses invented names and deliberately incomplete identifiers. Set all values from the operator's approved inventory. Keep credentials in the relevant secret store.

```json
{
  "stage": "shadow",
  "accountId": "<account-id>",
  "workerName": "arc-v8-migration-shadow-example",
  "runtimeOrigin": "https://arc-v8-migration-shadow-example.<subdomain>.workers.dev",
  "d1": { "databaseId": "<dedicated-d1-uuid>", "databaseName": "arc-v8-migration-example-db" },
  "r2": { "bucketName": "arc-v8-migration-example-proofs", "public": false }
}
```

Use a dedicated process for a nonlocal build. Set the following environment variables independently from the inventory being checked. Obtain the expected identity from trusted operator settings. Do not derive it from untrusted inventory or contributor input.

| Variable | Value |
| --- | --- |
| `ARC_CLOUDFLARE_ACCOUNT_ID` | Expected 32-character lowercase hexadecimal account ID |
| `ARC_CLOUDFLARE_WORKERS_SUBDOMAIN` | Expected account label under Workers, without dots or protocol |
| `ARC_CLOUDFLARE_TARGET` | Path to the operator's private JSON file |

The build rejects missing or mismatched identities. Each Worker origin must use HTTPS and match its exact worker name and account label. Use distinct databases for each stage. Previously excluded database UUIDs remain blocked using SHA-256 fingerprints of their lowercase text. When adding a protected resource, record its fingerprint under the correct stage and verify rejection before use.

Run `npm run build` to produce a local artifact. Validate it with `node scripts/check-cloudflare-build.mjs <path-to-the-same-inventory>` in the same environment. These commands do not grant release permission. Keep artifacts private because generated configuration includes the target identity. Unset the three variables before returning to local development.

## Other environments

Research and materials acceptance builds use the same independent identity checks where supported. The public fixtures use synthetic accounts and isolated storage. Never deploy fixture files. Offline tests provide their own settings and must work with no operator files.

The optional authentication monitor requires an independently configured `ARC_CLOUDFLARE_SHADOW_WORKER` for the approved shadow deployment. Keep its configuration and output private. Monitoring, live model access, remote migrations and deployment require separate authorization.

## Migration notes

The shadow migration isolated the site database and the private proof bucket. Preserve the `DB` and `PROOF_ASSETS` bindings, verify OAuth callbacks and keep AI features off during setup. Require fresh checks of service bindings, data isolation, rollback and authentication before considering a release. Historical results do not establish current readiness.
