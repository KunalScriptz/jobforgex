// JobForge Extension Content Script
// Note: Host permissions ("<all_urls>") were removed from manifest.json for Chrome Web Store policy compliance.
// Script injection is declaratively scoped to job portals defined under content_scripts.matches.
(function () {
  if (window.__jobforgeInjected) return;
  window.__jobforgeInjected = true;

  const HOST_FALLBACK = "https://jobforgeapi.helixos.pro";
  const WEB_FALLBACK = "https://jobforge.helixos.pro";

  // Don't inject on the JobForge app itself.
  const selfHosts = [/^localhost$/i, /^127\.0\.0\.1$/i, /^0\.0\.0\.0$/i];
  if (selfHosts.some((r) => r.test(location.hostname))) return;

  // ---------- Scraping heuristics ---------------------------------------

  function text(el) { return (el && (el.innerText || el.textContent) || "").trim(); }
  function pickMeta(name) {
    const el = document.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
    return el ? el.getAttribute("content") : "";
  }

  function guessTitle() {
    const host = location.hostname.replace(/^www\./, "");
    // Site-specific title selectors (JobStreet/SEEK expose the true job title
    // via data-automation; the page h1 is the search-results heading).
    if (host.includes("jobstreet.") || host.includes("seek.co")) {
      const el = document.querySelector('[data-automation="job-detail-title"], [data-automation="jobTitle"]');
      const v = el && text(el);
      if (v) return v;
    }
    // Structured data (JobPosting.title)
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        const parsed = JSON.parse(s.textContent || "null");
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        const nodes = [];
        for (const n of arr) {
          if (!n) continue;
          nodes.push(n);
          if (Array.isArray(n["@graph"])) nodes.push(...n["@graph"]);
        }
        for (const n of nodes) {
          if (n && n["@type"] === "JobPosting" && n.title) return String(n.title).trim();
        }
      }
    } catch (_) {}
    return (
      text(document.querySelector("h1")) ||
      pickMeta("og:title") ||
      document.title.split(/[|\-–]/)[0].trim()
    );
  }

  function guessCompany() {
    const host = location.hostname.replace(/^www\./, "");
    // Naukri-specific
    if (host.includes("naukri.com")) {
      const n = document.querySelector('.styles_jd-header-comp-name__MvqAI a, .jd-header-comp-name a, .comp-name, [class*="companyName"] a, [class*="comp-name"]');
      if (n && text(n)) return text(n);
    }
    if (host.includes("indeed.com")) {
      const n = document.querySelector('[data-testid="inlineHeader-companyName"] a, [data-testid="inlineHeader-companyName"], [data-company-name="true"]');
      if (n && text(n)) return text(n);
    }
    if (host.includes("glassdoor.")) {
      const n = document.querySelector('[data-test="employer-name"], [class*="EmployerProfile_employerName"]');
      if (n && text(n)) return text(n);
    }
    if (host.includes("jobstreet.") || host.includes("seek.co")) {
      const n = document.querySelector('[data-automation="advertiser-name"], [data-automation="job-detail-company"]');
      if (n && text(n)) return text(n);
    }
    // 1. Structured data (JobPosting schema)
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        const parsed = JSON.parse(s.textContent || "null");
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        for (const node of arr) {
          const t = node && (node["@type"] || (node["@graph"] && "graph"));
          if (!node) continue;
          if (t === "JobPosting" && node.hiringOrganization) {
            const n = typeof node.hiringOrganization === "string" ? node.hiringOrganization : node.hiringOrganization.name;
            if (n) return String(n).trim();
          }
          if (node["@graph"]) {
            for (const g of node["@graph"]) {
              if (g && g["@type"] === "JobPosting" && g.hiringOrganization) {
                const n = typeof g.hiringOrganization === "string" ? g.hiringOrganization : g.hiringOrganization.name;
                if (n) return String(n).trim();
              }
            }
          }
        }
      }
    } catch (_) {}
    // LinkedIn-specific selectors (run before generic meta because og:site_name = "LinkedIn")
    if (host.includes("linkedin.com")) {
      const liSelectors = [
        '.job-details-jobs-unified-top-card__company-name a',
        '.job-details-jobs-unified-top-card__company-name',
        '.jobs-unified-top-card__company-name a',
        '.jobs-unified-top-card__company-name',
        '.topcard__org-name-link',
        '.topcard__flavor a',
        'a[data-tracking-control-name*="topcard-org-name"]',
        'a[href*="/company/"]',
      ];
      for (const sel of liSelectors) {
        const el = document.querySelector(sel);
        const n = el && text(el);
        if (n && n.length < 100 && !/linkedin/i.test(n)) return n;
      }
    }
    // 2. Common meta tags
    const metaCompany =
      pickMeta("twitter:data1") ||
      document.querySelector('meta[name="twitter:label1"][content*="ompany"]')?.nextElementSibling?.getAttribute("content");
    if (metaCompany && !/salary|location|linkedin/i.test(metaCompany)) return metaCompany.trim();
    // Greenhouse: job-boards.greenhouse.io/<slug>/jobs/<id>
    if (host.includes("greenhouse.io")) {
      const gh = document.querySelector('.company-name, [class*="company"]');
      if (gh && text(gh)) return text(gh).replace(/^at\s+/i, "");
      const m = location.pathname.match(/^\/([^\/]+)/);
      if (m) return prettify(m[1]);
    }
    // Lever: jobs.lever.co/<company>/<id>
    if (host.includes("lever.co")) {
      const lv = document.querySelector('.main-header-logo img, .main-header-text');
      if (lv) { const n = lv.getAttribute?.("alt") || text(lv); if (n) return n.trim(); }
      const m = location.pathname.match(/^\/([^\/]+)/);
      if (m) return prettify(m[1]);
    }
    if (host.includes("ashbyhq.com")) {
      const m = location.pathname.match(/^\/([^\/]+)/);
      if (m) return prettify(m[1]);
    }
    // Workable: apply.workable.com/<company-slug>/j/<id>/
    if (host.includes("workable.com")) {
      const wk = document.querySelector('[data-ui="company-name"], .styles--company, [class*="companyName"]');
      if (wk && text(wk)) return text(wk);
      const m = location.pathname.match(/^\/([^\/]+)/);
      if (m) return prettify(m[1]);
    }
    // LinkedIn / Indeed / generic
    const li = document.querySelector('a[href*="/company/"], a[data-tracking-control-name*="company"]');
    if (li && text(li)) return text(li).trim();
    const generic = document.querySelector('[data-company-name], [data-testid*="company" i], [class*="companyName" i], [class*="employer" i]');
    if (generic && text(generic)) return text(generic).trim();
    const og = pickMeta("og:site_name");
    if (og && og.toLowerCase() !== "linkedin") return og;
    // Title pattern: "Job Title at Company"
    const t = document.title;
    const atMatch = t.match(/\s+at\s+([^|\-–—]+)/i);
    if (atMatch) return atMatch[1].trim();
    const pipeMatch = t.split(/[|\-–—]/).map((s) => s.trim()).filter(Boolean);
    if (pipeMatch.length >= 2) return pipeMatch[pipeMatch.length - 1];
    return prettify(host.split(".")[0]);
  }

  function guessDescription() {
    const host = location.hostname.replace(/^www\./, "");

    function cleanDescriptionText(value) {
      let s = String(value || "")
        .replace(/\r/g, "\n")
        .replace(/[ \t]+/g, " ")
        .replace(/\n[ \t]+/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      s = s.replace(/^About the job\s*/i, "").trim();
      s = s.replace(/\b(?:Show more|Show less|See more|See less)\b\s*$/i, "").trim();
      return s;
    }

    function goodDescription(value) {
      const s = cleanDescriptionText(value);
      if (s.length < 120) return "";
      // If this is the LinkedIn results/sidebar shell, it contains these list
      // markers before the real job text. Reject it instead of saving junk.
      if (/99\+ results/i.test(s) || /How promoted jobs are ranked/i.test(s) || /Selected,\s+/i.test(s)) return "";
      return s;
    }

    function findLinkedInAboutText() {
      // LinkedIn changes wrapper classes frequently. The stable visible anchor
      // is the "About the job" heading; choose the smallest container around it
      // that contains enough text, not the whole page/results list.
      const candidates = [];
      const nodes = Array.from(document.querySelectorAll("section, article, div"));
      for (const el of nodes) {
        const t = text(el);
        if (!/\bAbout the job\b/i.test(t) || t.length < 120) continue;
        const cleaned = goodDescription(t);
        if (!cleaned) continue;
        candidates.push({ el, cleaned, len: t.length });
      }
      candidates.sort((a, b) => a.len - b.len);
      return candidates[0]?.cleaned || "";
    }

    function tryExpandLinkedInDescription() {
      const buttons = Array.from(document.querySelectorAll("button, span[role='button']"));
      for (const btn of buttons) {
        const label = `${btn.getAttribute("aria-label") || ""} ${text(btn)}`;
        if (/show more|see more|more description/i.test(label)) {
          try { btn.click(); } catch (_) {}
        }
      }
    }

    if (host.includes("linkedin.com")) tryExpandLinkedInDescription();

    // Site-specific JD containers (strip nav, sidebars, "similar jobs", etc.)
    const siteSelectors = {
      "naukri.com": [
        '.styles_JDC__dang-inner-html__h0K4t',
        '.job-desc',
        'section.styles_job-desc-container__txpYf',
        '[class*="JDC__dang-inner-html"]',
      ],
      "glassdoor.": [
        '[class*="JobDetails_jobDescription"]',
        '.jobDescriptionContent',
        '#JobDescriptionContainer',
      ],
      "linkedin.com": [
        '#job-details',
        '.jobs-description__content',
        '.show-more-less-html__markup',
        '.description__text',
        'article.jobs-description__container .jobs-description-content__text',
        '.jobs-description-content__text--stretch',
        '.jobs-description__content .jobs-box__html-content',
        '.jobs-description-content__text',
        'article.jobs-description__container',
        '.jobs-description',
        '.jobs-box__html-content',
      ],
      "indeed.com": [
        '#jobDescriptionText',
      ],
      "jobstreet.": [
        '[data-automation="jobAdDetails"]',
        '[data-automation="jobDescription"]',
      ],
      "seek.co": [
        '[data-automation="jobAdDetails"]',
      ],
      "workable.com": [
        '[data-ui="job-description"]',
        '#job-description',
        '.job-description',
        'section[class*="description"]',
      ],
    };
    for (const key of Object.keys(siteSelectors)) {
      if (!host.includes(key)) continue;
      for (const sel of siteSelectors[key]) {
        try {
          const el = document.querySelector(sel);
          const v = el && goodDescription(text(el));
          if (v) return v;
        } catch (_) {}
      }
      // Site recognised but no JD panel is currently rendered
      // (e.g. LinkedIn search-results view with no job selected).
      // Do NOT fall back to <main>/<body> — that dumps the whole page.
      if (host.includes("linkedin.com")) return findLinkedInAboutText();
    }
    // Structured data (including JobPosting nested under a top-level @graph array,
    // which the site-specific selectors above can't see and which some ATS/self-hosted
    // career pages use instead of a flat JobPosting node).
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        const parsed = JSON.parse(s.textContent || "null");
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        const nodes = [];
        for (const n of arr) {
          if (!n) continue;
          nodes.push(n);
          if (Array.isArray(n["@graph"])) nodes.push(...n["@graph"]);
        }
        for (const node of nodes) {
          if (node && node["@type"] === "JobPosting" && node.description) {
            const tmp = document.createElement("div");
            tmp.innerHTML = String(node.description);
            const t = (tmp.innerText || tmp.textContent || "").trim();
            const cleaned = goodDescription(t);
            if (cleaned) return cleaned;
          }
        }
      }
    } catch (_) {}
    const metaDescription = goodDescription(pickMeta("og:description") || pickMeta("description"));
    if (metaDescription) return metaDescription;
    const candidates = [
      '[data-testid*="job-description"]',
      "#job_description",
      ".job-description",
      ".jobs-description__content",
      "#content",
      "main",
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el) {
        const v = goodDescription(text(el));
        if (v) return v;
      }
    }
    return text(document.body).slice(0, 20000);
  }

  function guessLocation() {
    const host = location.hostname.replace(/^www\./, "");
    function cleanLocText(v) {
      if (!v) return "";
      let s = String(v).replace(/\s+/g, " ").trim();
      s = s.replace(/\b(?:Hybrid|On-site|Onsite|Remote|Full-time|Part-time|Contract|Internship)\b\s*$/i, "").trim();
      s = s.replace(/\s*\((?:Hybrid|On-site|Onsite|Remote)\)\s*$/i, "").trim();
      // LinkedIn primary-description looks like:
      //   "Singapore, Singapore · Reposted 4 hours ago · Over 100 people clicked apply"
      // Take the first bullet-separated chunk that actually looks like a location.
      const parts = s.split(/[·•|]/).map((p) => p.trim()).filter(Boolean);
      const bad = /(ago|applicant|apply|promoted|reposted|early|viewed|actively|hiring|posted|school alumni|works here|response insights|full[-\s]?time|part[-\s]?time|contract|internship|hybrid|on[-\s]?site|remote only)/i;
      for (const p of parts) {
        const cleaned = p
          .replace(/\s+(?:\d+\s+)?(?:minutes?|hours?|days?|weeks?|months?)\s+ago\b.*$/i, "")
          .replace(/\s+reposted\b.*$/i, "")
          .replace(/\s+\d+\s+applicants?\b.*$/i, "")
          .replace(/\s+over\s+\d+\s+people\b.*$/i, "")
          .replace(/\s+promoted\b.*$/i, "")
          .replace(/\s+no response insights\b.*$/i, "")
          .replace(/\s*\((?:Hybrid|On-site|Onsite|Remote)\)\s*$/i, "")
          .trim();
        if (cleaned && !bad.test(cleaned) && cleaned.length <= 80 && /[A-Za-z]/.test(cleaned)) return cleaned;
      }
      return parts[0] || s;
    }
    function looksLikeLocation(v) {
      const s = cleanLocText(v);
      if (!s || s.length > 80) return "";
      if (/^(hybrid|on[-\s]?site|onsite|remote|full[-\s]?time|part[-\s]?time|contract|internship)$/i.test(s)) return "";
      if (/(applicant|apply|ago|reposted|promoted|school alumni|works here|response insights|job poster|hiring team|premium|match details|tailor my resume|feed|notification|messaging|my network|for business|viewed|saved|easy apply|results?\b|people|connections?|followers?)/i.test(s)) return "";
      // City/country formats, regions, or "Remote" with a country are OK.
      if (/,/.test(s) || /\b(remote|singapore|malaysia|india|indonesia|philippines|australia|new zealand|united states|united kingdom|canada|germany|france|netherlands|uae|dubai|bay area)\b/i.test(s)) return s;
      return "";
    }
    // Text that belongs to LinkedIn's chrome, not the selected job: nav bar, results list, header.
    const LI_EXCLUDE = 'nav, header, [role="navigation"], .global-nav, .scaffold-layout__list, .jobs-search-results-list, [class*="jobs-search-results"], [class*="job-card"], .visually-hidden, .a11y-text';
    function linkedInDetailsRoot() {
      return document.querySelector(
        '.job-details-jobs-unified-top-card, .jobs-unified-top-card, .top-card-layout, .jobs-search__job-details--container, .jobs-details, .job-view-layout, [class*="job-details"], .scaffold-layout__detail'
      );
    }
    function linkedInLocationFromTopCard() {
      const detail = linkedInDetailsRoot();
      // 1. The meta line under the title: "Singapore, Singapore · 3 months ago · Over 100 people clicked apply".
      //    Its first bullet chunk is the location. Pick the smallest element that holds the whole line.
      const metaRoots = detail ? [detail] : [document];
      for (const root of metaRoots) {
        const lines = [];
        for (const el of Array.from(root.querySelectorAll("span, div, p"))) {
          if (el.closest(LI_EXCLUDE)) continue;
          const raw = text(el);
          if (!raw || raw.length > 300 || !/[·•]/.test(raw)) continue;
          if (!/\b(ago|applicants?|clicked apply|people|reposted|posted)\b/i.test(raw)) continue;
          lines.push(raw);
        }
        lines.sort((a, b) => a.length - b.length);
        for (const raw of lines) {
          const first = raw.split(/[·•]/)[0].trim();
          const v = looksLikeLocation(first) || (/^remote$/i.test(first) ? "Remote" : "");
          if (v) return v;
        }
      }
      if (!detail) return ""; // no job pane found: don't guess from the page chrome
      // 2. Known (older) top-card selectors, still inside the details pane only.
      const selectors = [
        '.job-details-jobs-unified-top-card__primary-description-container span',
        '.job-details-jobs-unified-top-card__tertiary-description-container span',
        '.job-details-jobs-unified-top-card__bullet',
        '.jobs-unified-top-card__primary-description span',
        '.jobs-unified-top-card__subtitle-primary-grouping span',
        '.jobs-unified-top-card__bullet',
        '.topcard__flavor--bullet',
        '[class*="primary-description"] span',
        '[class*="tertiary-description"] span',
      ];
      for (const sel of selectors) {
        for (const el of Array.from(detail.querySelectorAll(sel))) {
          if (el.closest(LI_EXCLUDE)) continue;
          const v = looksLikeLocation(text(el));
          if (v) return v;
        }
      }
      return "";
    }
    if (host.includes("linkedin.com")) {
      const liLoc = linkedInLocationFromTopCard();
      if (liLoc) return liLoc;
    }
    // 1. Structured data (JobPosting.jobLocation)
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        const parsed = JSON.parse(s.textContent || "null");
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        const nodes = [];
        for (const n of arr) {
          if (!n) continue;
          nodes.push(n);
          if (Array.isArray(n["@graph"])) nodes.push(...n["@graph"]);
        }
        for (const n of nodes) {
          if (n && n["@type"] === "JobPosting") {
            if (n.jobLocationType && /telecommute|remote/i.test(String(n.jobLocationType))) return "Remote";
            const locs = Array.isArray(n.jobLocation) ? n.jobLocation : (n.jobLocation ? [n.jobLocation] : []);
            for (const loc of locs) {
              if (typeof loc === "string" && loc.trim()) return loc.trim();
              const a = loc && loc.address;
              if (a) {
                if (typeof a === "string") return a.trim();
                const parts = [a.addressLocality, a.addressRegion, a.addressCountry].filter(Boolean);
                if (parts.length) return parts.join(", ");
              }
            }
          }
        }
      }
    } catch (_) {}
    // 2. Site-specific selectors
    const siteSelectors = {
      "linkedin.com": [
        '.job-details-jobs-unified-top-card__primary-description-container',
        '.job-details-jobs-unified-top-card__tertiary-description-container',
        '.job-details-jobs-unified-top-card__primary-description-container .tvm__text',
        '.jobs-unified-top-card__bullet',
        '.jobs-unified-top-card__primary-description',
        '.jobs-unified-top-card__subtitle-primary-grouping .jobs-unified-top-card__bullet',
        '.topcard__flavor--bullet',
        '.topcard__flavor.topcard__flavor--bullet',
      ],
      "indeed.com": [
        '[data-testid="inlineHeader-companyLocation"]',
        '[data-testid="jobsearch-JobInfoHeader-companyLocation"]',
      ],
      "glassdoor.": [
        '[data-test="location"]',
        '[class*="JobDetails_location"]',
      ],
      "naukri.com": [
        '.styles_jhc__location__W_pVs a',
        '.loc a',
        '[class*="location"] a',
      ],
      "greenhouse.io": ['.location', '.job__location', '[class*="location"]'],
      "lever.co":      ['.location', '.posting-categories .location', '[class*="location"]'],
      "ashbyhq.com":   ['[class*="location"]'],
      "jobstreet.":    ['[data-automation="job-detail-location"]', '[data-automation="job-location"]'],
      "seek.co":       ['[data-automation="job-detail-location"]'],
      "workable.com":  ['[data-ui="job-location"]', '[class*="location"]'],
    };
    for (const key of Object.keys(siteSelectors)) {
      if (!host.includes(key)) continue;
      for (const sel of siteSelectors[key]) {
        try {
          const el = document.querySelector(sel);
          const v = el && text(el);
          if (v) {
            const cleaned = cleanLocText(v);
            if (cleaned && cleaned.length < 120) return cleaned;
          }
        } catch (_) {}
      }
    }
    // 3. Generic attribute/class hints
    const generic = document.querySelector('[data-testid*="location" i], [class*="jobLocation" i], [class*="job-location" i]');
    if (generic && text(generic)) {
      const v = cleanLocText(text(generic));
      if (v.length < 120) return v;
    }
    return "";
  }

  function prettify(slug) {
    return (slug || "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function cleanCompany(name) {
    if (!name) return "";
    let s = String(name).replace(/\s+/g, " ").trim();
    // Naukri / Glassdoor concatenate ratings+reviews after the name, e.g.
    // "Infosys3.549.8K Reviews" or "Google 4.5 12K Reviews".
    s = s.replace(/\d+(\.\d+)?\s*K?\+?\s*(Ratings?|Reviews?)\s*$/i, "").trim();
    // Strip trailing rating (e.g. "4.5", "4.5★", "3.5 stars").
    s = s.replace(/\s*[\d.]+\s*(★|stars?)?\s*$/i, "").trim();
    // Any leftover trailing digits glued to the name.
    s = s.replace(/\d+(\.\d+)?$/, "").trim();
    return s;
  }

  // ---------- Gmail / Google Drive ----------------------------------------
  // Job links often arrive by email or as shared files. There the job-page heuristics above would
  // return junk ("Inbox (3)"), so these pages get their own scraping, and selected text fills fields.

  const GOOGLE_APP = /^(mail|drive|docs)\.google\.com$/i.test(location.hostname);
  const IS_GMAIL = /^mail\.google\.com$/i.test(location.hostname);

  // Sender domains that say nothing about the employer.
  const NON_EMPLOYER_DOMAINS = /(^|\.)(gmail|googlemail|google|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|aol|proton|protonmail|zoho|rediffmail|gmx|mail|yandex|linkedin|indeed|indeedemail|naukri|glassdoor|monster|foundit|wellfound|angel|ziprecruiter|dice|instahyre|hirist|iimjobs|shine|jobstreet|seek|greenhouse|greenhouse-mail|lever|hire|ashbyhq|workable|workablemail|smartrecruiters|myworkday|workday|jobvite|icims|bamboohr|breezy|recruitee|teamtailor|successfactors|taleo|otta|welcometothejungle|cutshort|turing|toptal|upwork|mailchimp|sendgrid|amazonses|hubspot|substack)\.[a-z.]+$/i;

  function brandFromDomain(domain) {
    const labels = String(domain || "").toLowerCase().split(".").filter(Boolean);
    if (labels.length < 2) return "";
    const sld = labels.length >= 3 && /^(co|com|org|net|ac)$/.test(labels[labels.length - 2]) && labels[labels.length - 1].length === 2;
    return prettify(labels[labels.length - (sld ? 3 : 2)]);
  }

  /** Role and company from a job email's subject, e.g.
   *  "Fwd: Senior AI Engineer at Solumn", "From Wipro - Next Step on your Python Agentic AI application",
   *  "Update on your application to Google for Software Engineer". Empty strings when unsure:
   *  a blank field is better than a sentence in the Title box. */
  function parseJobSubject(subject) {
    let rest = String(subject || "").replace(/^\s*((re|fwd?|fw|aw|tr)\s*:\s*)+/i, "").replace(/\s+/g, " ").trim();
    let company = "";
    let title = "";
    if (!rest) return { title, company };
    const take = (m, ti, ci) => {
      if (!m) return false;
      if (ti && m[ti] && !title) title = m[ti];
      if (ci && m[ci] && !company) company = m[ci];
      return true;
    };
    // Company first: "From Wipro - ...", "At Acme: ...", "[Acme] ..."
    const prefix = rest.match(/^(?:from|at)\s+([A-Z0-9][\w&.'’ ]{0,40}?)\s*[-–—:|]\s*(.+)$/i) || rest.match(/^\[([^\]]{2,40})\]\s*(.+)$/);
    if (prefix) { company = prefix[1].trim(); rest = prefix[2].trim(); }

    const ROLE_TAIL = String.raw`(?:\s+(?:role|position|job|opening|vacancy|opportunity))?`;
    take(rest.match(new RegExp(String.raw`\bapplication\s+to\s+(.+?)\s+for\s+(?:the\s+|an?\s+)?(.+?)${ROLE_TAIL}$`, "i")), 2, 1)
      || take(rest.match(new RegExp(String.raw`\byour\s+application\s+for\s+(?:the\s+|an?\s+)?(.+?)${ROLE_TAIL}$`, "i")), 1)
      || take(rest.match(/\byour\s+(.+?)\s+(?:application|candidacy|interview)\b/i), 1)
      || take(rest.match(new RegExp(String.raw`\b(?:opportunity|opening|application|interview|invitation|position|role|vacancy|hiring|job)\s*(?:for|:|-|–|—)\s*(?:the\s+|an?\s+)?(.+?)${ROLE_TAIL}$`, "i")), 1)
      || take(rest.match(/\b(?:applying|applied|application)\s+to\s+([A-Z0-9][\w&.'’ ]{1,40})$/i), 0, 1);
    if (!title && ROLE_WORDS.test(rest)) title = rest;

    // "Senior AI Engineer at Solumn", "ML Engineer with Zoho", "Backend Engineer - Acme"
    const split = title.match(/^(.*?)\s+(?:at|@|with)\s+(.+)$/i) || title.match(/^(.*?)\s+[-–—|]\s+(.+)$/);
    if (split && ROLE_WORDS.test(split[1]) && split[2].split(" ").length <= 5) {
      title = split[1];
      if (!company) company = split[2];
    }
    title = title
      .replace(new RegExp(ROLE_TAIL + "\\s*$", "i"), "")
      .replace(/^["'“‘]+|["'”’.!]+$/g, "")
      .trim();
    // Not a role after all ("Next step on your application", "Thank you for applying").
    if (title.split(/\s+/).length > 10 || /^(next steps?|update|thank|thanks|your|regarding|re)\b/i.test(title)) title = "";
    return { title, company: company.replace(/[.!]+$/, "").trim() };
  }

  function unwrapGoogleRedirect(href) {
    try {
      const u = new URL(href, location.href);
      if (/(^|\.)google\.com$/i.test(u.hostname) && u.pathname === "/url") return u.searchParams.get("q") || u.searchParams.get("url") || href;
    } catch (_) {}
    return href;
  }

  const JOB_LINK = /(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|myworkdayjobs\.com|smartrecruiters\.com|jobvite\.com|icims\.com|bamboohr\.com|breezy\.hr|recruitee\.com|teamtailor\.com|linkedin\.com\/jobs|indeed\.[a-z.]+\/(viewjob|rc\/clk|job)|naukri\.com\/job|wellfound\.com\/jobs|\/careers?\b|\/jobs?\b|\/apply\b|\/positions?\b|\/openings?\b|\/vacanc)/i;

  function jobLinkIn(root) {
    if (!root) return "";
    const links = Array.from(root.querySelectorAll("a[href]"))
      .map((a) => unwrapGoogleRedirect(a.getAttribute("href")))
      .filter((h) => /^https?:\/\//i.test(h) && !/unsubscribe|preferences|privacy|mailto:|\/settings/i.test(h) && !/^https?:\/\/(mail|accounts|support)\.google\.com/i.test(h));
    return links.find((h) => JOB_LINK.test(h)) || "";
  }

  function labelledLine(textBlock, labels) {
    const m = String(textBlock || "").match(new RegExp(`(?:^|\\n)\\s*(?:${labels})\\s*[:\\-–]\\s*([^\\n]{2,120})`, "i"));
    return m ? m[1].trim() : "";
  }

  /** "for the role of Senior Data Engineer", "applied for the Python Developer position", "we're hiring an ML Engineer". */
  function roleFromBody(body) {
    const patterns = [
      /\b(?:role|position|post)\s+of\s+(?:an?\s+|the\s+)?([A-Z][^.,;:\n()]{2,60}?)(?=\s+(?:at|with|in|for)\s|[.,;:\n(]|$)/,
      /\b(?:applied|applying|application|candidacy)\s+(?:for|to)\s+(?:the\s+|an?\s+|our\s+)?([A-Z][^.,;:\n()]{2,60}?)\s+(?:role|position|opening|job)\b/i,
      /\bhiring\s+(?:for\s+)?(?:an?\s+|the\s+)?([A-Z][^.,;:\n()]{2,60}?)(?=\s+(?:at|with|in|to|for)\s|[.,;:\n(]|$)/,
    ];
    for (const re of patterns) {
      const m = String(body || "").slice(0, 4000).match(re);
      if (m && ROLE_WORDS.test(m[1]) && m[1].split(/\s+/).length <= 8) return m[1].trim();
    }
    return "";
  }

  function scrapeGmail() {
    const subject = text(document.querySelector("h2.hP"));
    // The newest expanded message in the open thread.
    const bodies = Array.from(document.querySelectorAll(".a3s")).filter((b) => b.offsetParent !== null);
    const body = bodies[bodies.length - 1] || null;
    const bodyText = body ? text(body) : "";
    const senders = Array.from(document.querySelectorAll(".gD[email]"));
    const senderEmail = (senders[senders.length - 1] || senders[0])?.getAttribute("email") || "";
    const senderDomain = senderEmail.split("@")[1] || "";

    const fromSubject = parseJobSubject(subject);
    let company = fromSubject.company || labelledLine(bodyText, "company|employer|organi[sz]ation");
    if (!company && senderDomain && !NON_EMPLOYER_DOMAINS.test(senderDomain)) company = brandFromDomain(senderDomain);
    return {
      company,
      title: labelledLine(bodyText, "job title|position|role|designation") || fromSubject.title || roleFromBody(bodyText),
      url: jobLinkIn(body) || location.href,
      description: bodyText.slice(0, 20000),
      location: labelledLine(bodyText, "location|job location|work location|based in"),
    };
  }

  function scrape() {
    if (IS_GMAIL) return scrapeGmail();
    if (GOOGLE_APP) return { company: "", title: "", url: location.href, description: "", location: "" };
    return {
      company: cleanCompany(guessCompany()),
      title: guessTitle(),
      url: location.href,
      description: guessDescription(),
      location: guessLocation(),
    };
  }

  // ---------- Selected text -> field ------------------------------------

  const FIELD_IDS = { title: "jf-title", company: "jf-company", location: "jf-location", url: "jf-url", description: "jf-desc" };
  const FIELD_LABELS = { title: "Title", company: "Company", location: "Location", description: "Description", url: "URL" };
  const ROLE_WORDS = /\b(engineer|developer|programmer|manager|scientist|analyst|designer|lead|intern(ship)?|architect|consultant|specialist|director|head of|officer|associate|researcher|recruiter|administrator|executive|coordinator|technician|strategist|writer|editor|marketer|accountant|sde|swe|devops|sre|qa|tester|product owner|founding|staff|principal|vp\b|cto|ceo|fellow|trainee|apprentice)\b/i;
  const COMPANY_WORDS = /\b(inc|llc|ltd|limited|pvt|private|corp|corporation|gmbh|plc|labs?|technologies|technology|tech|solutions|systems|software|ventures|studios?|group|holdings|ai|bank|capital|consulting|services|networks|health|games)\b\.?$/i;
  const PLACE_WORDS = /\b(remote|hybrid|on[-\s]?site|singapore|malaysia|india|indonesia|philippines|thailand|vietnam|japan|korea|china|hong kong|australia|new zealand|united states|usa|u\.s\.|united kingdom|uk|canada|germany|france|netherlands|ireland|spain|italy|sweden|switzerland|poland|portugal|uae|dubai|abu dhabi|saudi|israel|bengaluru|bangalore|hyderabad|chennai|mumbai|pune|delhi|gurgaon|gurugram|noida|kolkata|kochi|ahmedabad|london|berlin|munich|amsterdam|paris|dublin|zurich|toronto|vancouver|new york|san francisco|seattle|austin|boston|chicago|sydney|melbourne|tokyo|kuala lumpur|jakarta|manila|bangkok)\b/i;

  function classifySelection(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    if (/^https?:\/\/\S+$/i.test(s)) return "url";
    const lines = s.split(/\n+/).filter((l) => l.trim());
    if (s.length > 160 || lines.length >= 3) return "description";
    const words = s.split(/\s+/).length;
    if (PLACE_WORDS.test(s) && words <= 8 && !ROLE_WORDS.test(s)) return "location";
    if (/^[A-Z][\w .'-]+,\s*[A-Z][\w .'-]+$/.test(s) && words <= 6 && !ROLE_WORDS.test(s)) return "location"; // "Austin, Texas"
    if (ROLE_WORDS.test(s)) return "title";
    if (COMPANY_WORDS.test(s) && words <= 6) return "company";
    return words <= 12 ? "title" : "description";
  }

  function selectedText() {
    const sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed) return "";
    const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    if (node && node.closest && node.closest("#jobforge-panel, #jobforge-fab-wrap")) return "";
    return sel.toString().replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
  }

  // ---------- UI --------------------------------------------------------
  // A small round button: drag it anywhere, × hides it until the page is refreshed.

  const wrap = document.createElement("div");
  wrap.id = "jobforge-fab-wrap";
  const fab = document.createElement("button");
  fab.id = "jobforge-fab";
  fab.type = "button";
  fab.title = "Save to JobForge (drag to move)";
  fab.setAttribute("aria-label", "Save to JobForge");
  fab.innerHTML = `<img src="${chrome.runtime.getURL("icon-32.png")}" alt="" />`;
  const hideBtn = document.createElement("button");
  hideBtn.id = "jobforge-fab-close";
  hideBtn.type = "button";
  hideBtn.title = "Hide until you refresh the page";
  hideBtn.setAttribute("aria-label", "Hide JobForge button");
  hideBtn.textContent = "×";
  wrap.append(fab, hideBtn);
  document.documentElement.appendChild(wrap);

  const POS_KEY = "jobforge_fab_pos_v2";
  requestAnimationFrame(() => {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(POS_KEY) || "null"); } catch (_) {}
    if (saved && typeof saved.left === "number" && typeof saved.top === "number") applyPos(saved.left, saved.top);
    else applyPos(window.innerWidth - wrap.offsetWidth - 20, window.innerHeight - wrap.offsetHeight - 20);
  });
  window.addEventListener("resize", () => {
    const r = wrap.getBoundingClientRect();
    applyPos(r.left, r.top);
  });

  function applyPos(left, top) {
    const maxL = Math.max(0, window.innerWidth - wrap.offsetWidth - 4);
    const maxT = Math.max(0, window.innerHeight - wrap.offsetHeight - 4);
    // setProperty(..., "important") so page stylesheets can't override the position.
    wrap.style.setProperty("left", Math.min(Math.max(0, left), maxL) + "px", "important");
    wrap.style.setProperty("top", Math.min(Math.max(0, top), maxT) + "px", "important");
    if (panel) positionPanel();
  }

  // Drag: only counts as a drag past 5px, so a plain click still opens the panel.
  let dragging = false;
  let didDrag = false;
  let startX = 0, startY = 0, startL = 0, startT = 0;
  let pendingSelection = "";
  fab.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    // Read the selection now: the click that follows can clear it.
    pendingSelection = selectedText();
    dragging = true;
    didDrag = false;
    const rect = wrap.getBoundingClientRect();
    startX = e.clientX; startY = e.clientY;
    startL = rect.left; startT = rect.top;
    fab.setPointerCapture(e.pointerId);
  });
  fab.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!didDrag && Math.hypot(dx, dy) < 5) return;
    didDrag = true;
    wrap.classList.add("dragging");
    applyPos(startL + dx, startT + dy);
  });
  fab.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    wrap.classList.remove("dragging");
    try { fab.releasePointerCapture(e.pointerId); } catch (_) {}
    if (didDrag) {
      const rect = wrap.getBoundingClientRect();
      try { localStorage.setItem(POS_KEY, JSON.stringify({ left: rect.left, top: rect.top })); } catch (_) {}
    }
  });
  // Keep the page's text selection when pressing the button.
  fab.addEventListener("mousedown", (e) => e.preventDefault());

  let panel = null;
  fab.addEventListener("click", () => {
    if (didDrag) { didDrag = false; return; }
    if (panel) { closePanel(); return; }
    openPanel(pendingSelection);
  });
  hideBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closePanel();
    wrap.remove(); // in memory only: a refresh brings it back
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && panel) closePanel(); });

  function closePanel() {
    if (!panel) return;
    panel.remove();
    panel = null;
    document.removeEventListener("mouseup", onPageSelection, true);
    document.removeEventListener("keyup", onPageSelection, true);
  }

  function positionPanel() {
    if (!panel) return;
    const rect = wrap.getBoundingClientRect();
    const panelW = 340;
    const panelH = Math.min(panel.offsetHeight || 520, window.innerHeight - 20);
    // Prefer opening above the button; flip below if there's no room.
    let top = rect.top - panelH - 10;
    if (top < 10) top = Math.min(rect.bottom + 10, window.innerHeight - panelH - 10);
    let left = rect.left + rect.width / 2 - panelW / 2;
    left = Math.min(Math.max(8, left), window.innerWidth - panelW - 8);
    panel.style.setProperty("left", left + "px", "important");
    panel.style.setProperty("top", Math.max(10, top) + "px", "important");
  }

  // Which field the last selection went into, and what it held before, so "move to" can undo it.
  let lastApplied = null;
  let lastSelectionText = "";

  function field(name) { return panel && panel.querySelector("#" + FIELD_IDS[name]); }

  function applySelection(sel, target) {
    if (!panel || !sel) return;
    if (lastApplied && lastApplied.text === sel) {
      // Moving the same selection: put back what the old field had.
      const old = field(lastApplied.field);
      if (old) old.value = lastApplied.prev;
    }
    const to = target || classifySelection(sel);
    const el = field(to);
    if (!el) return;
    lastApplied = { text: sel, field: to, prev: el.value };
    el.value = to === "company" ? cleanCompany(sel) : sel;
    if (to === "description") {
      // A pasted posting often carries labelled lines: use them for fields that are still empty.
      const fill = (name, labels) => {
        const f = field(name);
        const v = labelledLine(sel, labels);
        if (f && v && !f.value.trim()) f.value = v;
      };
      fill("title", "job title|position|role|designation");
      fill("company", "company|employer|organi[sz]ation");
      fill("location", "location|job location|work location|based in");
      const link = (sel.match(/https?:\/\/[^\s)>"']+/) || [])[0];
      const urlField = field("url");
      if (link && urlField && GOOGLE_APP && urlField.value === location.href) urlField.value = link;
    }
    renderSelectionBar();
  }

  function renderSelectionBar() {
    const bar = panel && panel.querySelector("#jf-selbar");
    if (!bar) return;
    if (!lastApplied) { bar.hidden = true; return; }
    const flat = lastApplied.text.replace(/\s+/g, " ");
    const preview = flat.length > 40 ? flat.slice(0, 40) + "…" : flat;
    const others = ["title", "company", "location", "description"].filter((f) => f !== lastApplied.field);
    bar.hidden = false;
    bar.innerHTML = "";
    const label = document.createElement("div");
    label.className = "jf-sel-label";
    label.textContent = `Selection “${preview}” → ${FIELD_LABELS[lastApplied.field]}`;
    const row = document.createElement("div");
    row.className = "jf-sel-row";
    const hint = document.createElement("span");
    hint.textContent = "Move to:";
    row.appendChild(hint);
    for (const f of others) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "jf-chip";
      b.textContent = FIELD_LABELS[f];
      b.addEventListener("click", () => applySelection(lastApplied.text, f));
      row.appendChild(b);
    }
    bar.append(label, row);
  }

  function onPageSelection(e) {
    if (!panel || (e.target && e.target.closest && e.target.closest("#jobforge-panel, #jobforge-fab-wrap"))) return;
    setTimeout(() => {
      const sel = selectedText();
      if (sel && sel.length >= 2 && sel !== lastSelectionText) {
        lastSelectionText = sel;
        applySelection(sel);
      }
    }, 0);
  }

  // ---- Company suggestions (same sources as the board's "Add job": Clearbit, then Wikidata) ----
  const companyCache = new Map();

  async function clearbitSuggest(q) {
    try {
      const r = await fetch(`https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(q)}`);
      if (!r.ok) return [];
      const arr = await r.json();
      return Array.isArray(arr) ? arr.slice(0, 6).map((c) => ({ name: c.name, domain: c.domain })) : [];
    } catch (_) { return []; }
  }

  async function wikidataSuggest(q) {
    const W = "https://www.wikidata.org/w/api.php";
    try {
      const r = await fetch(`${W}?action=wbsearchentities&search=${encodeURIComponent(q)}&language=en&uselang=en&type=item&limit=3&format=json&origin=*`);
      if (!r.ok) return [];
      const hits = ((await r.json()) || {}).search || [];
      const rows = await Promise.all(hits.slice(0, 3).map(async (h) => {
        try {
          const c = await fetch(`${W}?action=wbgetclaims&entity=${h.id}&property=P856&format=json&origin=*`);
          const site = (((((await c.json()) || {}).claims || {}).P856 || [])[0] || {}).mainsnak?.datavalue?.value;
          const domain = typeof site === "string" ? new URL(site).hostname.replace(/^www\./, "").toLowerCase() : "";
          return domain && h.label ? { name: h.label, domain } : null;
        } catch (_) { return null; }
      }));
      return rows.filter(Boolean);
    } catch (_) { return []; }
  }

  /** A pasted company website ("https://solumn.ai/") becomes one local suggestion. */
  function companyFromTypedUrl(q) {
    const m = String(q).trim().match(/^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[\/?#].*)?$/i);
    if (!m || !/[\/.]/.test(q) || /\s/.test(q.trim())) return null;
    const domain = m[1].toLowerCase();
    if (!/^(https?:\/\/|www\.)/i.test(q.trim()) && !/\.(ai|io|com|co|in|dev|app|tech|net|org|xyz)$/i.test(domain)) return null;
    const name = brandFromDomain(domain);
    return name ? { name, domain } : null;
  }

  async function companySuggestions(q) {
    const key = q.toLowerCase();
    if (companyCache.has(key)) return companyCache.get(key);
    const cb = await clearbitSuggest(q);
    const exact = cb.some((c) => (c.name || "").toLowerCase() === key);
    const wd = exact || q.length < 3 ? [] : await wikidataSuggest(q);
    const seen = new Set();
    const out = [];
    for (const c of [...cb, ...wd]) {
      const k = (c.domain || c.name || "").toLowerCase();
      if (!c.name || seen.has(k)) continue;
      seen.add(k);
      out.push(c);
    }
    const result = out.slice(0, 6);
    if (companyCache.size > 100) companyCache.clear();
    companyCache.set(key, result);
    return result;
  }

  function setupCompanySuggest(input) {
    const list = document.createElement("div");
    list.className = "jf-opts";
    list.setAttribute("role", "listbox");
    list.hidden = true;
    input.insertAdjacentElement("afterend", list);
    input.setAttribute("autocomplete", "off");
    let items = [];
    let active = -1;
    let timer = null;
    let seq = 0;

    const hide = () => { list.hidden = true; items = []; active = -1; };
    const pick = (c) => { input.value = c.name; hide(); };
    const highlight = () => list.querySelectorAll("button").forEach((b, i) => b.classList.toggle("active", i === active));

    const render = (rows) => {
      items = rows;
      active = -1;
      list.textContent = "";
      if (!rows.length) { list.hidden = true; return; }
      rows.forEach((c) => {
        const b = document.createElement("button");
        b.type = "button";
        b.setAttribute("role", "option");
        const logo = document.createElement("span");
        logo.className = "jf-logo";
        logo.textContent = (c.name || "?").trim().charAt(0).toUpperCase();
        if (c.domain) {
          const img = document.createElement("img");
          img.alt = "";
          img.src = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(c.domain)}&sz=64`;
          // Google's 16px "no icon" globe means there is no real logo: keep the initial.
          img.onload = () => { if (img.naturalWidth > 16) { logo.textContent = ""; logo.appendChild(img); } };
          img.onerror = () => {};
        }
        const name = document.createElement("span");
        name.className = "jf-opt-name";
        name.textContent = c.name;
        const dom = document.createElement("span");
        dom.className = "jf-opt-domain";
        dom.textContent = c.domain || "";
        b.append(logo, name, dom);
        // pointerdown so the pick lands before the input's blur hides the list
        b.addEventListener("pointerdown", (e) => { e.preventDefault(); pick(c); });
        list.appendChild(b);
      });
      list.hidden = false;
    };

    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      const fromUrl = companyFromTypedUrl(q);
      if (fromUrl) { render([fromUrl]); return; }
      if (q.length < 2) { hide(); return; }
      const mine = ++seq;
      timer = setTimeout(async () => {
        const rows = await companySuggestions(q);
        if (mine === seq && panel && document.activeElement === input) render(rows);
      }, 250);
    });
    input.addEventListener("paste", () => setTimeout(() => {
      const fromUrl = companyFromTypedUrl(input.value);
      if (fromUrl) pick(fromUrl);
    }, 0));
    input.addEventListener("keydown", (e) => {
      if (list.hidden || !items.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % items.length; highlight(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + items.length) % items.length; highlight(); }
      else if (e.key === "Enter" && active >= 0) { e.preventDefault(); pick(items[active]); }
      else if (e.key === "Escape") { e.stopPropagation(); hide(); }
    });
    input.addEventListener("blur", () => setTimeout(hide, 120));
  }

  function openPanel(initialSelection) {
    const data = scrape();
    lastApplied = null;
    lastSelectionText = "";
    panel = document.createElement("div");
    panel.id = "jobforge-panel";
    const hint = GOOGLE_APP
      ? `<div class="jf-hint">Select text on the page (a job title, company, location or the whole posting) and it fills the matching field.${/^docs\./i.test(location.hostname) ? " Google Docs doesn't expose selected text: copy and paste it here instead." : ""}</div>`
      : `<div class="jf-hint">Tip: select text on the page to fill a field.</div>`;
    panel.innerHTML = `
      <button class="close" title="Close (Esc)">×</button>
      <h3>Save this job</h3>
      ${hint}
      <div class="jf-selbar" id="jf-selbar" hidden></div>
      <div class="field"><label>Company</label><input id="jf-company" name="jf-company" autocomplete="off" placeholder="Search, or paste the company website" /></div>
      <div class="field"><label>Title</label><input id="jf-title" name="jf-title" autocomplete="on" /></div>
      <div class="field"><label>Location</label><input id="jf-location" name="jf-location" autocomplete="on" list="jf-location-list" placeholder="e.g. Remote · Bengaluru, IN" /></div>
      <datalist id="jf-location-list"></datalist>
      <div class="field"><label>URL</label><input id="jf-url" name="jf-url" /></div>
      <div class="field"><label>Job description (preview)</label><textarea id="jf-desc" rows="6"></textarea></div>
      <div class="actions">
        <button id="jf-save">Save to board</button>
        <button id="jf-autofill" class="secondary" title="Fill matching fields on this page from your JobForge profile">Autofill</button>
      </div>
      <div class="status" id="jf-status"></div>
    `;
    document.documentElement.appendChild(panel);
    panel.querySelector("#jf-company").value = data.company;
    panel.querySelector("#jf-title").value = data.title;
    panel.querySelector("#jf-location").value = data.location || "";
    panel.querySelector("#jf-url").value = data.url;
    panel.querySelector("#jf-desc").value = data.description || "";
    setupCompanySuggest(panel.querySelector("#jf-company"));
    // Location suggestions: prior saves + common job locations. The <datalist> filters as you type.
    const SEED_LOCATIONS = [
      "Remote", "Remote, India", "Remote, US", "Remote, EU", "Hybrid",
      "Bengaluru, IN", "Bangalore, IN", "Hyderabad, IN", "Chennai, IN",
      "Mumbai, IN", "Pune, IN", "Delhi, IN", "Gurgaon, IN", "Noida, IN",
      "Kolkata, IN", "Ahmedabad, IN", "Kochi, IN",
      "Singapore", "Kuala Lumpur, MY", "Penang, MY", "Johor Bahru, MY",
      "Jakarta, ID", "Manila, PH", "Bangkok, TH", "Ho Chi Minh City, VN",
      "Hong Kong", "Tokyo, JP", "Seoul, KR", "Shanghai, CN", "Beijing, CN",
      "Sydney, AU", "Melbourne, AU",
      "London, UK", "Manchester, UK", "Dublin, IE",
      "Berlin, DE", "Munich, DE", "Amsterdam, NL", "Paris, FR",
      "Zurich, CH", "Stockholm, SE", "Madrid, ES", "Barcelona, ES",
      "New York, NY", "San Francisco, CA", "Seattle, WA", "Austin, TX",
      "Boston, MA", "Chicago, IL", "Los Angeles, CA", "Denver, CO",
      "Toronto, CA", "Vancouver, CA",
      "Dubai, AE", "Abu Dhabi, AE", "Riyadh, SA", "Tel Aviv, IL",
    ];
    const renderLocationOptions = (values) => {
      const dl = panel && panel.querySelector("#jf-location-list");
      if (!dl) return;
      const seen = new Set();
      const merged = [];
      for (const v of values) {
        const s = String(v || "").trim();
        const k = s.toLowerCase();
        if (s && !seen.has(k)) { seen.add(k); merged.push(s); }
      }
      dl.innerHTML = merged
        .map((v) => `<option value="${v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"></option>`)
        .join("");
    };
    try {
      chrome.storage.local.get(["jf_recent_locations"], (r) => {
        const list = Array.isArray(r.jf_recent_locations) ? r.jf_recent_locations : [];
        renderLocationOptions([...list, ...SEED_LOCATIONS]);
      });
    } catch (_) {
      renderLocationOptions(SEED_LOCATIONS);
    }
    panel.querySelector(".close").addEventListener("click", closePanel);
    panel.querySelector("#jf-save").addEventListener("click", saveJob);
    panel.querySelector("#jf-autofill").addEventListener("click", tryAutofill);
    document.addEventListener("mouseup", onPageSelection, true);
    document.addEventListener("keyup", onPageSelection, true);
    if (initialSelection) {
      lastSelectionText = initialSelection;
      applySelection(initialSelection);
    }
    positionPanel();
  }

  function status(text, cls) {
    const el = panel && panel.querySelector("#jf-status");
    if (el) { el.textContent = text; el.className = "status " + (cls || ""); }
  }

  async function saveJob() {
    const payload = {
      company: panel.querySelector("#jf-company").value.trim(),
      title: panel.querySelector("#jf-title").value.trim(),
      location: panel.querySelector("#jf-location").value.trim(),
      url: panel.querySelector("#jf-url").value.trim(),
      description: panel.querySelector("#jf-desc").value.trim() || scrape().description,
    };
    if (!payload.company || !payload.title) { status("Company and title required.", "err"); return; }
    status("Saving…");
    chrome.storage.local.get(["host", "token"], async (cfg) => {
      const host = (cfg.host || HOST_FALLBACK).replace(/\/$/, "");
      const token = cfg.token;
      if (!token) { status("Open the extension popup and paste your token.", "err"); return; }
      try {
        const res = await fetch(`${host}/api/v1/extension/jobs`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          showSavedScreen(host, "Wishlist");
          // Remember this location for future suggestions.
          if (payload.location) {
            try {
              chrome.storage.local.get(["jf_recent_locations"], (r) => {
                const prev = Array.isArray(r.jf_recent_locations) ? r.jf_recent_locations : [];
                const next = [payload.location, ...prev.filter((v) => v !== payload.location)].slice(0, 25);
                chrome.storage.local.set({ jf_recent_locations: next });
              });
            } catch (_) {}
          }
        }
        else if (res.status === 401) status("Token rejected — reconnect.", "err");
        else {
          let detail = "";
          try {
            const j = await res.json();
            detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
          } catch (_) {}
          status(`Save failed (${res.status})${detail ? ": " + detail.slice(0, 200) : ""}`, "err");
        }
      } catch (e) { status(e.message, "err"); }
    });
  }

  function showSavedScreen(host, listName) {
    if (!panel) return;
    const webHost = host.includes("jobforgeapi") ? host.replace("jobforgeapi.", "jobforge.") : host;
    panel.innerHTML = `
      <button class="close" title="Close">×</button>
      <div style="text-align:center; padding: 18px 8px 8px;">
        <div style="font-size:12px; color:#64748b; margin-bottom:6px;">Your job was saved to</div>
        <div style="font-size:26px; font-weight:800; color:#0f172a; margin-bottom:14px;">${listName}</div>
        <a id="jf-open" href="${webHost}/jobs" target="_blank"
           style="display:inline-block; background:#0f172a; color:white; text-decoration:none;
                  padding:9px 18px; border-radius:999px; font-weight:600; font-size:12px;">
          Open in JobForge
        </a>
      </div>
    `;
    panel.querySelector(".close").addEventListener("click", closePanel);
  }

  // ---------- Autofill ---------------------------------------------------
  // Best-effort: matches visible text/email/tel/url/textarea fields against a
  // keyword table built from each field's id/name/label/aria-label/placeholder,
  // and fills whatever it recognizes from the user's JobForge profile. This is
  // a heuristic pass across many unrelated ATS sites, not a guaranteed 100% match.

  const AUTOFILL_FIELD_MATCHERS = [
    { key: "linkedin_url", test: /linkedin/i },
    { key: "portfolio_url", test: /portfolio|personal\s*website|website\s*url|\bgithub\b/i },
    { key: "email", test: /e[-\s]?mail/i },
    { key: "phone", test: /phone|mobile|contact\s*number|telephone/i },
    { key: "current_title", test: /current\s*(job\s*)?title|job\s*title|current\s*position|current\s*role/i },
    { key: "current_company", test: /current\s*employer|current\s*company|employer\s*name|company\s*name/i },
    { key: "full_name", test: /\b(full\s*name|your\s*name|applicant\s*name|candidate\s*name|legal\s*name)\b|^name$/i },
    { key: "location", test: /\b(location|city|current\s*address|based\s*in)\b/i },
  ];

  function fieldSignature(el) {
    const parts = [];
    if (el.id) {
      parts.push(el.id);
      try {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl) parts.push(text(lbl));
      } catch (_) {}
    }
    if (el.name) parts.push(el.name);
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel) parts.push(ariaLabel);
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const n = document.getElementById(id);
        if (n) parts.push(text(n));
      }
    }
    if (el.placeholder) parts.push(el.placeholder);
    const wrapLabel = el.closest("label");
    if (wrapLabel) parts.push(text(wrapLabel));
    return parts.join(" ").trim();
  }

  function matchAutofillKey(el) {
    const sig = fieldSignature(el);
    if (!sig) return null;
    for (const { key, test } of AUTOFILL_FIELD_MATCHERS) {
      if (test.test(sig)) return key;
    }
    return null;
  }

  function setNativeValue(el, value) {
    // React (and most modern ATS forms) track input via the native setter, not
    // the DOM attribute — assigning el.value directly leaves their state stale.
    const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value") && Object.getOwnPropertyDescriptor(proto, "value").set;
    if (setter) setter.call(el, value); else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function tryAutofill() {
    status("Loading your profile…");
    chrome.storage.local.get(["host", "token"], async (cfg) => {
      const host = (cfg.host || HOST_FALLBACK).replace(/\/$/, "");
      const token = cfg.token;
      if (!token) { status("Open the extension popup and paste your token.", "err"); return; }

      let profile;
      try {
        const res = await fetch(`${host}/api/v1/extension/profile`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) { status("Token rejected — reconnect.", "err"); return; }
        if (!res.ok) { status(`Couldn't load profile (${res.status}).`, "err"); return; }
        profile = await res.json();
      } catch (e) { status(e.message, "err"); return; }

      const candidates = Array.from(
        document.querySelectorAll(
          'input[type="text"], input[type="email"], input[type="tel"], input[type="url"], input:not([type]), textarea'
        )
      ).filter((el) => el.offsetParent !== null && !el.disabled && !el.readOnly && !el.closest("#jobforge-panel"));

      let filled = 0;
      let matched = 0;
      for (const el of candidates) {
        const key = matchAutofillKey(el);
        if (!key) continue;
        const value = profile[key];
        if (!value) continue;
        matched++;
        if (el.value && el.value.trim()) continue; // don't clobber what the user already typed
        setNativeValue(el, value);
        filled++;
      }

      if (filled === 0) {
        status(matched > 0 ? "Matching fields already had values." : "No matching fields detected on this page.", "err");
      } else {
        status(`Filled ${filled} field${filled === 1 ? "" : "s"} — please double-check before submitting.`, "ok");
      }
    });
  }

  // ---------- Version check --------------------------------------------
  // Once per 6 hours, hit /extension-version.json. If newer, show a
  // top-right toast with a one-click "Download update" link.
  async function checkForUpdate() {
    try {
      const LAST = "jobforge_version_check_v1";
      const now = Date.now();
      const last = Number(localStorage.getItem(LAST) || 0);
      if (now - last < 6 * 60 * 60 * 1000) return;
      localStorage.setItem(LAST, String(now));
      const cfg = await new Promise((r) => chrome.storage.local.get(["host"], r));
      const host = (cfg.host || HOST_FALLBACK).replace(/\/$/, "");
      const res = await fetch(`${host}/extension-version.json`, { cache: "no-store" });
      if (!res.ok) return;
      const info = await res.json();
      const current = chrome.runtime.getManifest().version;
      if (!info.version || info.version === current) return;
      if (cmpVersion(info.version, current) <= 0) return;
      showUpdateToast(info.version, info.download || `${host}/jobforge-extension.zip`);
    } catch (_) {}
  }
  function cmpVersion(a, b) {
    const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) > (pb[i] || 0)) return 1;
      if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    }
    return 0;
  }
  function showUpdateToast(version, downloadUrl) {
    const t = document.createElement("div");
    t.id = "jobforge-update-toast";
    Object.assign(t.style, {
      position: "fixed", top: "16px", right: "16px", zIndex: "2147483647",
      background: "#0f172a", color: "white", padding: "12px 14px", borderRadius: "10px",
      boxShadow: "0 10px 30px rgba(15,23,42,.35)", font: "13px system-ui, -apple-system, sans-serif",
      maxWidth: "300px", display: "flex", flexDirection: "column", gap: "8px",
    });
    t.innerHTML = `
      <div style="font-weight:600;">JobForge update available</div>
      <div style="font-size:12px; opacity:.85;">Version ${version} is ready. Download and drag the new folder onto chrome://extensions.</div>
      <div style="display:flex; gap:6px;">
        <a href="${downloadUrl}" target="_blank" style="flex:1; text-align:center; background:white; color:#0f172a; text-decoration:none; padding:6px 10px; border-radius:6px; font-weight:600; font-size:12px;">Download</a>
        <button id="jf-upd-dismiss" style="background:transparent; color:white; border:1px solid rgba(255,255,255,.3); padding:6px 10px; border-radius:6px; cursor:pointer; font-size:12px;">Later</button>
      </div>
    `;
    document.documentElement.appendChild(t);
    t.querySelector("#jf-upd-dismiss").addEventListener("click", () => t.remove());
    setTimeout(() => t.remove(), 20000);
  }
  checkForUpdate();

  // ---------- What's new (once per extension version) --------------------
  // Shown on the first page the extension runs on after an install or update. Edit the list
  // when bumping the version in manifest.json.
  const WHATS_NEW = [
    "Works in Gmail and Google Drive: open a job email and press the JobForge button.",
    "Select text on the page to fill a field (title, company, location or description).",
    "Company search with logos, like on your board. Pasting a company's website works too.",
    "A smaller button: drag it anywhere, or hover and press × to hide it until you refresh.",
    "Fixed: the button's icon now shows, and job emails give cleaner titles and companies.",
  ];
  function showWhatsNew() {
    try {
      const current = chrome.runtime.getManifest().version;
      chrome.storage.local.get(["jf_seen_version"], (r) => {
        if (r.jf_seen_version === current) return;
        chrome.storage.local.set({ jf_seen_version: current });
        if (!document.getElementById("jobforge-fab-wrap")) return;
        const t = document.createElement("div");
        t.id = "jobforge-whatsnew";
        Object.assign(t.style, {
          position: "fixed", top: "16px", right: "16px", zIndex: "2147483647",
          background: "#0f172a", color: "white", padding: "12px 14px", borderRadius: "10px",
          boxShadow: "0 10px 30px rgba(15,23,42,.35)", font: "13px system-ui, -apple-system, sans-serif",
          maxWidth: "320px", display: "flex", flexDirection: "column", gap: "8px",
        });
        const title = document.createElement("div");
        title.style.fontWeight = "600";
        title.textContent = `What's new in JobForge ${current}`;
        const list = document.createElement("ul");
        Object.assign(list.style, { margin: "0", paddingLeft: "18px", fontSize: "12px", opacity: ".9", display: "flex", flexDirection: "column", gap: "4px" });
        for (const item of WHATS_NEW) {
          const li = document.createElement("li");
          li.textContent = item;
          list.appendChild(li);
        }
        const ok = document.createElement("button");
        ok.type = "button";
        ok.textContent = "Got it";
        Object.assign(ok.style, { alignSelf: "flex-end", background: "white", color: "#0f172a", border: "none", padding: "6px 12px", borderRadius: "6px", fontWeight: "600", fontSize: "12px", cursor: "pointer" });
        ok.addEventListener("click", () => t.remove());
        t.append(title, list, ok);
        document.documentElement.appendChild(t);
      });
    } catch (_) {}
  }
  showWhatsNew();
})();