# Research learning materials

Owner requirement, 2026-10-24: prefer public free courses from leading US universities. For official company courses, prefer leading US companies, then leading Chinese companies; free or paid offerings are eligible. Geography is a preference among relevant courses at the right level, not a substitute for authority, availability or teaching quality. Publisher country is separate from course language, URL locale and hosting location. Every learning resource must have a credible publisher. The woshipm training page at https://www.woshipm.com/online/3569229.html is explicitly unsuitable.

`app/server/research/source-authority.ts` is the shared initial publisher catalog for generation guidance and local validation. It uses exact official hosts, teaching/reference paths, and known publisher names. Unknown sources are held for review; a model's `primary` or `institutional` label cannot establish authority. Do not admit an entire marketplace, university domain, personal hosting service or community forum merely because a reputable institution also uses it.

The catalog verifies publisher provenance, not current lesson availability, course relevance, pricing, or teaching quality. Research must still find direct substantive teaching, verify access, and label free/paid/mixed honestly. Prefer a relevant university course for foundations and official company instruction for applied skills. Official primary technical references can supplement instruction. Paid primary materials retain the free-alternative requirement.

Initial verified sources:
- [MIT OCW](https://ocw.mit.edu/pages/get-started/) — MIT's open course materials.
- [Harvard CS50](https://cs50.harvard.edu/x/) — public lectures and assignments.
- [Stanford SEE](https://see.stanford.edu/) and [CS229](https://cs229.stanford.edu/main_notes.pdf) — official course materials.
- [Open Yale Courses](https://oyc.yale.edu/) — public university lectures.
- [Google machine learning](https://developers.google.com/machine-learning) and [Google Skills](https://www.skills.google/paths) — official company instruction; check each offering's access and price.
- [Microsoft Learn](https://learn.microsoft.com/en-us/training/) — official training; select a concrete module/path.
- [Alibaba Cloud Academy](https://edu.alibabacloud.com/course/353/info) — a verified Chinese-company fallback, limited to official `/course/<id>` and `/course/<id>/info` entries. The canonical entries for [Big Data](https://edu.alibabacloud.com/course/767) and [MaxCompute SQL](https://edu.alibabacloud.com/course/860) were checked on 2026-10-25. The [company site](https://www.alibabacloud.com/en/about) links to this training service. Check lessons, price and separate cloud-service costs for each course. Preserve the actual searched URL; do not append `/info` to fit a catalog pattern.
- [Microsoft Research](https://www.microsoft.com/en-us/research/group/experimentation-platform-exp/), [dbt documentation](https://docs.getdbt.com/best-practices/how-we-structure/1-guide-overview), and [Kimball techniques](https://www.kimballgroup.com/data-warehouse-business-intelligence-resources/kimball-techniques/) — scoped primary technical references, not generic course endorsements.

Unknown does not mean inherently poor: expand this initial catalog after checking official publisher provenance and the specific teaching surface. Never infer that a famous platform or a third-party mirror inherits a university/company's authority.

New candidate validation and new plan generation/commit enforce this policy, including historically cached Research packages. Already saved plan replay remains immutable; old material has not been retroactively approved or silently rewritten. The earlier prompt v6 and quality v5 separated generation from prior cache entries. The staged workflow now has its own prompt and model configuration versions. The change itself makes no model request or course purchase.

Every resource must still match a provider citation after the existing safe canonicalization. Official publisher eligibility does not supply that citation. Missing-citation diagnostics report only counts and up to 16 zero-based resource positions, never URLs, titles, credentials or raw model content. The r157 response is retained for review; independently visiting a page does not retroactively prove what its provider search returned.

## Staged Research

For the private Workflow executor, publish the staged executor before setting `ARC_AI_RESEARCH_PIPELINE=staged-v1` on the site. Match the executor's `ARC_AI_RESEARCH_MAX_COST_MICROS` to the site reservation (up to 3,500,000 micros). Preserve existing service bindings, admission settings, daily limits, and secrets. A new request uses a separate configuration fingerprint and skips the shared package cache. Replaying an existing mutation or recovering a job retains the original job and receipt.

1. The executor requires web search and checks reported search usage and URL citations. Only citations that match the publisher catalog become numbered source options. The catalog provides no substitute for search evidence.
2. The model chooses sources by ID for a skill outline. The server resolves links and publishers from those options, builds reciprocal evidence, and checks access, prerequisites and coverage before requesting lessons.
3. The server checks each learning, calibration and reinforcement unit independently. It derives identifiers, totals and checkpoint boundaries. When some units pass and others fail, one additional request can complete just the missing slots. A patch cannot replace an accepted unit or supply new citations.

New staged jobs use the `research-staged-v2` prompt with the existing `staged-v1` pipeline setting. Both staged prompt versions require fresh search and cited sources. When upgrading the already staged pipeline, drain active work and update the compatible site reader before the executor as described in [billing recovery](operations/research-billing-reconciliation.md).

For outline, lesson and partial lesson requests the system message and the strict response format share a single schema derived from the server validator. Input `targetRole` is a title. Output `role` has an ID, name and summary. Skills belong in the top-level list, stages link to them by ID, and prerequisite edges form a separate list. The executor rejects nested drafts with missing fields before lesson generation. On a schema rejection the stage warning includes up to 16 unique, allowlisted field paths and error codes. Private values and unknown key names stay out of the log.

All stages share the 20-minute deadline and 32,768 output-token budget. Usage from the provider is summed in one receipt. An uncertain charge stays unknown. A failed search, invalid outline, entirely unusable lesson set or invalid patch stops the job without a whole-job retry. The site checks the search evidence and full package again before publication. Previously saved plans stay unchanged.

Run `node node_modules/vitest/vitest.mjs run tests/server/research-staged.test.ts` for the offline staged provider and Workflow recovery tests. These use synthetic responses and do not measure live search quality.
