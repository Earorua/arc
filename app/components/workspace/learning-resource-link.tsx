"use client";

import { useId } from "react";
import type { LearningResource } from "../../contracts/intelligence";
import { formatStudyTime } from "../../lib/planning/study-sessions";

const formatIcons = {
  course: "M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14",
  documentation: "M6 3h8l5 5v13H5V3h1Zm8 0v6h5M9 13h6m-6 4h4",
  guide: "M6 4h13v16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm-2 14a2 2 0 0 1 2-2h13M8 8h7M8 11h5",
  reference: "M6 3h12v18l-6-4-6 4V3Zm4 5h4",
  practice: "m4 16 13-13 4 4L8 20l-5 1 1-5Zm10-10 4 4M13 21h8",
} satisfies Record<LearningResource["format"], string>;

// Only move an exact, trailing publisher credit to the byline. Preserve the source title for assistive technology.
function displayTitle({ title, provider }: LearningResource) {
  const separator = Math.max(title.lastIndexOf("|"), title.lastIndexOf("｜"));
  if (separator < 1 || !provider || title.slice(separator + 1).trim() !== provider) return title;
  return title.slice(0, separator).trim() || title;
}

type ResourceLinkProps = {
  resource: LearningResource;
  primary?: boolean;
  /** Stack lists the format here and puts course duration in its separate source details. */
  formatLabel?: string;
};

export function LearningResourceLink({ resource, primary = false, formatLabel }: ResourceLinkProps) {
  const byline = useId();
  const duration = !formatLabel && resource.format === "course" && typeof resource.estimatedMinutes === "number"
    ? `Full course · ${formatStudyTime(resource.estimatedMinutes)}` : null;
  return (
    <a className={primary ? "learning-resource is-primary" : "learning-resource"}
      href={resource.url} hrefLang={resource.language} lang={resource.language} rel="noreferrer" target="_blank"
      aria-label={resource.title} aria-describedby={byline}>
      <span className="learning-resource-icon" aria-hidden="true">
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d={formatIcons[resource.format]} />
        </svg>
      </span>
      <span className="learning-resource-copy">
        <span className="learning-resource-title">{displayTitle(resource)}</span>
        <span className="learning-resource-meta" id={byline} lang="en">
          {resource.provider && <span lang={resource.language}>{resource.provider}</span>}
          {formatLabel && <span>{formatLabel}</span>}
          {primary && <span className="learning-primary-label">Primary</span>}
          {duration && <span>{duration}</span>}
          <span className="sr-only">Opens in a new tab</span>
        </span>
      </span>
      <span className="learning-resource-open" aria-hidden="true">
        {primary && <span lang="en">Open</span>}
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 19 19 5M6 5h13v13" />
        </svg>
      </span>
    </a>
  );
}
