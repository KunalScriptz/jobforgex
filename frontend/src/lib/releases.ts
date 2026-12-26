/** Releases, newest first. The newest is shown once as a "What's new" popup (per browser, keyed by
 *  its `id`); all of them are listed on the What's New page. To announce an update, add a release at
 *  the top with a new `id`. */

export type ReleaseItemType = "feature" | "improvement" | "fix";

export interface ReleaseItem {
  type: ReleaseItemType;
  title: string;
  description: string;
}

export interface Release {
  id: string;
  date: string;
  month: string;
  items: ReleaseItem[];
}

const DEC_24: Release = {
  id: "2026-12-24",
  date: "Dec 24",
  month: "December 2026",
  items: [
    {
      type: "feature",
      title: "This week at a glance",
      description:
        "The Job Board now opens with this week's numbers: jobs saved, applied, interviews, offers and rejections since Monday, each compared with last week, plus your 30-day reply rate.",
    },
    {
      type: "feature",
      title: "Save jobs from Gmail and Google Drive",
      description:
        "Chrome extension 1.5 works in Gmail and Google Drive. Open a job email and it picks up the role, company, location and the apply link from the message.",
    },
    {
      type: "feature",
      title: "Select text to fill a field",
      description:
        "With the extension panel open, select text on any page: a role name fills Title, a place fills Location, a company fills Company, and a whole posting fills Description. Picked the wrong field? Move it with one click.",
    },
    {
      type: "improvement",
      title: "Smaller extension button",
      description:
        "The floating JobForge button is now a small round icon. Drag it anywhere, or hover and press × to hide it until you refresh the page.",
    },
    {
      type: "improvement",
      title: "Find any company, with the right logo",
      description:
        "Company search looks in a second directory, and you can paste a company's website or careers link (e.g. solumn.ai) to add a company no directory knows. Unknown logos now show the company's initials instead of a gray globe.",
    },
    {
      type: "improvement",
      title: "Faster, more dependable AI",
      description:
        "AI features now run on a faster model with an automatic backup: if one AI provider is busy or down, tailoring, scoring and job insights switch to the other instead of failing. Scores and insights also come back in a fixed structure, so they no longer fail on a badly formatted answer.",
    },
    {
      type: "fix",
      title: "Correct location on LinkedIn",
      description:
        "Jobs saved from LinkedIn search results no longer get a wrong location like \"Home, new feed updates\".",
    },
    {
      type: "fix",
      title: "More reliable saving from the extension",
      description:
        "Very long titles, locations or links are trimmed instead of failing the save, saving works even if you deleted all your boards, and when a save does fail the extension tells you why.",
    },
  ],
};

const DEC_24_2: Release = {
  id: "2026-12-24.2",
  date: "Dec 24",
  month: "December 2026",
  items: [
    {
      type: "feature",
      title: "Stats for any period",
      description:
        "Pick the period for the Job Board stats: this or last week, this or last month, the last 30 or 90 days, this year or all time. Each number is compared with the period before, and a new Replies tile shows how many applications heard back.",
    },
    {
      type: "improvement",
      title: "Documents live with each job",
      description:
        "The separate Generate page is gone: open any job and use its Documents tab to generate a tailored resume or cover letter, with the same template choice.",
    },
    {
      type: "fix",
      title: "Jobs in the right column",
      description:
        "Jobs marked Acknowledged or Screening (for example by Gmail sync) now sit under Applied, and Negotiating under Offer, with a small label, instead of showing up in Wishlist.",
    },
    {
      type: "fix",
      title: "Chrome extension 1.5.1",
      description:
        "The floating button's icon now shows instead of a broken image, and job emails in Gmail give cleaner titles and companies, e.g. \"From Wipro - Next Step on your Python Agentic AI application\" now fills Wipro and Python Agentic AI.",
    },
  ],
};

const DEC_24_3: Release = {
  id: "2026-12-24.3",
  date: "Dec 24",
  month: "December 2026",
  items: [
    {
      type: "feature",
      title: "Click a number to see those jobs",
      description:
        "Every stats tile on the Job Board is now a filter: click Rejections, Applied or any other number to show exactly the jobs it counted for the chosen period. Click it again, or Show all jobs, to go back.",
    },
    {
      type: "feature",
      title: "Follow-up reminders on your cards",
      description:
        "Applications that are due for a check-in get an amber Follow up badge, and the board shows how many are due. From the badge you can draft a follow-up email with AI, snooze the reminder for 3 days or a week, or mark it done.",
    },
  ],
};

const DEC_24_4: Release = {
  id: "2026-12-24.4",
  date: "Dec 24",
  month: "December 2026",
  items: [
    {
      type: "improvement",
      title: "Company search in the Chrome extension",
      description:
        "The extension's Company field now suggests companies with their logos, the same way Add job does on your board. Pasting a company's website (like solumn.ai) fills its name.",
    },
    {
      type: "improvement",
      title: "Simpler stats",
      description:
        "Each stat tile now shows just one number for the period you pick. The Replies tile and the comparison with the previous period are gone.",
    },
    {
      type: "fix",
      title: "Chrome extension 1.5.1 loads again",
      description:
        "Loading 1.5.1 failed with \"Invalid value for 'web_accessible_resources[0]'\". Download the extension again from Settings and it loads.",
    },
  ],
};

const DEC_24_5: Release = {
  id: "2026-12-24.5",
  date: "Dec 24",
  month: "December 2026",
  items: [
    {
      type: "feature",
      title: "Connect Gmail: your board updates itself",
      description:
        "Open the new Gmail page and connect your inbox (read-only). JobForge reads your job emails from the last 30 days and then every 15 minutes: rejections, next steps, interview invites and offers move the right card on their own, with an Undo button. Emails it isn't sure about wait under Needs review, and recruiters writing about jobs that aren't on your board become one-click suggestions (Add to Saved or Add as Applied).",
    },
    {
      type: "feature",
      title: "Emails on every job",
      description:
        "Each job now has an Emails tab: who wrote, what it said in one line, what changed on the card, and a link to open the email in Gmail. The daily digest also counts cards updated from Gmail and what's waiting for review.",
    },
    {
      type: "improvement",
      title: "Let it snow",
      description:
        "Happy holidays from JobForge. Snow falls until January 6; turn it off with \"Stop the snow\" in the sidebar.",
    },
  ],
};

const DEC_26: Release = {
  id: "2026-12-26",
  date: "Dec 26",
  month: "December 2026",
  items: [
    {
      type: "feature",
      title: "Christmas music and settling snow",
      description:
        "Christmas music, with a switch in the sidebar. The snow now piles up along the bottom of the page: move your mouse through it to melt it.",
    },
    {
      type: "improvement",
      title: "Choose which Gmail to connect",
      description:
        "Connecting Gmail now always asks which Google account to watch, so it can be a different one from your JobForge login.",
    },
    {
      type: "fix",
      title: "Resumes no longer fail on special characters",
      description:
        "Invisible spaces, special hyphens and similar characters in a generated resume or cover letter no longer stop the PDF from being created.",
    },
  ],
};

const DEC_26_2: Release = {
  id: "2026-12-26.2",
  date: "Dec 26",
  month: "December 2026",
  items: [
    {
      type: "feature",
      title: "A Christmas job board",
      description:
        "Every job card wears a Santa hat, and Christmas music plays while you work, until January 2. Prefer quiet? Click Stop the music in the sidebar and it stays off.",
    },
    {
      type: "improvement",
      title: "Smoother drag and drop",
      description:
        "Moving cards between columns is much faster on big boards. A card dropped on a column's empty space now lands at the top, where you can see it.",
    },
    {
      type: "fix",
      title: "Resumes repair themselves",
      description:
        "If a generated resume or cover letter has a LaTeX mistake, such as an unescaped % or $, JobForge now fixes it when creating the PDF. Click Compile PDF on any that failed before.",
    },
  ],
};

export const RELEASES: Release[] = [DEC_26_2, DEC_26, DEC_24_5, DEC_24_4, DEC_24_3, DEC_24_2, DEC_24];
export const LATEST_RELEASE = RELEASES[0];
