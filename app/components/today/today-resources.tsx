"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import type { LearningResource } from "../../contracts/intelligence";
import { LearningResourceLink } from "../workspace/learning-resource-link";

const query = "(max-width: 760px)";
const visibleAlternatives = 2;
function subscribe(callback: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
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
          {primary ? <LearningResourceLink resource={primary} primary /> : <p>The primary resource for this content version is temporarily unavailable.</p>}
          {alternatives.slice(0, visibleAlternatives).map(resource => <LearningResourceLink key={resource.id} resource={resource} />)}
          {extra.length > 0 && (
            <details className="today-more-resources">
              <summary>{extra.length === 1 ? "1 more resource" : `${extra.length} more resources`}</summary>
              {extra.map(resource => <LearningResourceLink key={resource.id} resource={resource} />)}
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
