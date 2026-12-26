import { useQueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { createContext, memo, useCallback, useContext, useEffect, useRef, useState, useMemo } from "react";
import { toast } from "sonner";
import {
  DndContext,
  DragEndEvent,
  DragOverlay,
  DragStartEvent,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, useSortable, arrayMove, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Briefcase, FileText, Trophy, ThumbsDown, Sparkles, Trash2, CheckSquare, X, Plus, Pencil, Download, BellRing, Mail, AlarmClock, Check } from "lucide-react";

import { jobsApi } from "@/api/jobs";
import { useJobs } from "@/hooks/use-jobs";
import { useBoards } from "@/hooks/use-workspace";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CompanyAutocomplete } from "@/components/company-autocomplete";
import { JobDetailDialog } from "@/components/job-detail-dialog";
import { CompanyLogo } from "@/components/company-logo";
import { SantaHat } from "@/components/santa-hat";
import { companyFromUrl, hostnameFromUrl } from "@/lib/company";
import { formatDate } from "@/lib/format";
import { PageTitle } from "@/components/page-title";
import { OnboardingGuide } from "@/components/onboarding-guide";
import { ProfileNudge } from "@/components/profile-nudge";
import { WeekStats, initialStatsPeriod, metricLabel } from "@/components/week-stats";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { daysFromToday, followUpLabel, followUpState, isFollowUpDue } from "@/lib/follow-up";
import type { StatsPeriod, WeekCounts } from "@/api/jobs";

type Status = "wishlist" | "applied" | "interview" | "offer" | "rejected";

const COLUMNS: { id: Status; label: string; icon: any; accent: string }[] = [
  { id: "wishlist",  label: "Wishlist",  icon: Sparkles,   accent: "text-sky-500" },
  { id: "applied",   label: "Applied",   icon: FileText,   accent: "text-violet-500" },
  { id: "interview", label: "Interview", icon: Briefcase,  accent: "text-amber-500" },
  { id: "offer",     label: "Offer",     icon: Trophy,     accent: "text-emerald-500" },
  { id: "rejected",  label: "Rejected",  icon: ThumbsDown, accent: "text-rose-500" },
];

// The backend tracks finer stages than the board shows (services/job_state.py). Each one lives in the
// column it belongs to, so e.g. a job Gmail marked "screening" sits under Applied, not Wishlist.
const SUB_STAGES: Record<string, { column: Status; label: string }> = {
  acknowledged: { column: "applied", label: "Acknowledged" },
  screening: { column: "applied", label: "Screening" },
  negotiating: { column: "offer", label: "Negotiating" },
};

function columnOf(status: string | undefined): Status {
  if (status && SUB_STAGES[status]) return SUB_STAGES[status].column;
  return COLUMNS.some((c) => c.id === status) ? (status as Status) : "wishlist";
}

type SortMode = "manual" | "newest" | "oldest" | "az" | "za";

type FollowUpAction = "draft" | "snooze3" | "snooze7" | "done";
// Lets every card reach the page's follow-up handler without threading it through Column/SortableCard.
const FollowUpContext = createContext<((job: any, action: FollowUpAction) => void) | null>(null);

export default function JobsPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [board, setBoard] = useState<string>("all");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editJob, setEditJob] = useState<any | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState<Status | "">("");
  const [exporting, setExporting] = useState(false);
  // Board filters from the stats strip: one tile (jobs it counted in the period) or follow-ups due.
  const [statsPeriod, setStatsPeriod] = useState<StatsPeriod>(initialStatsPeriod);
  const [statMetric, setStatMetric] = useState<keyof WeekCounts | null>(null);
  const [followUpsOnly, setFollowUpsOnly] = useState(false);
  const [openTool, setOpenTool] = useState<string | null>(null);
  const { data: statIds } = useQuery({
    queryKey: ["jobs", "stats", "ids", statsPeriod, statMetric],
    queryFn: () => jobsApi.getPeriodJobIds(statsPeriod, statMetric!),
    enabled: !!statMetric,
    staleTime: 30_000,
  });
  const statIdSet = useMemo(() => (statIds ? new Set(statIds) : null), [statIds]);

  const followUp = useMutation({
    mutationFn: ({ id, date }: { id: string; date: string | null }) => jobsApi.setFollowUp(id, date),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["jobs"] });
      toast.success(v.date ? `Reminder moved to ${formatDate(v.date)}` : "Follow-up done: reminder cleared");
    },
    onError: (e: any) => toast.error(String(e?.message ?? e).slice(0, 200)),
  });
  // Handlers passed to the board are stable (useCallback) so memoised columns and cards skip re-rendering.
  const setFollowUp = followUp.mutate;
  const onFollowUpAction = useCallback((job: any, action: FollowUpAction) => {
    if (action === "draft") {
      setOpenTool(job.status === "interview" ? "follow_up_interview" : "follow_up_app");
      setOpenId(job.id);
    } else if (action === "snooze3") setFollowUp({ id: job.id, date: daysFromToday(3) });
    else if (action === "snooze7") setFollowUp({ id: job.id, date: daysFromToday(7) });
    else setFollowUp({ id: job.id, date: null });
  }, [setFollowUp]);

  async function handleExport() {
    setExporting(true);
    try {
      const blob = await jobsApi.exportJobs();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `jobforge_jobs_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success("Exported jobs to Excel");
    } catch (e: any) {
      toast.error(String(e?.message ?? e).slice(0, 200));
    } finally {
      setExporting(false);
    }
  }

  // Per-column sort mode (persisted). "manual" keeps drag order; others override.
  const SORT_KEY = "jobforgex:columnSort:v1";
  const [sortMap, setSortMap] = useState<Record<Status, SortMode>>(() => {
    const def: Record<Status, SortMode> = { wishlist: "manual", applied: "manual", interview: "manual", offer: "manual", rejected: "manual" };
    if (typeof window === "undefined") return def;
    try { return { ...def, ...(JSON.parse(localStorage.getItem(SORT_KEY) || "") || {}) }; } catch { return def; }
  });
  const setColumnSort = useCallback((status: Status, mode: SortMode) => {
    setSortMap((prev) => {
      const next = { ...prev, [status]: mode };
      try { localStorage.setItem(SORT_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  // Per-column order override, persisted per workspace/browser.
  const ORDER_KEY = "jobforgex:columnOrder:v1";
  const [orderMap, setOrderMap] = useState<Record<Status, string[]>>(() => {
    if (typeof window === "undefined") return { wishlist: [], applied: [], interview: [], offer: [], rejected: [] };
    try {
      return JSON.parse(localStorage.getItem(ORDER_KEY) || "") || { wishlist: [], applied: [], interview: [], offer: [], rejected: [] };
    } catch {
      return { wishlist: [], applied: [], interview: [], offer: [], rejected: [] };
    }
  });
  function persistOrder(next: Record<Status, string[]>) {
    setOrderMap(next);
    try { localStorage.setItem(ORDER_KEY, JSON.stringify(next)); } catch {}
  }

  const { data: boards = [] } = useBoards();
  const { data: allJobs = [] } = useJobs(undefined, activeId !== null);

  const filtered = useMemo(() => {
    return allJobs.filter((j: any) => {
      if (board !== "all" && j.board_id !== board) return false;
      if (statMetric && statIdSet && !statIdSet.has(j.id)) return false;
      if (followUpsOnly && !isFollowUpDue(j)) return false;
      if (search) {
        const s = search.toLowerCase();
        if (!(j.company + j.title + (j.description ?? "") + (j.notes ?? "") + (j.location ?? "")).toLowerCase().includes(s)) return false;
      }
      return true;
    });
  }, [allJobs, board, search, statMetric, statIdSet, followUpsOnly]);
  const followUpsDue = useMemo(
    () => allJobs.filter((j: any) => (board === "all" || j.board_id === board) && isFollowUpDue(j)).length,
    [allJobs, board],
  );

  const byStatus = useMemo(() => {
    const m: Record<Status, any[]> = { wishlist: [], applied: [], interview: [], offer: [], rejected: [] };
    for (const j of filtered) m[columnOf(j.status)].push(j);
    // Apply saved order per column: known ids first (in saved order), then new ids by created_at.
    (Object.keys(m) as Status[]).forEach((s) => {
      const mode = sortMap[s] ?? "manual";
      if (mode !== "manual") {
        const arr = [...m[s]];
        const t = (j: any) => new Date(j.created_at ?? j.updated_at ?? 0).getTime();
        if (mode === "newest") arr.sort((a, b) => t(b) - t(a));
        else if (mode === "oldest") arr.sort((a, b) => t(a) - t(b));
        else if (mode === "az") arr.sort((a, b) => String(a.company ?? "").localeCompare(String(b.company ?? "")));
        else if (mode === "za") arr.sort((a, b) => String(b.company ?? "").localeCompare(String(a.company ?? "")));
        m[s] = arr;
        return;
      }
      const saved = orderMap[s] ?? [];
      const byId = new Map(m[s].map((j) => [j.id, j]));
      const ordered: any[] = [];
      for (const id of saved) if (byId.has(id)) { ordered.push(byId.get(id)); byId.delete(id); }
      for (const j of m[s]) if (byId.has(j.id)) ordered.push(j);
      m[s] = ordered;
    });
    return m;
  }, [filtered, orderMap, sortMap]);

  const move = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: Status }) =>
      jobsApi.bulkUpdateStatus([id], status),
    onMutate: async ({ id, status }) => {
      await qc.cancelQueries({ queryKey: ["jobs", undefined] });
      const prev = qc.getQueryData<any[]>(["jobs", undefined]);
      qc.setQueryData<any[]>(["jobs", undefined], (old = []) =>
        old.map((j) => (j.id === id ? { ...j, status } : j)),
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["jobs", undefined], ctx.prev);
      toast.error("Failed to move card");
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
    // The card has already moved on screen, so don't download every job again: the regular poll picks
    // up the dates the server stamped.
    onSuccess: (_r, { id }) => {
      qc.invalidateQueries({ queryKey: ["jobs", "stats"] });
      qc.invalidateQueries({ queryKey: ["jobs", id] });
    },
  });

  const bulkMove = useMutation({
    mutationFn: async ({ ids, status }: { ids: string[]; status: Status }) =>
      jobsApi.bulkUpdateStatus(ids, status),
    onSuccess: (_r, v) => {
      toast.success(`Moved ${v.ids.length} ${v.ids.length === 1 ? "job" : "jobs"} to ${v.status}`);
      setSelected(new Set());
      setBulkStatus("");
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
    onError: (e: any) => toast.error(String(e?.message ?? e).slice(0, 200)),
  });

  const bulkDelete = useMutation({
    mutationFn: async (ids: string[]) => jobsApi.bulkDelete(ids),
    onSuccess: (_r, ids) => {
      toast.success(`Deleted ${ids.length} ${ids.length === 1 ? "job" : "jobs"}`);
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
    onError: (e: any) => toast.error(String(e?.message ?? e).slice(0, 200)),
  });

  function selectAllVisible() {
    setSelected(new Set(filtered.map((j: any) => j.id)));
  }
  function selectColumn(status: Status) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const j of byStatus[status]) next.add(j.id);
      return next;
    });
  }

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const deleteJob = useCallback(async (id: string) => {
    await jobsApi.deleteJob(id);
    qc.invalidateQueries({ queryKey: ["jobs"] });
  }, [qc]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const activeJob = activeId ? filtered.find((j: any) => j.id === activeId) : null;

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    const activeIdStr = e.active.id as string;
    const overId = e.over?.id as string | undefined;
    if (!overId) return;
    const activeJob = filtered.find((j: any) => j.id === activeIdStr);
    if (!activeJob) return;

    // Dropped directly on a column droppable → move to the top of that column, where it stays in view.
    const columnIds = COLUMNS.map((c) => c.id) as string[];
    if (columnIds.includes(overId)) {
      const targetStatus = overId as Status;
      const next = { ...orderMap };
      // Remove from any column it was in.
      (Object.keys(next) as Status[]).forEach((s) => { next[s] = (next[s] ?? []).filter((x) => x !== activeIdStr); });
      next[targetStatus] = [activeIdStr, ...byStatus[targetStatus].map((j: any) => j.id).filter((x: string) => x !== activeIdStr)];
      persistOrder(next);
      if (columnOf(activeJob.status) !== targetStatus) move.mutate({ id: activeIdStr, status: targetStatus });
      return;
    }

    // Dropped on another card → reorder (same column) or insert (cross column).
    const overJob = filtered.find((j: any) => j.id === overId);
    if (!overJob) return;
    const targetStatus = columnOf(overJob.status);

    const next = { ...orderMap };
    const currentIdsForTarget = byStatus[targetStatus].map((j: any) => j.id);
    // Remove active from every column first.
    (Object.keys(next) as Status[]).forEach((s) => { next[s] = (next[s] ?? []).filter((x) => x !== activeIdStr); });

    if (columnOf(activeJob.status) === targetStatus) {
      const oldIndex = currentIdsForTarget.indexOf(activeIdStr);
      const newIndex = currentIdsForTarget.indexOf(overId);
      next[targetStatus] = arrayMove(currentIdsForTarget, oldIndex, newIndex);
    } else {
      const idsWithoutActive = currentIdsForTarget.filter((x) => x !== activeIdStr);
      const insertAt = idsWithoutActive.indexOf(overId);
      const before = idsWithoutActive.slice(0, insertAt);
      const after = idsWithoutActive.slice(insertAt);
      next[targetStatus] = [...before, activeIdStr, ...after];
      move.mutate({ id: activeIdStr, status: targetStatus });
    }
    persistOrder(next);
  }

  return (
    <div className="flex h-full flex-col p-4">
      <PageTitle title="Dashboard" />
      <ProfileNudge />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="mr-4 text-2xl font-bold">Job Board</h1>
        <Input
          placeholder="Filter..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-xs"
        />
        <Select value={board} onValueChange={setBoard}>
          <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All boards</SelectItem>
            {boards.map((b: any) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          variant={selectMode ? "default" : "outline"}
          onClick={() => { setSelectMode((v) => !v); setSelected(new Set()); }}
          className="ml-auto"
        >
          <CheckSquare className="mr-1.5 h-4 w-4" />
          {selectMode ? "Exit select" : "Select"}
        </Button>
        <Button size="sm" variant="outline" onClick={handleExport} disabled={exporting}>
          <Download className="mr-1.5 h-4 w-4" />
          {exporting ? "Exporting…" : "Export"}
        </Button>
        <AddJobDialog boards={boards} />
        <OnboardingGuide />
        <span className="text-xs text-muted-foreground">
          {selectMode ? "Tap cards to select · bulk-move below" : "Drag cards or use Select to bulk-move"}
        </span>
      </div>

      <WeekStats
        period={statsPeriod}
        onPeriodChange={setStatsPeriod}
        activeMetric={statMetric}
        onMetricClick={(m) => { setStatMetric((cur) => (cur === m ? null : m)); setFollowUpsOnly(false); }}
        extra={(followUpsDue > 0 || followUpsOnly) && (
          <button
            type="button"
            onClick={() => { setFollowUpsOnly((v) => !v); setStatMetric(null); }}
            aria-pressed={followUpsOnly}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
              followUpsOnly
                ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                : "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
            }`}
          >
            <BellRing className="h-3.5 w-3.5" />
            {followUpsDue} follow-up{followUpsDue === 1 ? "" : "s"} due
          </button>
        )}
      />

      {(statMetric || followUpsOnly) && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
          <span>
            Showing <span className="font-semibold">{filtered.length}</span>{" "}
            {followUpsOnly
              ? `job${filtered.length === 1 ? "" : "s"} to follow up on`
              : `${metricLabel(statMetric!).toLowerCase()} · ${statsPeriod.replace(/_/g, " ")}`}
            {statMetric && !statIdSet && " (loading…)"}
          </span>
          <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => { setStatMetric(null); setFollowUpsOnly(false); }}>
            <X className="mr-1 h-3.5 w-3.5" /> Show all jobs
          </Button>
        </div>
      )}

      {selectMode && selected.size > 0 && (
        <div className="mb-3 flex items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm">
          <span className="font-semibold">{selected.size} selected</span>
          <Select value={bulkStatus} onValueChange={(v) => setBulkStatus(v as Status)}>
            <SelectTrigger className="h-8 w-48"><SelectValue placeholder="Move to…" /></SelectTrigger>
            <SelectContent>
              {COLUMNS.map((c) => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            disabled={!bulkStatus || bulkMove.isPending}
            onClick={() => bulkMove.mutate({ ids: Array.from(selected), status: bulkStatus as Status })}
          >Apply</Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={bulkDelete.isPending}
            onClick={() => {
              if (confirm(`Delete ${selected.size} job(s)? This cannot be undone.`)) {
                bulkDelete.mutate(Array.from(selected));
              }
            }}
          >
            <Trash2 className="mr-1 h-3.5 w-3.5" />Delete
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            <X className="mr-1 h-3.5 w-3.5" />Clear
          </Button>
        </div>
      )}
      {selectMode && (
        <div className="mb-3 flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">Quick select:</span>
          <Button size="sm" variant="outline" className="h-7" onClick={selectAllVisible}>
            All visible ({filtered.length})
          </Button>
          {COLUMNS.map((c) => byStatus[c.id].length > 0 && (
            <Button key={c.id} size="sm" variant="outline" className="h-7" onClick={() => selectColumn(c.id)}>
              {c.label} ({byStatus[c.id].length})
            </Button>
          ))}
        </div>
      )}

      <FollowUpContext.Provider value={onFollowUpAction}>
      <DndContext
        sensors={sensors}
        onDragStart={(e: DragStartEvent) => setActiveId(e.active.id as string)}
        onDragCancel={() => setActiveId(null)}
        onDragEnd={onDragEnd}
      >
        <div className="flex flex-1 gap-4 overflow-x-auto pb-4">
          {COLUMNS.map((col) => (
            <Column
              key={col.id}
              col={col}
              jobs={byStatus[col.id]}
              sortMode={sortMap[col.id] ?? "manual"}
              onSortChange={setColumnSort}
              selectMode={selectMode}
              selected={selected}
              onToggleSelect={toggleSelect}
              onOpen={setOpenId}
              onEdit={setEditJob}
              onDelete={deleteJob}
            />
          ))}
        </div>
        <DragOverlay dropAnimation={null}>
          {activeJob ? <JobCard job={activeJob} dragging /> : null}
        </DragOverlay>
      </DndContext>
      </FollowUpContext.Provider>

      <JobDetailDialog
        jobId={openId}
        open={!!openId}
        initialToolId={openTool}
        onOpenChange={(v) => { if (!v) { setOpenId(null); setOpenTool(null); } }}
      />
      <JobFormDialog
        boards={boards}
        mode="edit"
        job={editJob}
        open={!!editJob}
        onOpenChange={(v) => !v && setEditJob(null)}
      />
    </div>
  );
}

// Cards drawn per column at first; more are added as the end of the column scrolls near.
const CARDS_PER_STEP = 40;

const Column = memo(function Column({
  col,
  jobs,
  sortMode,
  onSortChange,
  selectMode,
  selected,
  onToggleSelect,
  onOpen,
  onEdit,
  onDelete,
}: {
  col: { id: Status; label: string; icon: any; accent: string };
  jobs: any[];
  sortMode: SortMode;
  onSortChange: (status: Status, mode: SortMode) => void;
  selectMode: boolean;
  selected: Set<string>;
  onToggleSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onEdit: (job: any) => void;
  onDelete: (id: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: col.id });
  const Icon = col.icon;
  const [limit, setLimit] = useState(CARDS_PER_STEP);
  const shown = useMemo(() => jobs.slice(0, limit), [jobs, limit]);
  const shownIds = useMemo(() => shown.map((j) => j.id), [shown]);
  const hidden = jobs.length - shown.length;
  const moreRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = moreRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) setLimit((n) => n + CARDS_PER_STEP); },
      { rootMargin: "400px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [limit, hidden > 0]);
  return (
    <div
      ref={setNodeRef}
      className={`flex w-72 shrink-0 flex-1 lg:min-w-0 flex-col rounded-xl border bg-muted/30 transition-colors ${
        isOver ? "border-primary bg-primary/5" : "border-border"
      }`}
    >
      <div className="flex items-center justify-between border-b px-3 py-2">
        <div className="flex items-center gap-2">
          <Icon className={`h-4 w-4 ${col.accent}`} />
          <span className="text-xs font-bold uppercase tracking-wider">{col.label}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Select value={sortMode} onValueChange={(v) => onSortChange(col.id, v as SortMode)}>
            <SelectTrigger className="h-6 w-[110px] px-1.5 text-[10px]" aria-label="Sort column">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="manual">Manual</SelectItem>
              <SelectItem value="newest">Newest first</SelectItem>
              <SelectItem value="oldest">Oldest first</SelectItem>
              <SelectItem value="az">Company A–Z</SelectItem>
              <SelectItem value="za">Company Z–A</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">{jobs.length}</span>
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-2">
        <SortableContext items={shownIds} strategy={verticalListSortingStrategy}>
          {shown.map((j) => (
            <SortableCard
              key={j.id}
              job={j}
              selectMode={selectMode}
              selected={selected.has(j.id)}
              onToggleSelect={onToggleSelect}
              onOpen={onOpen}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          ))}
        </SortableContext>
        {hidden > 0 && (
          <button
            ref={moreRef}
            type="button"
            onClick={() => setLimit((n) => n + CARDS_PER_STEP)}
            className="rounded-md py-2 text-center text-xs text-muted-foreground hover:text-foreground"
          >
            Show more ({hidden})
          </button>
        )}
        {jobs.length === 0 && (
          <div className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">
            Drop here
          </div>
        )}
      </div>
    </div>
  );
});

const SortableCard = memo(function SortableCard({
  job, selectMode, selected, onToggleSelect, onOpen, onEdit, onDelete,
}: {
  job: any;
  selectMode: boolean;
  selected: boolean;
  onToggleSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onEdit: (job: any) => void;
  onDelete: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: job.id,
    disabled: selectMode,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  } as React.CSSProperties;
  return (
    <div
      ref={setNodeRef}
      style={style}
      {...(selectMode ? {} : attributes)}
      {...(selectMode ? {} : listeners)}
      className={isDragging ? "opacity-30" : ""}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("[data-stop]")) return;
        if (selectMode) onToggleSelect(job.id);
        else onOpen(job.id);
      }}
    >
      <JobCard job={job} selectMode={selectMode} selected={selected} onEdit={onEdit} onDelete={onDelete} />
    </div>
  );
});

function FollowUpBadge({ job }: { job: any }) {
  const act = useContext(FollowUpContext);
  const state = followUpState(job);
  if (state.kind === "none" || !act) return null;
  const due = state.kind === "due";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-stop
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className={`mb-1 mr-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium transition ${
            due
              ? "bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
              : "bg-muted text-muted-foreground hover:bg-muted/80"
          }`}
          title="Follow-up options"
        >
          <BellRing className="h-3 w-3" />
          {followUpLabel(state)}
        </button>
      </DropdownMenuTrigger>
      {/* The menu is portalled, but React still bubbles its events to the card: stop them so a
          press doesn't start a drag and a click doesn't open the job. */}
      <DropdownMenuContent
        align="start"
        className="w-56"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {due ? "Time to check in on this application" : "Follow-up coming up"}
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => act(job, "draft")}>
          <Mail className="mr-2 h-4 w-4" /> Draft a follow-up email
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => act(job, "snooze3")}>
          <AlarmClock className="mr-2 h-4 w-4" /> Remind me in 3 days
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => act(job, "snooze7")}>
          <AlarmClock className="mr-2 h-4 w-4" /> Remind me in a week
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => act(job, "done")}>
          <Check className="mr-2 h-4 w-4" /> Done, stop reminding me
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const JobCard = memo(function JobCard({
  job,
  onDelete,
  onEdit,
  dragging,
  selectMode,
  selected,
}: {
  job: any;
  onDelete?: (id: string) => void;
  onEdit?: (job: any) => void;
  dragging?: boolean;
  selectMode?: boolean;
  selected?: boolean;
}) {
  return (
    <div
      className={`group relative rounded-lg border bg-card p-3 shadow-sm transition-colors hover:border-primary/50 hover:bg-accent hover:text-accent-foreground hover:shadow-md ${
        selectMode ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
      } ${dragging ? "rotate-2 shadow-xl" : ""} ${
        selected ? "ring-2 ring-primary" : ""
      }`}
    >
      <SantaHat />
      <div className="mb-1 flex items-start gap-2">
        {selectMode && (
          <div data-stop className="pt-0.5">
            <Checkbox checked={!!selected} />
          </div>
        )}
        <CompanyLogo company={job.company} domain={job.company_domain} url={job.url} size={26} />
        <div className="min-w-0 flex-1">
      <div className="mb-1 text-sm font-semibold leading-tight">{job.title}</div>
      {!dragging && <FollowUpBadge job={job} />}
      {SUB_STAGES[job.status] && (
        <span className="mb-1 inline-block rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {SUB_STAGES[job.status].label}
        </span>
      )}
      <div className="text-xs text-muted-foreground">{job.company}</div>
      {job.location && <div className="text-[11px] text-muted-foreground/80">{job.location}</div>}
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between">
        <span className="text-[10px] text-muted-foreground">
          {job.date_applied ? `Applied ${formatDate(job.date_applied)}` : `Added ${formatDate(job.created_at)}`}
        </span>
        <div className="flex items-center gap-2">
          {onEdit && (
            <button
              data-stop
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onEdit(job); }}
              className="opacity-0 transition-opacity group-hover:opacity-100"
              aria-label="Edit"
            >
              <Pencil className="h-3.5 w-3.5 text-muted-foreground hover:text-primary" />
            </button>
          )}
          {onDelete && (
            <button
            data-stop
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(job.id);
            }}
            className="opacity-0 transition-opacity group-hover:opacity-100"
            aria-label="Delete"
          >
            <Trash2 className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

function AddJobDialog({ boards }: { boards: any[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}><Plus className="mr-1 h-4 w-4" />Add job</Button>
      <JobFormDialog boards={boards} mode="create" open={open} onOpenChange={setOpen} />
    </>
  );
}

function JobFormDialog({
  boards,
  mode,
  job,
  open,
  onOpenChange,
}: {
  boards: any[];
  mode: "create" | "edit";
  job?: any;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<any>({
    company: "", title: "", description: "", board_id: "",
    status: "wishlist", date_applied: "", url: "", notes: "", location: "",
    company_domain: "",
  });

  // Reset/seed form when the dialog opens
  useMemo(() => {
    if (!open) return;
    if (mode === "edit" && job) {
      setForm({
        company: job.company ?? "",
        title: job.title ?? "",
        description: job.description ?? "",
        board_id: job.board_id ?? boards[0]?.id ?? "",
        status: job.status ?? "wishlist",
        date_applied: job.date_applied ?? "",
        url: job.url ?? "",
        notes: job.notes ?? "",
        location: job.location ?? "",
        company_domain: job.company_domain ?? "",
      });
    } else if (mode === "create" && !form.board_id && boards[0]?.id) {
      setForm((f: any) => ({ ...f, board_id: boards[0].id }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, job?.id]);

  const submit = useMutation({
    mutationFn: async () => {
      const payload: any = { ...form };
      if (!payload.date_applied) delete payload.date_applied;
      if (!payload.url) delete payload.url;
      if (!payload.notes) delete payload.notes;
      if (!payload.location) delete payload.location;
      if (!payload.company_domain) {
        payload.company_domain = hostnameFromUrl(payload.url) ?? undefined;
      }
      if (!payload.company_domain) delete payload.company_domain;
      if (mode === "edit" && job) {
        return jobsApi.updateJob(job.id, payload);
      }
      return jobsApi.createJob(payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["jobs"] });
      qc.invalidateQueries({ queryKey: ["job", job?.id] });
      toast.success(mode === "edit" ? "Job updated" : "Job added");
      onOpenChange(false);
      setForm({ ...form, company: "", title: "", description: "", url: "", notes: "", date_applied: "" });
    },
    onError: (e: any) => toast.error(String(e?.message ?? e).slice(0, 200)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{mode === "edit" ? "Edit job" : "Add job manually"}</DialogTitle></DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); submit.mutate(); }} className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <Label>Company</Label>
              <span className="text-xs text-muted-foreground">Required</span>
            </div>
            <CompanyAutocomplete
              value={form.company}
              onChange={(v) => setForm({ ...form, company: v })}
              onPick={(s) => setForm({ ...form, company: s.name, url: form.url || s.url || (s.domain ? `https://${s.domain}` : ""), company_domain: s.domain || form.company_domain })}
              placeholder="Start typing…"
              required
            />
          </div>
          <div><Label>Title *</Label><Input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
          <div><Label>Board *</Label>
            <Select value={form.board_id} onValueChange={(v) => setForm({ ...form, board_id: v })}>
              <SelectTrigger><SelectValue placeholder="Select board" /></SelectTrigger>
              <SelectContent>{boards.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Status</Label>
              <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{COLUMNS.map((c) => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Date applied</Label><Input type="date" value={form.date_applied} onChange={(e) => setForm({ ...form, date_applied: e.target.value })} /></div>
          </div>
          <div><Label>Job URL</Label><Input
            value={form.url}
            onChange={(e) => setForm({ ...form, url: e.target.value })}
            onBlur={() => {
              // Company still empty? Take it from the link (careers page, ATS board or company site).
              const c = !form.company.trim() ? companyFromUrl(form.url) : null;
              if (c) setForm({ ...form, company: c.name, company_domain: c.domain || form.company_domain });
            }}
          /></div>
          <div><Label>Location</Label><Input placeholder="e.g. Remote · Bengaluru, IN" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></div>
          <div><Label>Description {mode === "create" ? "*" : ""}</Label><Textarea required={mode === "create"} rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          <div><Label>Notes</Label><Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
          <DialogFooter>
            <Button type="submit" disabled={submit.isPending || !form.board_id}>{mode === "edit" ? "Save" : "Add"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
