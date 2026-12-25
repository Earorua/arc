import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { CLAUSE_COVERAGE_REVISION, CONTRIBUTION_SCOPE_REVISION, type VERBATIM_REVISIONS } from "../worker/document-executor/source-span-extraction";

const directory = "docs/verification/materials-quality-next/kimi-v4/";
export const originalRequests = { path: directory + "request-bindings.json",
  sha256: "01b782ce9e6a306bf8df9cf07bf919a0ce12a743d8d492626340cba526d18981" } as const;
export const clauseRequests = { path: directory + "clause-request-bindings.json",
  sha256: "5952a7527738549526c4e0d38a8213d240db499204ee920fde7289d8ff511ad7" } as const;
export const contributionRequests = { path: directory + "contribution-request-bindings.json",
  sha256: "dbb3cc70b68908a4ec5df835c33b193eff201d7d53abffd491edbb0259697ba4" } as const;
type Revision = typeof VERBATIM_REVISIONS[number];
export type VerbatimManifest = typeof import("../docs/verification/materials-quality-next/kimi-v4/request-bindings.json")
  | typeof import("../docs/verification/materials-quality-next/kimi-v4/clause-request-bindings.json")
  | typeof import("../docs/verification/materials-quality-next/kimi-v4/contribution-request-bindings.json");

export function revisionForRequestDigest(digest: string): Revision | undefined {
  if (digest === originalRequests.sha256) return undefined;
  if (digest === clauseRequests.sha256) return CLAUSE_COVERAGE_REVISION;
  if (digest === contributionRequests.sha256) return CONTRIBUTION_SCOPE_REVISION;
  throw new Error("unknown-verbatim-request-digest");
}

export function verbatimRequestFile(revision?: Revision) {
  if (revision === undefined) return originalRequests;
  if (revision === CLAUSE_COVERAGE_REVISION) return clauseRequests;
  if (revision === CONTRIBUTION_SCOPE_REVISION) return contributionRequests;
  throw new Error("unknown-verbatim-revision");
}

// No caller-supplied path, fallback or prompt. The operator, supplement archive
// and independent capture reader must select the same reviewed request set.
export function readVerbatimRequests(revision?: Revision): VerbatimManifest {
  const file = verbatimRequestFile(revision);
  if (revision !== revisionForRequestDigest(file.sha256)) throw new Error("unknown-verbatim-revision");
  const bytes = readFileSync(new URL("../" + file.path, import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw new Error("verbatim-request-bindings-mismatch");
  const manifest: VerbatimManifest = JSON.parse(bytes.toString("utf8"));
  if (!Object.values(manifest.configurations).every(({ qualification }) =>
    ("promptRevision" in qualification ? qualification.promptRevision : undefined) === revision))
    throw new Error("verbatim-configuration-mismatch");
  return manifest;
}
