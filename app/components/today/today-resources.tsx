"use client";

import Link from "next/link";
import { useId, useState, useSyncExternalStore } from "react";
import type { LearningResource } from "../../contracts/intelligence";
import { formatStudyTime } from "../../lib/planning/study-sessions";

const query = "(max-width: 760px)";
const visibleAlternatives = 2;
function subscribe(callback: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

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

function ResourceLink({ resource, primary = false }: { resource: LearningResource; primary?: boolean }) {
  const byline = useId();
  const duration = resource.format === "course" && resource.estimatedMinutes !== null
    ? `Full course · ${formatStudyTime(resource.estimatedMinutes)}` : null;
  return (
    <a className={primary ? "today-resource is-primary" : "today-resource"}
      href={resource.url} hrefLang={resource.language} lang={resource.language} rel="noreferrer" target="_blank"
      aria-label={resource.title} aria-describedby={byline}>
      <span className="today-resource-icon" aria-hidden="true">
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d={formatIcons[resource.format]} />
        </svg>
      </span>
      <span className="today-resource-copy">
        <span className="today-resource-title">{displayTitle(resource)}</span>
        <span className="today-resource-meta" id={byline} lang="en">
          {resource.provider && <span lang={resource.language}>{resource.provider}</span>}
          {primary && <span className="today-primary-label">Primary</span>}
          {duration && <span>{duration}</span>}
          <span className="sr-only">Opens in a new tab</span>
        </span>
      </span>
      <span className="today-resource-open" aria-hidden="true">
        {primary && <span lang="en">Open</span>}
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 19 19 5M6 5h13v13" />
        </svg>
      </span>
    </a>
  );
}

type TodayResourcesProps = {
  primary: LearningResource | null;
  alternatives: LearningResource[];
  skillId: string;
};

/** A learner's explicit disclosure choice takes priority over responsive defaults. */
export function TodayResources({ primary, alternatives, skillId }: TodayResourcesProps) {
  const narrow = useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? !narrow;
  const count = (primary ? 1 : 0) + alternatives.length;
  const extra = alternatives.slice(visibleAlternatives);
  return <>
    {count === 0 ? (
      <section className="today-resources-empty">
        <h2>Learning resources</h2>
        <p>No learning resources are available for this task.</p>
      </section>
    ) : (
      <details className="today-resource-disclosure" open={open}>
        <summary onClick={event => { event.preventDefault(); setChoice(!open); }}>
          <span id="today-resources-title">Learning resources</span>
          <small>{count === 1 ? "1 link" : `${count} links`}</small>
        </summary>
        <section className="today-resources" aria-labelledby="today-resources-title">
          {primary ? <ResourceLink resource={primary} primary /> : <p>The primary resource for this content version is temporarily unavailable.</p>}
          {alternatives.slice(0, visibleAlternatives).map(resource => <ResourceLink key={resource.id} resource={resource} />)}
          {extra.length > 0 && (
            <details className="today-more-resources">
              <summary>{extra.length === 1 ? "1 more resource" : `${extra.length} more resources`}</summary>
              {extra.map(resource => <ResourceLink key={resource.id} resource={resource} />)}
            </details>
          )}
        </section>
      </details>
    )}
    <Link className="today-skill-link" href={`/stack?skill=${encodeURIComponent(skillId)}&returnTo=%2Ftoday`}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        <path d="m2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5" />
      </svg>
      View skill in Stack
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 12h17m-7-7 7 7-7 7" />
      </svg>
    </Link>
  </>;
}
