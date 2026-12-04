// Fixed reviewed docs imports, including the loader's existing dynamic verifier path.
const modules = [
  ["materials-quality-next/current-captures", ".ts"],
  ["materials-quality-next/current-adapter", ".ts"],
  ["materials-quality-next/current-references.mjs", ""],
  ["materials-quality-v2/candidate-common.mjs", ""],
  ["materials-quality-v2/candidate-input.mjs", ""],
  ["materials-quality-v2/candidate-source.mjs", ""],
  ["materials-quality-v2/candidate-course.mjs", ""],
  ["materials-native-acceptance/verify-integrated-course-binding.mjs", ""],
  ["materials-quality-v2/capture-course-reference.mjs", ""],
] as const;
const verbatimModules = [...modules, ["materials-quality-next/kimi-v4/capture-integrity", ".ts"],
  ["materials-quality-next/kimi-v4/references.mjs", ""], ["materials-quality-next/kimi-v4/request-source.mjs", ""],
  ["materials-native-acceptance/verify-english-native-source.mjs", ""]] as const;
export const verbatimRuntimeFiles = verbatimModules.map(([path, extension]) => "docs/verification/" + path + extension);

function verifyResolution(paths: ReadonlyArray<readonly [string, string]>) {
  // tsx can prefer an .mts sibling even for an explicit .mjs request. Resolve all
  // known paths before importing any docs module, so an alternate never evaluates.
  for (const [path, extension] of paths) {
    const request = new URL(`../docs/verification/${path}`, import.meta.url).href;
    if (import.meta.resolve(request) !== request + extension) throw new Error("current-runtime-resolution-mismatch");
  }
}

export async function loadCurrentQualityRuntime() {
  verifyResolution(modules);
  const [{ readQualificationCaptures, readSupplementCaptures }, { evaluateCurrentQuality }, { loadCurrentReviewedReferences }] = await Promise.all([
    import("../docs/verification/materials-quality-next/current-captures"),
    import("../docs/verification/materials-quality-next/current-adapter"),
    import("../docs/verification/materials-quality-next/current-references.mjs"),
  ]);
  return { readQualificationCaptures, readSupplementCaptures, evaluateCurrentQuality, loadCurrentReviewedReferences };
}

export async function loadVerbatimQualityRuntime() {
  verifyResolution(verbatimModules);
  const [captures, adapter, references] = await Promise.all([
    import("../docs/verification/materials-quality-next/current-captures"),
    import("../docs/verification/materials-quality-next/current-adapter"),
    import("../docs/verification/materials-quality-next/kimi-v4/references.mjs"),
  ]);
  return { readV4QualificationCaptures: captures.readV4QualificationCaptures, readV4SupplementCaptures: captures.readV4SupplementCaptures,
    evaluateV4CapturedQuality: adapter.evaluateV4CapturedQuality, loadV4ReviewedReferences: references.loadV4ReviewedReferences };
}
