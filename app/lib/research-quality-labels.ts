export const researchActivityFields = {
  title: "Title", objective: "Learning objective", whyNow: "Rationale", steps: "Practice steps",
  buildTask: "Assignment", completionCriteria: "Completion criteria", proofRequirement: "Evidence", rubric: "Scoring rubric",
} as const;

export const researchStages = {
  search: "Course search",
  outline: "Outline",
  "course-links": "Course matching",
  supplement: "Targeted search",
  lessons: "Lessons",
  completion: "Lesson repair",
  validation: "Final validation",
} as const;

export const researchReasons = {
  "no-approved-sources": "No approved course sources",
  "source-authority": "Publisher could not be verified",
  "source-citation": "Course missing a citation",
  "source-evidence": "Source evidence rejected",
  "unverified-free-access": "Free access could not be verified",
  "missing-free-alternative": "Missing free alternative",
  "missing-primary": "No main course for a skill",
  "supplement-unconfirmed": "Supplemental search unconfirmed",
  "outline-repair": "Course correction rejected",
  "outline-format": "Invalid outline format",
  "outline-skills": "Invalid skill relationships",
  "lesson-content": "Incomplete lessons",
  "lesson-format": "Invalid lesson format",
  "lesson-missing": "Missing lesson",
  "lesson-slot": "Unexpected lesson",
  "lesson-timing": "Lesson timing",
  "lesson-resource": "Lesson and course mismatch",
  "invalid-transport": "Invalid provider response",
  "invalid-result": "Final checks failed",
  "needs-review": "Needs review",
  "balance": "Insufficient execution budget",
  "filtered": "Content filter",
  "timeout": "Time limit reached",
  "rate": "Provider rate limit",
  "unavailable": "Service unavailable",
  "other": "Other or unclassified",
} as const;
