# Source and release references

| Scope | Source | Meaning |
| --- | --- | --- |
| Website development | [master](https://github.com/Earorua/arc/tree/master) | Current application baseline. Includes changes made after the English release. |
| English release | Application `19a81a500b5f87085f3aaddb27fc0e9b050fc48c`, verification `43179bcd3d5d62441d3bf1f439541fcb8ab46a5f` | Historical release reference. See the [verification note](../verification/2026-11-08-english-only-interface.md). |
| Materials development | [Dedicated branch](https://github.com/Earorua/arc/tree/codex/materials-replan-recovery-20261106) | Unreleased analysis of résumés, job descriptions and supporting materials. Keep its verification state separate from website releases. |

The historical Sites and Research milestones were consolidated into Git. Use `git log -- <path>` and `git tag --list` for provenance. The earlier archive tags identify historical states. Inspect historical revisions as data only. They can include obsolete processes or private operational details. Do not republish historical archives.

The public tree keeps technical designs, setup instructions, executable checks and required fixtures. Opaque source bundles, personal run histories and raw diagnostic captures do not serve as installation prerequisites. When packaging a new candidate, build and verify a new source package for that revision in an isolated workspace. Preserve the revision, tree, content digests and any required independent review.

The Git commit identifies the source snapshot. Use `git log --all -- <path>` to trace a retired document. Current setup guidance and required offline inputs remain in the checkout.
