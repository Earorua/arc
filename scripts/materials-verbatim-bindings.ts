import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { CLAUSE_COVERAGE_REVISION, CONTRIBUTION_SCOPE_REVISION, type VERBATIM_REVISIONS } from "../worker/document-executor/source-span-extraction";

const directory = "docs/verification/materials-quality-next/kimi-v4/";
export const originalRequests = { path: directory + "request-bindings.json",
  sha256: "632c34684c5da494e7cdc841364f3539a1e0e0f9b130af6a61cb47b0ab882bdd" } as const;
export const clauseRequests = { path: directory + "clause-request-bindings.json",
  sha256: "e4c929e1507f51a7a6948e34d61f00f7fdd0d7298d5cc46999d505eb39e6fc8c" } as const;
export const contributionRequests = { path: directory + "contribution-request-bindings.json",
  sha256: "1671d924e1fa2aaccfee93e0e9f0fd7ceefd618c2398927d3f29c6c27f2bb15a" } as const;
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
