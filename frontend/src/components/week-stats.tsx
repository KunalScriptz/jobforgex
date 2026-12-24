import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Bookmark, Briefcase, FileText, MessageSquareReply, ThumbsDown, Trophy } from "lucide-react";

import { jobsApi, type PeriodStats, type StatsPeriod, type WeekCounts } from "@/api/jobs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const PERIODS: { value: StatsPeriod; label: string }[] = [
  { value: "this_week", label: "This week" },
  { value: "last_week", label: "Last week" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "last_30_days", label: "Last 30 days" },
  { value: "last_90_days", label: "Last 90 days" },
  { value: "this_year", label: "This year" },
  { value: "all_time", label: "All time" },
];

const TILES: { key: keyof WeekCounts; label: string; icon: any; accent: string }[] = [
  { key: "saved", label: "Saved", icon: Bookmark, accent: "text-sky-500" },
  { key: "applied", label: "Applied", icon: FileText, accent: "text-violet-500" },
  { key: "replied", label: "Replies", icon: MessageSquareReply, accent: "text-teal-500" },
  { key: "interviews", label: "Interviews", icon: Briefcase, accent: "text-amber-500" },
  { key: "offers", label: "Offers", icon: Trophy, accent: "text-emerald-500" },
  { key: "rejected", label: "Rejections", icon: ThumbsDown, accent: "text-rose-500" },
];

const STORAGE_KEY = "jobforge_stats_period";

export function initialStatsPeriod(): StatsPeriod {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v && PERIODS.some((p) => p.value === v)) return v as StatsPeriod;
  } catch { /* ignore */ }
  return "this_week";
}

export function rememberStatsPeriod(p: StatsPeriod) {
  try { localStorage.setItem(STORAGE_KEY, p); } catch { /* ignore */ }
}

export function metricLabel(metric: keyof WeekCounts): string {
  return TILES.find((t) => t.key === metric)?.label ?? metric;
}

/** Stats strip on the dashboard for a chosen period (workspace timezone), next to the previous
 *  period of the same kind. Each tile is a toggle that filters the board to the jobs it counted.
 *  Lives under the ["jobs"] query key so any job change refreshes it. */
export function WeekStats({
  period,
  onPeriodChange,
  activeMetric,
  onMetricClick,
  extra,
}: {
  period: StatsPeriod;
  onPeriodChange: (p: StatsPeriod) => void;
  activeMetric: keyof WeekCounts | null;
  onMetricClick: (m: keyof WeekCounts) => void;
  /** Rendered at the end of the header row (e.g. the follow-ups chip). */
  extra?: React.ReactNode;
}) {
  const { data } = useQuery<PeriodStats>({
    queryKey: ["jobs", "stats", "period", period],
    queryFn: () => jobsApi.getPeriodStats(period),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  return (
    <section aria-label="Job search stats" className="mb-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Select value={period} onValueChange={(v) => { onPeriodChange(v as StatsPeriod); rememberStatsPeriod(v as StatsPeriod); }}>
          <SelectTrigger className="h-8 w-40 text-sm font-semibold" aria-label="Stats period">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {data?.previous_label && <span className="text-xs text-muted-foreground">compared with {data.previous_label}</span>}
        <span className="hidden text-xs text-muted-foreground md:inline">· click a number to see those jobs</span>
        <div className="ml-auto flex items-center gap-3">
          {extra}
          {data && data.reply_rate !== null && (
            <span className="text-xs text-muted-foreground">
              Reply rate: <span className="font-medium text-foreground">{Math.round(data.reply_rate * 100)}%</span>
            </span>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {TILES.map(({ key, label, icon: Icon, accent }) => {
          const now = data?.current[key];
          const before = data?.previous?.[key];
          const d = now !== undefined && before !== undefined ? now - before : null;
          const active = activeMetric === key;
          return (
            <button
              type="button"
              key={key}
              onClick={() => onMetricClick(key)}
              aria-pressed={active}
              title={active ? "Show all jobs" : `Show the ${label.toLowerCase()} on the board`}
              className={`rounded-lg border bg-card px-3 py-2 text-left transition hover:border-primary/50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                active ? "border-primary ring-2 ring-primary/30" : ""
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Icon className={`h-3.5 w-3.5 ${accent}`} />
                {label}
              </div>
              <div className="text-2xl font-semibold tabular-nums">{now ?? "–"}</div>
              <div className="text-[11px] text-muted-foreground">
                {d === null ? "\u00a0" : d === 0 ? "no change" : `${d > 0 ? "+" : ""}${d}`}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
