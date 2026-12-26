# Operations

- [Cloudflare target configuration](cloudflare-migration-stage-a.md)
- [Local database and OAuth setup](cloudflare-shadow-auth-setup.md)
- [Learning assistants](dual-learning-agents.md)
- [Research source criteria](../research-source-authority.md)
- [Role and workspace privacy](../product/role-intelligence-privacy.md)
- [Development and release references](../source/README.md)

## Deployment boundaries

Use local bindings for development and distinct targets for staging and production. Store secrets in the relevant environment. Check OAuth callback origins, D1 bindings and migration order, Worker and queue bindings, build target validation, and rollback readiness before a release. Retain a protected backup for any live data migration. Do not deploy generated test configurations.

## Research reliability

Validate provider, transport, JSON schema and source eligibility separately. Retain timeouts, token and cost limits, disabled-by-default feature flags and staged rollout checks. Test request replay and recovery with synthetic data. On a provider failure, record the category, affected feature and reproducible test without retaining prompts, request IDs or account data in the repository. Revalidate model availability, price and privacy terms before any approved live evaluation.

Release verification should identify the revision, tests and limitations. Keep account diagnostics, authorizations, provider correspondence, run histories and machine-specific output in restricted storage.
