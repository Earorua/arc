# Research learning materials

Owner requirement, 2026-10-24: prefer public free courses from leading US universities. For official company courses, prefer leading US companies, then leading Chinese companies; free or paid offerings are eligible. Geography is a preference among relevant courses at the right level, not a substitute for authority, availability or teaching quality. Publisher country is separate from course language, URL locale and hosting location. Every learning resource must have a credible publisher. The woshipm training page at https://www.woshipm.com/online/3569229.html is explicitly unsuitable.

`app/server/research/source-authority.ts` is the shared initial publisher catalog for generation guidance and local validation. It uses exact official hosts, teaching/reference paths, and known publisher names. Unknown sources are held for review; a model's `primary` or `institutional` label cannot establish authority. Do not admit an entire marketplace, university domain, personal hosting service or community forum merely because a reputable institution also uses it.

The catalog verifies publisher provenance, not current lesson availability, course relevance, pricing, or teaching quality. Research must still find direct substantive teaching, verify access, and label free/paid/mixed honestly. Prefer a relevant university course for foundations and official company instruction for applied skills. Official primary technical references can supplement instruction. Paid primary materials retain the free-alternative requirement.

Initial verified sources:
- [MIT OCW](https://ocw.mit.edu/pages/get-started/) — MIT's open course materials.
- [Harvard CS50](https://cs50.harvard.edu/x/) — public lectures and assignments.
- [Stanford SEE](https://see.stanford.edu/) and [CS229](https://cs229.stanford.edu/main_notes.pdf) — official course materials.
- For UX, [MIT 6.831](https://ocw.mit.edu/courses/6-831-user-interface-design-and-implementation-spring-2011/) and [Stanford CS147](https://hci.stanford.edu/courses/cs147/2026/au/) offer teaching materials. The Stanford entry covers the course home, [calendar](https://hci.stanford.edu/courses/cs147/2026/au/calendar.html), and the reviewed lectures on [design discovery](https://hci.stanford.edu/courses/cs147/2026/au/lectures/02-design-discovery.pdf), [heuristic evaluation](https://hci.stanford.edu/courses/cs147/2026/au/lectures/12-heuristic-evaluation.pdf) and [usability testing](https://hci.stanford.edu/courses/cs147/2026/au/lectures/14-usability-testing.pdf). Student projects, external links, other files and entire subdomains remain outside that entry. Verify the exact material in each search. Public notes do not imply free enrollment. Only the staged provider receives the expanded search catalog. The single-call request format stays fixed.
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

Before lesson generation, the executor checks publisher and citation evidence for every proposed resource. It removes free course or practice links contradicted by trial or promotion titles, including duplicate citations. It then removes paid or mixed primary links only for skills without a separate free alternative. A shared resource may remain on another skill with suitable coverage. Prices, evidence tiers, purposes and skill membership cannot be invented or upgraded. The remaining links must still provide a primary for every skill and authoritative support for every core skill. Arc rebuilds the reverse links and evidence and validates the resulting graph. The site checks the whole package again. Filtering uses no model calls.

If an otherwise valid outline lacks a primary course for a skill, Arc first checks unused teaching citations from the original search. It requests additions only for skills with gaps. If gaps remain, one additional web search targets just those skills and their mastery criteria. The same publisher, citation and access checks apply. Arc can append a verified primary course, but cannot replace approved links, promote a reference, change prices or edit the skill graph. Each addition must pass the full outline checks before lesson generation. Conflicting evidence, malformed corrections and uncovered skills stop publication.

New staged jobs use the `research-staged-v7` prompt with the existing `staged-v1` pipeline setting. Versions 1 through 7 all require fresh search and cited sources. When upgrading the already staged pipeline, drain active work and update the compatible site reader before the executor as described in [billing recovery](operations/research-billing-reconciliation.md).

For outline, course addition, lesson and partial lesson requests the system message and the strict response format share a single schema derived from the server validator. Input `targetRole` is a title. Output `role` has an ID, name and summary. Skills belong in the top-level list, stages link to them by ID, and prerequisite edges form a separate list. The executor checks the full response for unsafe content before unwrapping at most one single-key object (`outline` or `arc_outline` for outlines, `arc_course_links` for additions, `arc_units` for lessons, `result`, `output` or `data` for any of these). The inner draft must pass the same strict checks as a direct response. An ambiguous outline or a gap that remains after repair stops before lesson generation. No extra model call is made to unwrap a draft. On a schema rejection the stage warning includes up to 16 unique, allowlisted field paths and error codes. The log distinguishes schema-like objects, echoed input and wrapped drafts without recording private values or unknown key names.

Search across roles follows the same instructions. It uses practical tasks, skill names and synonyms from course syllabi. The approved teaching pages remain available for any relevant skill. The outline request limits resource IDs to the citations that survived publisher filtering. Each course repair request lists only that round's uncovered skills and eligible unused sources.

The first lesson request specifies exactly three activities per skill, the expected skill IDs and eligible primary IDs. It includes each skill's approved primary IDs so that shared materials and alternatives stay distinct. The executor checks the exact pairing independently. It discards unrelated first-pass lessons and stops if no requested lesson passed.

If some lessons pass, the executor keeps the first valid lesson for each requested skill and activity. It can ask once for just the remaining lessons. The correction lists each missing or rejected activity, the reason, any recognized invalid field names and the approved primary course IDs for that skill. The correction schema specifies the exact number of remaining lessons and limits the allowed IDs and activities. The server checks each combination again. It rejects duplicate or unrelated corrections, long lessons that cannot be divided into 30–60 minute sessions at step boundaries and courses assigned to the wrong skill. Only the server attaches verified free alternatives. A correction cannot search again, change the outline or overwrite an accepted lesson.

An outline can fail before the site receives a full candidate. The executor can attach a bounded reason for outline format, skill relationships, source evidence or lesson content to a non-retryable validation failure with verified search usage. The site preserves the original accounting code and stores the specific reason on the failed run. Clients sending `x-arc-research-draft-detail` version 3 or 4 can distinguish a missing primary course, an unconfirmed supplemental search, an invalid course correction, a citation mismatch, insufficient authority and a search without approved sources. For a coverage failure, the owner may also see one affected skill from the verified failure receipt. Earlier clients receive no skill label. Versions 1 and 2 use `source-evidence` for the new failures. Version 2 also distinguishes `unverified-free-access` from `missing-free-alternative`. Clients without a supported detail header receive no draft hint. Older receipts retain their original meaning. The collapsed details show a stable Research ID for the run and a separate Request ID for the latest HTTP response. Deploy the reader first and retain it for recovery if the executor is rolled back.

Version 4 also distinguishes missing lessons, malformed lesson data, course mismatches, scheduling failures and unexpected or repeated activities. When the skill can be identified safely, only the owner sees its checked display name. Versions 1 through 3 receive the general `lesson-content` reason for these failures. A rejected lesson can log the counts of accepted, expected and requested lessons, the recognized activity type and approved field names. Logs exclude the skill name and generated lesson text. Old failures without this information retain their original message.

All stages share the 20-minute deadline, 32,768 output tokens and existing per-job spending limit. The initial search can use seven searches and 35 results. The supplemental search can use three searches and 15 results. A complete first draft needs three model requests. Two course corrections, one additional search and one lesson correction can raise this to seven. Usage from the provider is summed in one receipt. An uncertain charge stays unknown. A failed search, invalid outline, entirely unusable lesson set or invalid patch stops the job without a whole-job retry. The site checks the search evidence and full package again before publication. Previously saved plans stay unchanged.

Run `node node_modules/vitest/vitest.mjs run tests/server/research-staged.test.ts` for the offline staged provider and Workflow recovery tests. These use synthetic responses and do not measure live search quality.

## Measuring reliability across roles

Compare completed attempts within the same prompt version and observation window. Report the counts before rates. The first-attempt breakdown excludes explicit linked retries. Repeated submissions for one role can still skew the attempt count, so compare distinct roles as well. A role may have both a success and a failure. A ready package indicates a usable Research result. Track plan saves separately.

For an authorized, read-only review of the Site database, bind the two Unix timestamps in milliseconds, start inclusive and end exclusive. This query returns aggregate counts only. The admitted completion rate is `ready / completed` where `completed > 0`. Report outstanding and pre-admission outcomes separately. Keep cache hits and runs without a Site execution out of the admitted sample.

```sql
WITH attempts AS (
  SELECT json_extract(e.validation_context_json, '$.promptVersion') AS version,
         CASE WHEN e.close_reason = 'cached' THEN 'cached'
              WHEN e.admitted_at IS NOT NULL THEN 'admitted'
              ELSE coalesce(e.close_reason, 'pending') END AS admission,
         CASE WHEN r.retry_of_run_id IS NULL THEN 'initial' ELSE 'retry' END AS attempt,
         r.state, r.normalized_role_key AS role_key
  FROM research_runs r JOIN research_site_executions e ON e.run_id = r.id
  WHERE r.created_at >= ?1 AND r.created_at < ?2
)
SELECT version, admission, attempt, count(*) AS requests,
       count(*) FILTER (WHERE state IN ('ready', 'failed', 'needs-review')) AS completed,
       count(*) FILTER (WHERE state = 'ready') AS ready,
       count(*) FILTER (WHERE state = 'failed') AS failed,
       count(*) FILTER (WHERE state = 'needs-review') AS needs_review,
       count(DISTINCT role_key) AS roles,
       count(DISTINCT role_key) FILTER (WHERE state = 'ready') AS roles_ready,
       count(DISTINCT role_key) FILTER (WHERE state = 'failed') AS roles_failed
FROM attempts GROUP BY version, admission, attempt
ORDER BY version, admission, attempt;
```

Keep a fixed mix of role families, languages, skill counts and course availability when comparing versions. Include missing citations, paid courses without free alternatives, shared courses, mislabeled skills, duplicates and incomplete lessons in offline fixtures. Check that recovery retains verified work and refuses unsupported material. Use broader live samples to assess retrieval quality and record source, outline, lesson and provider failures separately when the evidence permits. A generic transport failure alone does not establish a network outage.
