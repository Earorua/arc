// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { researchCandidateSchema, type ProviderCitationAnnotation } from "../../app/contracts/research";
import { validateResearchCandidate } from "../../app/server/research/package-validator";
import { RESEARCH_PROVIDER_VERSIONS } from "../../app/server/research/provider";
import { validAnnotations, validResearchCandidate } from "../fixtures/research/valid-candidate";

const context = { packageId: "authority-regression", blueprintVersion: "2026.10.1", registryVersion: "2026.10.1", templateVersion: "2026.10.1", ...RESEARCH_PROVIDER_VERSIONS, observedAt: "2026-10-24", expiresAt: "2026-11-24" };
function sample(url: string, provider: string, format = "course", cost = "free") {
  const candidate = researchCandidateSchema.parse(validResearchCandidate);
  Object.assign(candidate.resources[0]!, { url, provider, format, cost, title: "Verified learning material", sourceTier: "institutional" });
  const annotations: ProviderCitationAnnotation[] = structuredClone(validAnnotations);
  annotations[0] = { type: "url_citation", url, title: "Verified learning material" };
  return { candidate, annotations };
}
function check(value: ReturnType<typeof sample>) {
  return validateResearchCandidate(value.candidate, value.annotations, context);
}

describe("learning publisher authority", () => {
  it.each([
    ["https://www.woshipm.com/online/3569229.html", "人人都是产品经理"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/projects/example/", "Stanford University"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/lectures/99-unknown.pdf", "Stanford University"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/calendar.html.evil", "Stanford University"],
    ["https://hci.stanford.edu.evil.com/courses/cs147/2026/au/", "Stanford University"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/", "MIT"],
    ["https://web.dev/blog/performance", "Google"],
    ["https://academy.hubspot.com/courses/trial", "HubSpot"],
    ["https://online.stat.psu.edu/people", "Penn State"],
    ["https://www.cs.cmu.edu/~someone/labs.html", "CMU"],
    ["https://algs4.cs.princeton.edu/15uf/", "Princeton University"],
    ["https://algs4.cs.princeton.edu/register/", "Princeton University"],
    ["https://www.adobe.com/learn/illustrator/community/abc", "Adobe"],
    ["https://trailhead.salesforce.com/content/learn/modules/link/../..", "Salesforce"],
    ["https://docs.aws.amazon.com/hands-on/latest/x/other.html", "AWS"],
    ["https://developer.android.com/courses/android-basics-compose/enroll", "Google"],
    ["https://openstax.org/books/principles-marketing/pages/1-1-marketing-and-the-marketing-process", "OpenStax"],
    ["https://www.woshipm.com/online/3569229.html", "MIT"],
    ["https://unknown-academy.com/course/data", "Stanford University"],
    ["https://ocw.mit.edu.evil.com/courses/data", "MIT"],
    ["https://student.mit.edu/course/data", "MIT"],
    ["https://learn.microsoft.com/en-us/answers/questions/123/course", "Microsoft"],
    ["https://learn.microsoft.com/en-us/training-evil/modules/course", "Microsoft"],
    ["https://developers.google.com/community/article", "Google"],
    ["https://www.coursera.org/learn/unknown-course", "Google"],
    ["https://ocw.mit.edu/courses/example/", "Stanford University"],
    ["https://edu.alibabacloud.com/course/353/info", "Google"],
    ["https://edu.alibabacloud.com.evil.com/course/353/info", "Alibaba Cloud"],
    ["https://community.alibabacloud.com/course/353/info", "Alibaba Cloud"],
    ["https://edu.alibabacloud.com/course/353/info-enrollment", "Alibaba Cloud"],
    ["https://edu.alibabacloud.com/course/767/enroll", "Alibaba Cloud"],
    ["https://edu.alibabacloud.com/course/767-info", "Alibaba Cloud"],
    ["https://edu.alibabacloud.com/promotion/free-training", "Alibaba Cloud"],
  ])("does not accept an asserted authority label for %s", (url, provider) => {
    const result = check(sample(url, provider));
    expect(result.ready).toBe(false);
    expect(result.quality.issueCodes).toContain("unverified-source-authority");
  });

  it.each([
    ["https://ocw.mit.edu/courses/15-060-data-models-and-decisions-fall-2014/", "MIT OpenCourseWare"],
    ["https://web.dev/learn/accessibility/", "Google"],
    ["https://academy.hubspot.com/courses/digital-marketing", "HubSpot"],
    ["https://online.stat.psu.edu/stat200/Lesson01", "Penn State"],
    ["https://online.stat.psu.edu/stat501/Lesson01", "Pennsylvania State University"],
    ["https://www.cs.cmu.edu/~213/labs.html", "Carnegie Mellon University"],
    ["https://www.adobe.com/learn/illustrator/web/drawing-tools-basics", "Adobe"],
    ["https://trailhead.salesforce.com/content/learn/modules/business-process-mapping", "Salesforce"],
    ["https://docs.aws.amazon.com/hands-on/latest/host-static-website/host-static-website.html", "AWS"],
    ["https://developer.android.com/courses/android-basics-compose/course", "Google"],
    ["https://cs50.harvard.edu/x/", "Harvard University"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/", "Stanford University"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/calendar.html", "Stanford University"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/lectures/02-design-discovery.pdf", "Stanford University"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/lectures/12-heuristic-evaluation.pdf", "Stanford University"],
    ["https://hci.stanford.edu/courses/cs147/2026/au/lectures/14-usability-testing.pdf", "Stanford University"],
    ["https://see.stanford.edu/Course/CS229", "Stanford University"],
    ["https://oyc.yale.edu/economics/econ-252-11", "Yale University"],
    ["https://developers.google.com/machine-learning/crash-course", "Google"],
    ["https://learn.microsoft.com/en-us/training/modules/get-started-with-power-bi/1-introduction", "Microsoft Learn"],
    ["https://edu.alibabacloud.com/course/767", "Alibaba Cloud"],
    ["https://edu.alibabacloud.com/course/860/", "Alibaba Cloud Academy"],
  ])("permits an official teaching entry %s", (url, provider) => {
    expect(check(sample(url, provider)).ready).toBe(true);
  });

  it("limits university textbook sections to reading material", () => {
    expect(check(sample("https://algs4.cs.princeton.edu/24pq/index.php", "Princeton University", "guide")).ready).toBe(true);
    expect(check(sample("https://algs4.cs.princeton.edu/15uf/", "Princeton University", "guide")).ready).toBe(true);
    expect(check(sample("https://openstax.org/books/principles-marketing/pages/1-1-marketing-and-the-marketing-process", "OpenStax", "guide")).ready).toBe(true);
  });

  it.each(["paid", "mixed"])("permits honest %s company training with a free alternative", cost => {
    expect(check(sample("https://www.skills.google/course_templates/552", "Google Cloud", "course", cost)).ready).toBe(true);
  });

  it.each(["free", "paid", "mixed"])("permits verified Chinese company %s courses as a fallback", cost => {
    expect(check(sample("https://edu.alibabacloud.com/course/353/info", "Alibaba Cloud Academy", "course", cost)).ready).toBe(true);
  });

  it("does not treat an official reference publisher as a course provider", () => {
    expect(check(sample("https://docs.getdbt.com/best-practices/how-we-structure/1-guide-overview", "dbt Labs")).quality.issueCodes).toContain("unverified-source-authority");
  });

  it("still requires the exact cited course URL, not a different catalog-shaped route", () => {
    const value = sample("https://edu.alibabacloud.com/course/767/info", "Alibaba Cloud");
    value.annotations[0]!.url = "https://edu.alibabacloud.com/course/767";
    expect(check(value).quality.issueCodes).toContain("unreferenced-url");
  });

  it("checks alternative resources too and reports no URLs or titles in diagnostics", () => {
    const value = sample("https://ocw.mit.edu/courses/15-060-data-models-and-decisions-fall-2014/", "MIT");
    value.candidate.resources[1]!.url = "https://www.woshipm.com/online/3569229.html";
    value.annotations[1]!.url = value.candidate.resources[1]!.url;
    const observer = vi.fn();
    const before = JSON.stringify(value);
    const result = validateResearchCandidate(value.candidate, value.annotations, context, { onQualityDiagnostic: observer });
    expect(result.ready).toBe(false);
    expect(observer.mock.calls[0]?.[0].evidenceIssueCodes).toContain("unverified-source-authority");
    expect(JSON.stringify(observer.mock.calls)).not.toContain("woshipm");
    expect(JSON.stringify(value)).toBe(before);
  });
});
