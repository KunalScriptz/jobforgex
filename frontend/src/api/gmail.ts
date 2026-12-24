import apiClient from "./client";

export interface GmailStatus {
  configured: boolean;
  connected: boolean;
  google_email: string | null;
  status: "active" | "error" | "revoked" | null;
  backfill_done: boolean;
  last_sync_at: string | null;
  last_error: string | null;
  last_summary: { looked_at?: number; job_emails?: number; read_by_ai?: number; applied?: number; review?: number; suggested?: number; pending?: number; stopped?: string | null } | null;
  review: number;
  suggested: number;
  pending: number;
  updated_7d: number;
}

export type EmailKind = "rejection" | "next_step" | "interview" | "offer" | "applied_confirmation" | "new_job" | "other";

export interface EmailSignal {
  id: string;
  state: string;
  kind: EmailKind | null;
  confidence: number | null;
  from_name: string | null;
  from_email: string | null;
  subject: string | null;
  summary: string | null;
  company: string | null;
  role: string | null;
  job_url: string | null;
  received_at: string | null;
  interview_at: string | null;
  to_status: string | null;
  prev_status: string | null;
  job_id: string | null;
  job_company: string | null;
  job_title: string | null;
  job_status: string | null;
  gmail_url: string | null;
}

export type SignalList = "review" | "suggested" | "updates";

export const gmailApi = {
  status: () => apiClient.get<GmailStatus>("/api/v1/gmail/status").then((r) => r.data),
  connectUrl: () => apiClient.post<{ url: string }>("/api/v1/gmail/connect").then((r) => r.data.url),
  disconnect: () => apiClient.delete("/api/v1/gmail"),
  syncNow: () => apiClient.post("/api/v1/gmail/sync"),
  signals: (list: SignalList) =>
    apiClient.get<EmailSignal[]>("/api/v1/gmail/signals", { params: { list } }).then((r) => r.data),
  jobEmails: (jobId: string) =>
    apiClient.get<EmailSignal[]>(`/api/v1/gmail/jobs/${jobId}/emails`).then((r) => r.data),
  confirm: (id: string, body: { job_id?: string; to_status?: string }) =>
    apiClient.post<EmailSignal>(`/api/v1/gmail/signals/${id}/confirm`, body).then((r) => r.data),
  dismiss: (id: string) => apiClient.post<EmailSignal>(`/api/v1/gmail/signals/${id}/dismiss`).then((r) => r.data),
  add: (id: string, body: { to_status?: string; company?: string; title?: string }) =>
    apiClient
      .post<{ signal: EmailSignal; job_id: string; duplicate: boolean }>(`/api/v1/gmail/signals/${id}/add`, body)
      .then((r) => r.data),
  undo: (id: string) => apiClient.post<EmailSignal>(`/api/v1/gmail/signals/${id}/undo`).then((r) => r.data),
};

export const KIND_LABEL: Record<EmailKind, string> = {
  rejection: "Rejection",
  next_step: "Next step",
  interview: "Interview",
  offer: "Offer",
  applied_confirmation: "Application received",
  new_job: "New opportunity",
  other: "Other",
};

export const STATUS_LABEL: Record<string, string> = {
  wishlist: "Saved",
  applied: "Applied",
  acknowledged: "Acknowledged",
  screening: "Screening",
  interview: "Interviewing",
  offer: "Offer",
  negotiating: "Negotiating",
  rejected: "Rejected",
};
