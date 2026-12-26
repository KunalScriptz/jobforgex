import { useEffect, useMemo, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, ExternalLink, Inbox, Loader2, Mail, RefreshCw, RotateCcw, ShieldCheck, Unplug, X } from "lucide-react";

import { gmailApi, KIND_LABEL, STATUS_LABEL, type EmailSignal, type GmailStatus, type SignalList } from "@/api/gmail";
import { jobsApi } from "@/api/jobs";
import { CompanyLogo } from "@/components/company-logo";
import { PageTitle } from "@/components/page-title";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFeatures } from "@/hooks/use-features";
import { formatDate, formatDateTime } from "@/lib/format";

const CALLBACK_ERRORS: Record<string, string> = {
  denied: "Gmail wasn't connected: access was not granted.",
  scope: "Gmail wasn't connected: tick \"Read your email\" on Google's screen so JobForge can see job emails.",
  expired: "That connect link expired. Try again.",
  exchange: "Google didn't complete the connection. Try again.",
};

/** How long the page watches a check before leaving it to finish in the background. */
const SYNC_WAIT_MS = 3 * 60_000;

const errorText = (e: any) => String(e?.response?.data?.detail || e?.message || "Something went wrong").slice(0, 200);

function useGmailStatus() {
  return useQuery<GmailStatus>({
    queryKey: ["gmail", "status"],
    queryFn: gmailApi.status,
    // While the first 30-day read runs, keep the page fresh.
    refetchInterval: (q) => (q.state.data?.connected && !q.state.data.backfill_done ? 5000 : 60_000),
  });
}

function useSignalActions() {
  const qc = useQueryClient();
  const done = (message: string) => {
    toast.success(message);
    qc.invalidateQueries({ queryKey: ["gmail"] });
    qc.invalidateQueries({ queryKey: ["jobs"] });
  };
  return {
    confirm: useMutation({
      mutationFn: ({ id, ...body }: { id: string; job_id?: string; to_status?: string }) => gmailApi.confirm(id, body),
      onSuccess: (s) => done(`Moved to ${STATUS_LABEL[s.to_status ?? ""] ?? s.to_status}`),
      onError: (e) => toast.error(errorText(e)),
    }),
    dismiss: useMutation({
      mutationFn: (id: string) => gmailApi.dismiss(id),
      onSuccess: () => done("Dismissed"),
      onError: (e) => toast.error(errorText(e)),
    }),
    add: useMutation({
      mutationFn: ({ id, ...body }: { id: string; to_status?: string }) => gmailApi.add(id, body),
      onSuccess: (r) => done(r.duplicate ? "Already on your board" : "Added to your board"),
      onError: (e) => toast.error(errorText(e)),
    }),
    undo: useMutation({
      mutationFn: (id: string) => gmailApi.undo(id),
      onSuccess: () => done("Undone"),
      onError: (e) => toast.error(errorText(e)),
    }),
  };
}

// --------------------------------------------------------------------------- connect card
function ConnectCard({ status }: { status: GmailStatus }) {
  const qc = useQueryClient();
  const connect = useMutation({
    mutationFn: gmailApi.connectUrl,
    onSuccess: (url) => { window.location.href = url; },
    onError: (e) => toast.error(errorText(e)),
  });
  const sync = useMutation({
    mutationFn: gmailApi.syncNow,
    // The time of the last check when this one was asked for: a newer one means it has finished.
    onMutate: () => ({ before: status.last_sync_at }),
    onSuccess: (_d, _v, ctx) => setWaitingSince({ lastSync: ctx.before, at: Date.now() }),
    onError: (e) => toast.error(errorText(e)),
  });
  const [waitingSince, setWaitingSince] = useState<{ lastSync: string | null | undefined; at: number } | null>(null);
  // While a check runs, ask every 1.5 seconds whether it is done instead of waiting for the slow poll.
  useEffect(() => {
    if (!waitingSince) return;
    const timer = setInterval(() => {
      if (Date.now() - waitingSince.at > SYNC_WAIT_MS) {
        setWaitingSince(null);
        toast.info("Still reading your inbox. New results will show up here when it's done.");
      } else qc.invalidateQueries({ queryKey: ["gmail", "status"] });
    }, 1500);
    return () => clearInterval(timer);
  }, [waitingSince, qc]);
  useEffect(() => {
    if (!waitingSince || !status.last_sync_at || status.last_sync_at === waitingSince.lastSync) return;
    setWaitingSince(null);
    qc.invalidateQueries({ queryKey: ["gmail"] });
    qc.invalidateQueries({ queryKey: ["jobs"] });
    const found = status.last_summary?.job_emails ?? 0;
    if (status.status === "error" || status.status === "revoked") toast.error("Couldn't finish checking your inbox.");
    else toast.success(found ? `Done: ${found} job email${found === 1 ? "" : "s"} read` : "You're up to date: no new job emails");
  }, [waitingSince, status, qc]);
  const syncing = sync.isPending || !!waitingSince || !status.backfill_done;
  const disconnect = useMutation({
    mutationFn: gmailApi.disconnect,
    onSuccess: () => { toast.success("Gmail disconnected"); qc.invalidateQueries({ queryKey: ["gmail"] }); },
    onError: (e) => toast.error(errorText(e)),
  });

  if (!status.configured) {
    return (
      <Card><CardContent className="p-5 text-sm text-muted-foreground">
        Gmail needs Google sign-in to be configured on this JobForge server.
      </CardContent></Card>
    );
  }

  if (!status.connected) {
    return (
      <Card>
        <CardContent className="flex flex-col gap-4 p-5 md:flex-row md:items-center">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Mail className="h-5 w-5" />
          </div>
          <div className="flex-1 space-y-1">
            <div className="font-semibold">Connect Gmail and let your board update itself</div>
            <p className="text-sm text-muted-foreground">
              JobForge reads your job emails from the last 30 days and then every 15 minutes. Rejections and interview
              invites move the right card, anything unclear waits here for you, and new opportunities become one-click suggestions.
            </p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
              Read-only: JobForge can never send, delete or change mail. Only job emails are looked at, and email bodies are never stored.
            </p>
          </div>
          <Button onClick={() => connect.mutate()} disabled={connect.isPending}>
            {connect.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />}
            Connect Gmail
          </Button>
        </CardContent>
      </Card>
    );
  }

  const s = status.last_summary;
  const broken = status.status === "revoked";
  return (
    <Card>
      <CardContent className="space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-primary"><Mail className="h-5 w-5" /></div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 font-semibold">
              {status.google_email}
              {broken ? <Badge variant="destructive">Reconnect needed</Badge>
                : status.status === "error" ? <Badge variant="secondary">Last sync failed</Badge>
                : <Badge className="bg-emerald-600 hover:bg-emerald-600">Connected</Badge>}
            </div>
            <div className="text-xs text-muted-foreground">
              {!status.backfill_done
                ? "Reading the last 30 days of job emails… this takes a minute or two."
                : status.last_sync_at ? `Last checked ${formatDateTime(status.last_sync_at)}` : "Waiting for the first check"}
            </div>
          </div>
          {broken ? (
            <Button onClick={() => connect.mutate()} disabled={connect.isPending}>Reconnect</Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => sync.mutate()} disabled={syncing}>
              <RefreshCw className={`mr-2 h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Checking…" : "Sync now"}
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="sm"><Unplug className="mr-2 h-4 w-4" />Disconnect</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Disconnect Gmail?</AlertDialogTitle>
                <AlertDialogDescription>
                  JobForge stops reading {status.google_email} and gives the access back to Google. Emails waiting for review
                  and suggestions are removed; emails already shown on your jobs stay there.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => disconnect.mutate()}>Disconnect</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        {broken && (
          <p className="text-sm text-destructive">
            Google stopped JobForge's access (it was revoked, or the connection expired). Reconnect to keep your board in sync.
          </p>
        )}
        {s && status.backfill_done && (
          <p className="text-xs text-muted-foreground">
            Last check: {s.job_emails ?? 0} job email{s.job_emails === 1 ? "" : "s"} found, {s.applied ?? 0} card{s.applied === 1 ? "" : "s"} updated,{" "}
            {s.review ?? 0} to review, {s.suggested ?? 0} suggested.
            {s.stopped === "budget" && " Paused: the monthly AI limit was reached; the rest is read next month or when the limit is raised."}
            {(s.pending ?? 0) > 0 && s.stopped !== "budget" && ` ${s.pending} more waiting for the next check.`}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// --------------------------------------------------------------------------- rows
function EmailMeta({ s }: { s: EmailSignal }) {
  return (
    <div className="min-w-0 flex-1 space-y-0.5">
      <div className="flex flex-wrap items-center gap-2">
        {s.kind && <Badge variant="secondary">{KIND_LABEL[s.kind]}</Badge>}
        <span className="truncate font-medium">{s.subject || "(no subject)"}</span>
      </div>
      <div className="truncate text-xs text-muted-foreground">
        {s.from_name || s.from_email} · {formatDate(s.received_at)}
      </div>
      {s.summary && <p className="text-sm">{s.summary}</p>}
      {s.interview_at && <p className="text-xs text-muted-foreground">Interview: {formatDateTime(s.interview_at)}</p>}
    </div>
  );
}

function OpenInGmail({ s }: { s: EmailSignal }) {
  if (!s.gmail_url) return null;
  return (
    <Button asChild variant="ghost" size="sm" title="Open in Gmail">
      <a href={s.gmail_url} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4" /></a>
    </Button>
  );
}

const MOVE_TO = ["applied", "screening", "interview", "offer", "rejected"] as const;

function ReviewRow({ s, jobs }: { s: EmailSignal; jobs: { id: string; label: string }[] }) {
  const a = useSignalActions();
  const [jobId, setJobId] = useState<string | undefined>(s.job_id ?? undefined);
  const [toStatus, setToStatus] = useState<string>(s.to_status ?? "rejected");
  const busy = a.confirm.isPending || a.dismiss.isPending || a.add.isPending;
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex gap-3">
          <EmailMeta s={s} />
          <OpenInGmail s={s} />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Move</span>
          {s.job_id ? (
            <span className="font-medium">{s.job_company} · {s.job_title}</span>
          ) : (
            <Select value={jobId} onValueChange={setJobId}>
              <SelectTrigger className="h-8 w-64"><SelectValue placeholder={`Pick the job${s.company ? ` (${s.company})` : ""}`} /></SelectTrigger>
              <SelectContent>{jobs.map((j) => <SelectItem key={j.id} value={j.id}>{j.label}</SelectItem>)}</SelectContent>
            </Select>
          )}
          <span className="text-muted-foreground">to</span>
          <Select value={toStatus} onValueChange={setToStatus}>
            <SelectTrigger className="h-8 w-36"><SelectValue /></SelectTrigger>
            <SelectContent>{MOVE_TO.map((st) => <SelectItem key={st} value={st}>{STATUS_LABEL[st]}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" disabled={busy || !jobId} onClick={() => a.confirm.mutate({ id: s.id, job_id: jobId, to_status: toStatus })}>
            <Check className="mr-1 h-4 w-4" />Confirm
          </Button>
          {!s.job_id && s.company && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => a.add.mutate({ id: s.id, to_status: toStatus })}>
              Add {s.company} as new job
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => a.dismiss.mutate(s.id)}><X className="mr-1 h-4 w-4" />Dismiss</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SuggestedRow({ s }: { s: EmailSignal }) {
  const a = useSignalActions();
  const busy = a.add.isPending || a.dismiss.isPending;
  return (
    <Card>
      <CardContent className="flex flex-col gap-3 p-4 md:flex-row md:items-center">
        <CompanyLogo company={s.company || "?"} url={s.job_url} size={36} className="shrink-0" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="font-medium">{s.role || "Role not named"} <span className="text-muted-foreground">at</span> {s.company}</div>
          <div className="truncate text-xs text-muted-foreground">
            {KIND_LABEL[s.kind ?? "new_job"]} · {s.subject} · {formatDate(s.received_at)}
          </div>
          {s.summary && <p className="text-sm">{s.summary}</p>}
          {s.job_url && <a href={s.job_url} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">View posting</a>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={s.to_status === "applied" ? "outline" : "default"} disabled={busy} onClick={() => a.add.mutate({ id: s.id, to_status: "wishlist" })}>
            Add to Saved
          </Button>
          <Button size="sm" variant={s.to_status === "applied" ? "default" : "outline"} disabled={busy} onClick={() => a.add.mutate({ id: s.id, to_status: "applied" })}>
            Add as Applied
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => a.dismiss.mutate(s.id)}><X className="h-4 w-4" /></Button>
          <OpenInGmail s={s} />
        </div>
      </CardContent>
    </Card>
  );
}

function UpdateRow({ s }: { s: EmailSignal }) {
  const a = useSignalActions();
  const undone = s.state === "undone";
  return (
    <Card className={undone ? "opacity-60" : ""}>
      <CardContent className="flex flex-col gap-3 p-4 md:flex-row md:items-center">
        <CompanyLogo company={s.job_company || s.company || "?"} size={32} className="shrink-0" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="font-medium">
            {s.job_company} · {s.job_title}
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {STATUS_LABEL[s.prev_status ?? ""] ?? s.prev_status} → <span className="font-medium text-foreground">{STATUS_LABEL[s.to_status ?? ""] ?? s.to_status}</span>
            </span>
            {undone && <Badge variant="secondary" className="ml-2">Undone</Badge>}
          </div>
          <div className="truncate text-xs text-muted-foreground">{s.subject} · {s.from_name || s.from_email} · {formatDate(s.received_at)}</div>
          {s.summary && <p className="text-sm">{s.summary}</p>}
        </div>
        <div className="flex items-center gap-1">
          {!undone && (
            <Button size="sm" variant="outline" disabled={a.undo.isPending} onClick={() => a.undo.mutate(s.id)}>
              <RotateCcw className="mr-1 h-4 w-4" />Undo
            </Button>
          )}
          <OpenInGmail s={s} />
        </div>
      </CardContent>
    </Card>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
      <Inbox className="h-6 w-6" />
      {text}
    </div>
  );
}

function SignalTab({ list, enabled }: { list: SignalList; enabled: boolean }) {
  const { data = [], isLoading } = useQuery({
    queryKey: ["gmail", "signals", list],
    queryFn: () => gmailApi.signals(list),
    enabled,
  });
  const { data: jobs } = useQuery({
    queryKey: ["jobs", "list-for-gmail"],
    queryFn: () => jobsApi.listJobs(),
    enabled: enabled && list === "review",
    staleTime: 60_000,
  });
  const jobOptions = useMemo(
    () => (jobs ?? []).map((j) => ({ id: j.id, label: `${j.company} · ${j.title}` })).sort((x, y) => x.label.localeCompare(y.label)),
    [jobs],
  );
  if (isLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!data.length) {
    return <Empty text={{
      review: "Nothing to review. Updates JobForge isn't sure about show up here.",
      suggested: "No suggestions yet. Recruiter emails about jobs that aren't on your board show up here.",
      updates: "No automatic updates yet. When an email moves a card, it shows up here with an Undo button.",
    }[list]} />;
  }
  return (
    <div className="space-y-2">
      {data.map((s) =>
        list === "review" ? <ReviewRow key={s.id} s={s} jobs={jobOptions} />
          : list === "suggested" ? <SuggestedRow key={s.id} s={s} />
          : <UpdateRow key={s.id} s={s} />,
      )}
    </div>
  );
}

// --------------------------------------------------------------------------- page
export default function GmailPage() {
  const { features, isLoading } = useFeatures();
  const [params, setParams] = useSearchParams();
  const { data: status } = useGmailStatus();
  const [tab, setTab] = useState<SignalList>("review");

  useEffect(() => {
    const err = params.get("error");
    if (params.get("connected")) toast.success("Gmail connected. Reading the last 30 days of job emails…");
    else if (err) toast.error(CALLBACK_ERRORS[err] ?? "Gmail wasn't connected. Try again.");
    if (params.get("connected") || err) setParams({}, { replace: true });
  }, [params, setParams]);

  if (isLoading) return null;
  if (!features?.gmail) return <Navigate to="/jobs" replace />;

  const connected = !!status?.connected;
  return (
    <div className="space-y-6 p-6">
      <PageTitle title="Gmail" />
      <div>
        <h1 className="text-2xl font-bold">Gmail</h1>
        <p className="text-sm text-muted-foreground">
          Your job emails, sorted: confident updates move cards on their own (with undo), unsure ones wait for you, new opportunities are one click away.
        </p>
      </div>
      {status && <ConnectCard status={status} />}
      {connected && (
        <Tabs value={tab} onValueChange={(v) => setTab(v as SignalList)}>
          <TabsList>
            <TabsTrigger value="review">Needs review{status!.review ? ` (${status!.review})` : ""}</TabsTrigger>
            <TabsTrigger value="suggested">Suggested jobs{status!.suggested ? ` (${status!.suggested})` : ""}</TabsTrigger>
            <TabsTrigger value="updates">Recent updates</TabsTrigger>
          </TabsList>
          {(["review", "suggested", "updates"] as const).map((l) => (
            <TabsContent key={l} value={l} className="mt-4"><SignalTab list={l} enabled={tab === l} /></TabsContent>
          ))}
        </Tabs>
      )}
    </div>
  );
}
