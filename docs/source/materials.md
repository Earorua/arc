# Materials development status

This is a development branch. The public website has no release approval for the materials feature. A clean build, an offline score or a historical provider evaluation cannot authorize a rollout.

## Product behavior

1. Accept a résumé, a target job description or additional material. Separate imported text from trusted instructions.
2. Extract candidate facts, evidence and job requirements. Users check, edit, exclude or supply missing items. Treat unreviewed findings as suggestions.
3. Build a planning context from confirmed selections. Keep the target job, employer-specific requirements and the learner's existing skills distinct. Replacing or excluding a JD must not silently reintroduce old requirements.
4. Only an explicit adoption updates an existing learning plan. Preserve the previous plan on failures or stale previews. Keep manual entry available when analysis is unavailable.

## Engineering checkpoint

The materials path has offline coverage for capture, normalization, review, planning and adoption. A historical English-interface verification covered 14 planning cases and 66 assertion groups. The older clause extraction evaluation passed source checks for 15 of 30 synthetic documents. The later offline replay passed 28 of 30 and checked 116 course mappings. The remaining source misses keep model qualification open. The contribution-scope candidate has no fresh model evaluation.

For a safe beta, keep analysis opt-in and confirm each suggested change before use. Keep real user data out of fixtures. Validate privacy, route identity, limits, fallback handling, deletion, failure recovery and rollback separately. Keep the production provider policy distinct from evaluation-only routes. Resolve remaining quality and policy gaps before enabling remote analysis. See the [technical plan](../superpowers/plans/2026-12-25-materials-public-beta.md) and [offline checks](../verification/README.md).

Use the current branch for source changes. Changes to fixtures or public notices never grant authority to run a paid evaluation, migrate a remote database or deploy.
