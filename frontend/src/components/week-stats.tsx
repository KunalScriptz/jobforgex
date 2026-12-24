import { useQuery } from "@tanstack/react-query";
import { Bookmark, Briefcase, FileText, ThumbsDown, Trophy } from "lucide-react";

import { jobsApi, type JobStats, type WeekCounts } from "@/api/jobs";

const TILES: { key: keyof WeekCounts; label: string; icon: any; accent: string }[] = [
  { key: "saved", label: "Saved", icon: Bookmark, accent: "text-sky-500" },
  { key: "applied", label: "Applied", icon: FileText, accent: "text-violet-500" },
  { key: "interviews", label: "Interviews", icon: Briefcase, accent: "text-amber-500" },
  { key: "offers", label: "Offers", icon: Trophy, accent: "text-emerald-500" },
  { key: "rejected", label: "Rejections", icon: ThumbsDown, accent: "text-rose-500" },
];

function delta(now: number, before: number) {
  const d = now - before;
  if (d === 0) return { text: "same as last week", cls: "text-muted-foreground" };
  return { text: `${d > 0 ? "+" : ""}${d} vs last week`, cls: "text-muted-foreground" };
}

/** "This week" strip on the dashboard: Monday to now in the workspace timezone, next to last week.
 *  Lives under the ["jobs"] query key so any job change refreshes it. */
export function WeekStats() {
  const { data } = useQuery<JobStats>({
    queryKey: ["jobs", "stats"],
    queryFn: jobsApi.getStats,
    staleTime: 30_000,
  });
  if (!data?.week) return null;
  const { this_week, last_week } = data.week;

  return (
    <section aria-label="This week" className="mb-4">
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="text-sm font-semibold">This week</h2>
        <span className="text-xs text-muted-foreground">since Monday</span>
        {data.reply_rate_30d !== null && (
          <span className="ml-auto text-xs text-muted-foreground">
            Reply rate (30 days): <span className="font-medium text-foreground">{Math.round(data.reply_rate_30d * 100)}%</span>
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {TILES.map(({ key, label, icon: Icon, accent }) => {
          const d = delta(this_week[key], last_week[key]);
          return (
            <div key={key} className="rounded-lg border bg-card px-3 py-2">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Icon className={`h-3.5 w-3.5 ${accent}`} />
                {label}
              </div>
              <div className="text-2xl font-semibold tabular-nums">{this_week[key]}</div>
              <div className={`text-[11px] ${d.cls}`}>{d.text}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
