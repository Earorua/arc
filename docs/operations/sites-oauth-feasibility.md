# OAuth feasibility for historical Sites deployments

## Capability record

| Capability | Status | Evidence / completion condition |
| --- | --- | --- |
| Public HTTPS origin | passed | The Sites project is active, public, and currently serves the production origin above. |
| Hosted runtime variables and secrets | passed | Production runtime values are configured through Sites; secret values remain masked, live AI remains disabled, and no model key is present. |
| Same-origin catch-all auth route | passed-hosted | `/api/auth/:all+` completed both hosted provider callbacks and initializes runtime configuration lazily. |
| Secure production session behavior | partial-hosted | Arc. sessions were created over the public HTTPS origin, survived fresh navigation, and both provider sign-out flows removed private session state. Current-provider reauthentication, verified-grant cancellation, and post-deadline continuation rejection preserved account connections and learning state. Code and tests enforce secure production cookies, database OAuth state, and no implicit linking; replay and invalid-state checks remain. |
| D1 runtime binding | passed-auth-path | The reviewed 19-table migration is packaged and the hosted auth path persists users, accounts, sessions, and OAuth state through D1. Product-workspace mutation smoke tests remain part of the final gate. |
| R2 runtime binding | wired-hosted-flow-pending | `PROOF_ASSETS` is deployed with owner-scoped storage code; verify a private put/get and metadata-compensation path before release. |
| Google callback | primary-flow-passed | Hosted sign-in, callback, session refresh, and Arc. sign-out passed. Cancellation, invalid-state rejection, and second-provider linking remain. |
| GitHub callback | primary-and-reauth-passed | Hosted sign-in, callback, session refresh, sign-out, current-provider reauthentication, and pre-target cancellation passed. Invalid-state rejection and second-provider linking remain. |
| Explicit provider linking | owned-target-conflict-passed | Version 7 adds the approved proof-bound cross-email flow without enabling Better Auth's unsafe implicit different-email linking. Production verified source-provider reauthentication, the five-minute grant, cancellation, stale-grant denial, and an owned-target no-merge result with both Arc. accounts and learning states unchanged. Safe unowned-target linking remains deferred until an unused identity is available. |
| Independent Arc. identity | passed-hosted | Google/GitHub are the only product providers; real hosted sessions contain no ChatGPT identity dependency or reserved SIWC route. |
| Deterministic AI fallback | passed-local-build | The protected preview uses the mock provider only and requires the runtime kill switch, D1 cohort, rate, quota, and budget gates; no live model key is configured. |
| Production smoke and rollback | partial-hosted | Version 7.2 deployment, read-only route smoke, primary OAuth, source-provider reauthentication, cancellation, stale-grant rejection, owned-target isolation, and persistent device-migration dismissal passed. Version 6 is retained as the direct rollback target. Safe unowned-target linking, replay/application-bypass behavior, and post-link cloud-state checks remain. |

Because Google and GitHub were each first used as standalone sign-ins before the explicit-linking interface existed, those external identities may currently belong to separate Arc. users. The first hosted link attempt should therefore exercise the required conflict path: no merge, no ownership disclosure, and no change to either account.

The first hosted link attempt on 2026-08-01 did preserve both accounts, but it stopped one guard earlier than expected: Better Auth rejected the differing provider email before reading the existing provider ownership. Enabling cross-email manual linking would allow the ownership-conflict check to run, but Better Auth documents that option as an account-takeover risk. Arc. will not relax it without an explicit security decision and compensating reauthentication design.

## Decision rule

Proceed on Sites while all platform-dependent rows can be verified with same-origin secure cookies and owner-managed secrets. If either external provider cannot complete its hosted flow because Sites cannot preserve the required callback, cookie, or runtime contract, move the identity-bearing worker to the approved owner-controlled Cloudflare deployment without changing the browser API or product interaction model.

## Secret boundary

- Real secrets belong only in Sites production environment variables or an owner-controlled Cloudflare secret store.
- `.env.example` contains names and non-sensitive sample limits only.
- OAuth secrets, session secrets, and model keys must never be serialized into client state, logs, source control, proof payloads, or public share responses.
