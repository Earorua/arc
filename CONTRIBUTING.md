# Contributing to Arc

Start with the [source index](SOURCE_INDEX.md). Use `master` for the website. For the unpublished materials flow, base changes on the dedicated development branch and target that branch in the pull request. Keep product work separate from release operations.

## Reproduce a checkout

Use Git, Node.js 24.14.1 or a compatible version supported by [package.json](package.json), and npm. Use a full clone for materials verification because its checks read historical Git objects. On Windows, a short checkout directory helps with deeply nested fixture paths.

```sh
git clone https://github.com/Earorua/arc.git
cd arc
npm ci
npm run dev
```

For a configured workspace, copy [the example](.env.example) to `.dev.vars` (PowerShell: `Copy-Item .env.example .dev.vars`). Use your own development OAuth apps and apply migrations to a **local** database as described in [authentication setup](docs/operations/cloudflare-shadow-auth-setup.md). Keep `ARC_CLOUDFLARE_TARGET` unset and AI disabled for ordinary development. [Nonlocal builds](docs/operations/cloudflare-migration-stage-a.md) require a private inventory and independent operator settings. See [the project guide](README.md) and [中文说明](README.zh-CN.md).

## Check a change

```sh
npm run test:brand
npm run test:unit
npm run lint
npm test
```

The last command builds and checks rendered HTML. Use `npx --no-install tsc --noEmit` to check TypeScript. After staging the intended files, run `node scripts/check-public-files.mjs`. It inspects the Git index, including unchanged entries. Review `git diff --cached` before pushing. Use `node --test tests/build/public-files.test.mjs` when modifying the publication rules.

- Describe the problem, behavior change, affected branch and commands run. Document missing verification accurately. Use synthetic examples for regressions.
- Keep passwords, keys, personal names and addresses from real records, workspaces, transcripts, account balances, authorization receipts and raw machine logs out of commits, issue descriptions and screenshots. Check binary assets visually. Use repository-relative links.
- Keep generator inputs, validation code and expected outputs together. If an input must change, give the reason, re-derive only the affected checksums, compare behavior and test rejection of tampered evidence. Keep reviewer decisions separate from reproducible fixtures.
- Run no paid requests, external migrations or deployments as part of a normal test or pull request. Report sensitive issues [privately](SECURITY.md).
