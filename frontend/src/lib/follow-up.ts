/** Follow-up nudges. The backend arms `follow_up_at` when a job moves to a stage worth chasing
 *  (services/job_state.py: applied, acknowledged, screening, interview) and clears it on
 *  rejected / offer; this decides how a card shows it. */

export const FOLLOW_UP_STATUSES = new Set(["applied", "acknowledged", "screening", "interview"]);

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.UTC(+fromIso.slice(0, 4), +fromIso.slice(5, 7) - 1, +fromIso.slice(8, 10));
  const b = Date.UTC(+toIso.slice(0, 4), +toIso.slice(5, 7) - 1, +toIso.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

export type FollowUpState =
  | { kind: "none" }
  | { kind: "soon"; inDays: number; date: string }
  | { kind: "due"; overdueDays: number; date: string };

/** "due" when the follow-up date is today or past, "soon" within the next 2 days. */
export function followUpState(job: { status?: string; follow_up_at?: string | null }, today = localToday()): FollowUpState {
  if (!job.follow_up_at || !FOLLOW_UP_STATUSES.has(job.status ?? "")) return { kind: "none" };
  const date = job.follow_up_at.slice(0, 10);
  const diff = daysBetween(today, date);
  if (diff <= 0) return { kind: "due", overdueDays: -diff, date };
  if (diff <= 2) return { kind: "soon", inDays: diff, date };
  return { kind: "none" };
}

export function isFollowUpDue(job: { status?: string; follow_up_at?: string | null }): boolean {
  return followUpState(job).kind === "due";
}

/** A date `days` from today, as YYYY-MM-DD. */
export function daysFromToday(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function followUpLabel(s: FollowUpState): string {
  if (s.kind === "due") return s.overdueDays === 0 ? "Follow up today" : `Follow up · ${s.overdueDays}d overdue`;
  if (s.kind === "soon") return s.inDays === 1 ? "Follow up tomorrow" : `Follow up in ${s.inDays} days`;
  return "";
}
