import apiClient from "./client";

export type JobStatus = "wishlist" | "applied" | "interview" | "rejected" | "offer";
export type ArtifactKind = "tailored_resume" | "cover_letter" | "ai_tool" | "pdf";

export interface Job {
  id: string;
  workspace_id: string;
  board_id: string;
  company: string;
  company_domain: string | null;
  title: string;
  description: string;
  url: string | null;
  notes: string | null;
  location: string | null;
  status: JobStatus;
  date_applied: string | null;
  resume_score: number | null;
  insights: any;
  base_fit_score: any;
  applied_at?: string | null;
  last_reply_at?: string | null;
  follow_up_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface JobArtifact {
  id: string;
  workspace_id: string;
  job_id: string;
  kind: ArtifactKind;
  filename: string;
  latex_source: string;
  pdf_storage_path: string | null;
  compile_error: string | null;
  fit_score: any;
  created_at: string;
}

export interface JobDetail {
  job: Job | null;
  artifacts: JobArtifact[];
  costs: any[];
}

export const jobsApi = {
  listJobs: (params?: { board_id?: string; search?: string; status?: string }) =>
    apiClient.get<Job[]>("/api/v1/jobs/", { params }).then((r) => r.data),

  exportJobs: () =>
    apiClient.get<Blob>("/api/v1/jobs/export", { responseType: "blob" }).then((r) => r.data),

  getJob: (id: string) =>
    apiClient.get<JobDetail>(`/api/v1/jobs/${id}`).then((r) => r.data),

  getCompanyInfo: (id: string) =>
    apiClient
      .get<{ company: string; domain: string; website: string; description: string | null; url: string | null; source: string | null }>(
        `/api/v1/jobs/${id}/company-info`,
      )
      .then((r) => r.data),

  createJob: (data: Partial<Job> & { board_id: string; company: string; title: string }) =>
    apiClient.post<Job>("/api/v1/jobs/", data).then((r) => r.data),

  updateJob: (id: string, data: Partial<Job>) =>
    apiClient.put(`/api/v1/jobs/${id}`, data).then((r) => r.data),

  deleteJob: (id: string) =>
    apiClient.delete(`/api/v1/jobs/${id}`).then((r) => r.data),

  bulkUpdateStatus: (ids: string[], status: JobStatus) =>
    apiClient.post("/api/v1/jobs/bulk-status", { ids, status }).then((r) => r.data),

  bulkDelete: (ids: string[]) =>
    apiClient.post("/api/v1/jobs/bulk-delete", { ids }).then((r) => r.data),

  listArtifacts: (jobId: string) =>
    apiClient.get<JobArtifact[]>(`/api/v1/jobs/artifacts/${jobId}`).then((r) => r.data),

  deleteArtifact: (artifactId: string) =>
    apiClient.delete(`/api/v1/jobs/artifacts/${artifactId}`).then((r) => r.data),

  getStats: () => apiClient.get<JobStats>("/api/v1/jobs/stats").then((r) => r.data),

  getPeriodJobIds: (period: StatsPeriod, metric: keyof WeekCounts) =>
    apiClient
      .get<{ ids: string[] }>("/api/v1/jobs/stats/period/jobs", { params: { period, metric } })
      .then((r) => r.data.ids),

  /** Set the date to chase this application, or clear the reminder with null. */
  setFollowUp: (id: string, follow_up_at: string | null) =>
    apiClient.put(`/api/v1/jobs/${id}/follow-up`, { follow_up_at }).then((r) => r.data),

  getPeriodStats: (period: StatsPeriod) =>
    apiClient.get<PeriodStats>("/api/v1/jobs/stats/period", { params: { period } }).then((r) => r.data),
};

export interface WeekCounts {
  saved: number;
  applied: number;
  interviews: number;
  offers: number;
  rejected: number;
  replied: number;
}

export type StatsPeriod =
  | "this_week" | "last_week" | "this_month" | "last_month"
  | "last_30_days" | "last_90_days" | "this_year" | "all_time";

export interface PeriodStats {
  period: StatsPeriod;
  label: string;
  previous_label: string | null;
  start: string;
  current: WeekCounts;
  previous: WeekCounts | null;
  reply_rate: number | null;
}

export interface JobStats {
  total: number;
  by_status: Record<string, number>;
  active: number;
  interviewing: number;
  offers: number;
  applied_30d: number;
  replied_30d: number;
  reply_rate_30d: number | null;
  follow_ups_due: number;
  week: { week_start: string; this_week: WeekCounts; last_week: WeekCounts };
}
