import { lookupLearningPublisher } from "./source-authority";

// Previously reviewed teaching pages are leads only. The current search must
// independently cite each page before it can receive an outline reference.
const topics: [RegExp, string[], string[]][] = [
  [/\b(?:gis|geospatial|cartography|spatial|mapping|geography)\b|地理信息|测绘|空间分析|制图/iu,
    ["spatial analysis", "geographic information systems labs"],
    ["https://ocw.mit.edu/courses/11-205-introduction-to-spatial-analysis-fall-2019/",
      "https://ocw.mit.edu/courses/11-520-a-workshop-on-geographic-information-systems-fall-2005/pages/labs/"]],
  [/\b(?:ux|ui|hci|usability|interaction design|user research|user experience)\b|交互设计|用户研究|用户体验|可用性测试/iu,
    ["human computer interaction", "usability testing exercises"],
    ["https://ocw.mit.edu/courses/6-831-user-interface-design-and-implementation-spring-2011/",
      "https://hci.stanford.edu/courses/cs147/2026/au/"]],
  [/\b(?:data analyst|analytics|statistics|statistical|regression|experimentation|a\/b testing)\b|统计|回归分析|数据分析|实验设计/iu,
    ["applied statistics", "regression analysis exercises"],
    ["https://online.stat.psu.edu/stat200/Lesson01", "https://online.stat.psu.edu/stat501/Lesson01"]],
  [/\b(?:data|sql|databases?|analytics|business intelligence|power bi)\b|数据|商业智能|报表/iu,
    ["SQL database queries", "visual analytics lab"],
    ["https://cs50.harvard.edu/sql/", "https://learn.microsoft.com/en-us/training/modules/get-started-with-power-bi/",
      "https://edu.alibabacloud.com/course/767"]],
  [/\b(?:machine learning|ml|ai|artificial intelligence|deep learning|data scien\w+)\b|机器学习|深度学习|人工智能|数据科学/iu,
    ["machine learning models", "supervised learning exercises"],
    ["https://cs229.stanford.edu/main_notes.pdf", "https://developers.google.com/machine-learning/problem-framing"]],
  [/\b(?:cloud|aws|devops|deployment|infrastructure)\b|云计算|云架构|运维/iu,
    ["cloud infrastructure", "static website deployment lab"],
    ["https://docs.aws.amazon.com/hands-on/latest/host-static-website/host-static-website.html", "https://edu.alibabacloud.com/course/353/info"]],
  [/\b(?:programming|software|developer|full.stack|python|computer science)\b|程序设计|开发|编程|软件工程/iu,
    ["computer science fundamentals", "programming assignments"], ["https://cs50.harvard.edu/x/"]],
  [/\b(?:operating systems|systems programming|computer systems)\b|操作系统|计算机系统/iu,
    ["systems programming", "computer systems lab"], ["https://www.cs.cmu.edu/~213/labs.html"]],
  [/\b(?:project management|project manager|business process|operations management)\b|项目管理|项目经理|业务流程/iu,
    ["project management", "process mapping"],
    ["https://ocw.mit.edu/courses/1-040-project-management-spring-2004/pages/lecture-notes/",
      "https://trailhead.salesforce.com/content/learn/modules/business-process-mapping"]],
  [/\b(?:web|front.end|frontend|accessibility)\b|前端|无障碍/iu,
    ["web accessibility", "accessible interfaces"], ["https://web.dev/learn/accessibility/"]],
  [/\bandroid\b|安卓/iu, ["Android development", "Compose practice"],
    ["https://developer.android.com/courses/android-basics-compose/course"]],
  [/\b(?:graphic design|illustrator|illustration|vector drawing)\b|插画|平面设计/iu,
    ["vector graphics", "illustration techniques"], ["https://www.adobe.com/learn/illustrator/web/drawing-tools-basics"]],
  [/\b(?:marketing|seo|marketer)\b|营销|市场推广/iu, ["digital marketing", "inbound marketing"],
    ["https://academy.hubspot.com/courses/digital-marketing"]],
];

export function courseSearch(terms: string[]) {
  const matches = terms.map(term => topics.filter(([pattern]) => pattern.test(term.normalize("NFKC"))));
  const urls = [...new Set(matches.flatMap(group => group.flatMap(([, , pages]) => pages)))];
  const courseLeads = urls.flatMap(url => {
    const source = lookupLearningPublisher(url);
    return !source || source.kind === "official-reference" ? [] : [{ ...source, url }];
  });
  const priority = (lead: typeof courseLeads[number]) =>
    lead.kind === "university-course" ? 0 : lead.publisherCountry === "US" ? 1 : 2;
  return {
    courseLeads: courseLeads.sort((a, b) => priority(a) - priority(b)).slice(0, 6),
    queries: matches.map((group, i) => group.length
      ? [...new Set(group.flatMap(([, terms]) => terms))].slice(0, 4)
      : [terms[i] + " open course syllabus", terms[i] + " practical lab assignments"]),
  };
}
