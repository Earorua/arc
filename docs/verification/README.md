# Verification records

Public records describe the revision, scope, inputs, checks and limitations needed to review a change. Run the [standard checks](../../CONTRIBUTING.md) from the repository root. The [source index](../../SOURCE_INDEX.md) distinguishes development from previously published releases.

Use synthetic examples and stable repository-relative locations. Keep raw test-run output, operator logs, provider receipts, private approval packets and complete source backups out of this directory. A technical report can describe quality metrics and unresolved failures without including user messages, account amounts or request identifiers.

Preserve only the fixtures needed for offline reproduction. Maintain the generator, independent assertions, bytes and hashes together. Changed evidence must have a documented provenance and a fresh integrity check.

## Materials verification

Use a full clone of the materials branch. Run `npm ci` first. The historical source checks use Git objects, the locked dependency versions and byte-exact files. Keep LF line endings. Use a fresh checkout if generated untracked files interfere with inventory checks.

```sh
node --import tsx --test docs/verification/materials-native-acceptance/verify-integrated-course-binding.test.mjs
node --import tsx --test docs/verification/materials-quality-next/kimi-v4/references.test.mjs
node --import tsx --test docs/verification/materials-quality-next/kimi-v4/scoring.test.mjs
```

- The B0 worksheet, [synthetic corpus](../../tests/fixtures/documents/quality-corpus.json) and request manifests fix the public test inputs. The B1 model identity test uses a synthetic receipt pair and unissued settings. It checks acceptance and rejection without contacting a provider.
- The V2 annotations, integrated course snapshot and native observations are regression fixtures. The three native planning ZIPs contain synthetic test cases. Their byte-level review is pinned in the publication check. Repository-relative display paths replace machine-specific test names and output directories. Content hashes, lengths and the dependent manifests follow the sanitized files. Test assertions and application behavior remain independently verifiable.
- Account histories, real receipts, execution grants, original source bundles and standalone evidence dumps are omitted. Historic decisions describe the original review. A sanitized fixture does not certify a new candidate. Preparing a new release requires independently generated evidence from the intended revision.
- The offline gate does not reproduce a provider's past responses. A new live run requires its own approval, environment and credentials. See the [technical checkpoint](../source/materials.md).

### Replaying older regression suites

Some checks intentionally reject the current application because they pin an earlier provider adapter or course. Run them separately from the live development tests. A full Git history, `tar` and the dependencies from `npm ci` are required.

```sh
node scripts/test-materials-archives.mjs
```

Pass one or more group names (`b1`, `course`, `binding`, `quality`) to replay a subset. The [runner](../../scripts/test-materials-archives.mjs) extracts the specified revisions into temporary directories under `work/`. It runs the checked-in tests with synthetic inputs, then removes those directories. It does not run migration, deployment or provider commands. Preserve the exact revisions and their integrity checks when updating the repository.

The course review keeps a subset of the supporting manifest, its handoff and both technical reviews. Three small JSON diagnostics retain the filenames referenced by the course manifest. The publication check verifies their exact bytes and scans their contents. Private operation records are excluded. Byte comparisons against historical application code and the sanitized test reports are separate checks.

### Public and restricted inputs

Use the [request reconstruction tests](materials-quality-next/kimi-v4/freeze-clause-requests.test.mjs) to compare revisions and the [scoring tests](materials-quality-next/kimi-v4/scoring.test.mjs) for synthetic responses. The [original proposal verifier](materials-quality-next/kimi-v4/verify-clause-proposal.mjs) requires a matching historical checkout and its private operator packet. The [provider replay](materials-quality-next/kimi-v4/replay-clauses.mjs) requires private receipts. Both intentionally fail without their original inputs. Keep their integrity requirements in place. Never use a historical packet to start a new run.

### Public Cloudflare examples

The V4 reference check verifies the historical product before deriving two public Research smoke templates. It reads the original Git objects and replaces only environment identifiers (account, Worker names and origins, key labels, service, storage and workflow names, and database IDs). Both exact public files must exist. Their fingerprints and tamper checks are in the reference tests. The archived product digest describes the original run only. Rebuild and requalify any release candidate separately.
