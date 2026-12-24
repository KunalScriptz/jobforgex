/** The latest release, shown once as a "What's new" popup and listed first on the What's New page.
 *  To announce the next update: change `id` (any new string) and `items`, and add the old items to
 *  the What's New page's month list if they should stay there. */

export type ReleaseItemType = "feature" | "improvement" | "fix";

export interface ReleaseItem {
  type: ReleaseItemType;
  title: string;
  description: string;
}

export const LATEST_RELEASE: { id: string; date: string; month: string; items: ReleaseItem[] } = {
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
