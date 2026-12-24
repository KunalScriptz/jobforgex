const JOB_BOARD_HOSTS = new Set([
  "linkedin.com",
  "indeed.com",
  "glassdoor.com",
  "greenhouse.io",
  "lever.co",
  "workable.com",
  "seek.com.au",
  "seek.co.nz",
  "jobstreet.com",
  "jobsdb.com",
  "naukri.com",
  "monster.com",
  "ziprecruiter.com",
  "simplyhired.com",
  "wellfound.com",
  "hired.com",
  "dice.com",
  "careerbuilder.com",
  "angel.co",
]);

/** Guess a company domain from its name string. Last resort only. */
export function guessDomain(company: string): string {
  return company
    .toLowerCase()
    .replace(
      /\b(inc|llc|ltd|corp|corporation|co|company|gmbh|plc|technologies|solutions|services|group)\b\.?/g,
      ""
    )
    .replace(/[^a-z0-9]/g, "") + ".com";
}

/** Extract a clean hostname from a job URL, stripping www. prefix.
 *  Returns null for job-board hosts (their favicon is misleading) and on parse failure. */
export function hostnameFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const normalised = url.startsWith("http") ? url : `https://${url}`;
    const hostname = new URL(normalised).hostname.replace(/^www\./, "").toLowerCase();
    // Block known job boards
    if (JOB_BOARD_HOSTS.has(hostname)) return null;
    // Also block subdomains of job boards (e.g. boards.greenhouse.io)
    for (const board of JOB_BOARD_HOSTS) {
      if (hostname.endsWith("." + board)) return null;
    }
    return hostname;
  } catch {
    return null;
  }
}

/** Resolve the best company domain: stored domain > job URL hostname > name guess. */
export function resolveCompanyDomain(input: {
  domain?: string | null;
  url?: string | null;
  company: string;
}): string {
  return input.domain || hostnameFromUrl(input.url) || guessDomain(input.company);
}

/** First one or two initials from a company name, for the initials-chip fallback. */
export function companyInitials(company: string): string {
  return company
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("") || "?";
}

// Hosted ATS boards put the company in the first path segment, e.g. jobs.lever.co/acme/123.
const ATS_PATH_HOSTS = ["greenhouse.io", "lever.co", "ashbyhq.com", "workable.com", "breezy.hr", "recruitee.com", "teamtailor.com"];
// Career-site subdomains to drop: careers.acme.com -> acme.com.
const CAREER_SUBDOMAINS = new Set(["www", "careers", "career", "jobs", "job", "apply", "join", "work", "hire", "hiring", "boards", "talent"]);
// Bare domains ("solumn.ai") are only treated as links for these endings, so "Node.js" stays a name.
const COMMON_TLDS = new Set([
  "com", "ai", "io", "co", "in", "net", "org", "dev", "app", "tech", "xyz", "so", "sh", "gg", "me", "us", "uk", "de",
  "fr", "nl", "eu", "sg", "au", "ca", "ch", "se", "es", "it", "ie", "jp", "my", "ph", "id", "ae", "il", "nz", "hk",
  "cloud", "studio", "health", "finance", "bio", "systems", "inc", "ltd", "global", "world", "works", "team",
  "agency", "digital", "software", "site", "page", "solutions", "ventures", "capital", "labs", "careers", "jobs",
]);
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);

function prettifySlug(slug: string): string {
  return slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
}

/** Company name and domain from a pasted link or bare domain: "https://solumn.ai/" -> Solumn / solumn.ai.
 *  Returns null for plain names and for job-board links that don't name the company (LinkedIn, Indeed...). */
export function companyFromUrl(input: string): { name: string; domain: string; url: string } | null {
  const raw = (input || "").trim();
  if (!raw || /\s/.test(raw)) return null;
  const hasScheme = /^https?:\/\//i.test(raw);
  if (!hasScheme && !/^([a-z0-9-]+\.)+[a-z]{2,}(?:[/?#].*)?$/i.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  if (!hasScheme && !COMMON_TLDS.has(labels[labels.length - 1])) return null;
  const url = hasScheme ? parsed.href : `https://${raw}`;

  const ats = ATS_PATH_HOSTS.find((h) => host === h || host.endsWith("." + h));
  if (ats) {
    const slug = parsed.pathname.split("/").filter(Boolean)[0];
    return slug && !/^(jobs?|embed|v\d+)$/i.test(slug) ? { name: prettifySlug(slug), domain: "", url } : null;
  }
  if (!hostnameFromUrl(host)) return null; // a job board: the host isn't the employer

  // Registrable domain: last two labels, or three for "acme.co.uk" style endings.
  const sld = labels.length >= 3 && SECOND_LEVEL.has(labels[labels.length - 2]) && labels[labels.length - 1].length === 2;
  const keep = sld ? 3 : 2;
  const rest = labels.slice(0, labels.length - keep).filter((l) => !CAREER_SUBDOMAINS.has(l));
  const domain = labels.slice(labels.length - keep).join(".");
  const brand = labels[labels.length - keep];
  // A meaningful subdomain left over (e.g. "acme.notion.site") is the better name.
  const hosted = rest.length > 0 && ["site", "page", "pages", "notion", "webflow", "framer"].includes(brand);
  const name = prettifySlug(hosted ? rest[rest.length - 1] : brand);
  return name ? { name, domain: hosted ? host : domain, url } : null;
}
