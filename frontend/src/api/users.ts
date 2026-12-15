import apiClient from "./client";

export interface UserProfile {
  id: string;
  email: string;
  full_name: string | null;
  current_salary: number | null;
  salary_currency: string | null;
  salary_frequency: string | null;
  location: string | null;
  avatar_preset: string | null;
  phone: string | null;
  linkedin_url: string | null;
  portfolio_url: string | null;
  current_title: string | null;
  current_company: string | null;
  digest_enabled: boolean;
  profile_complete: boolean;
  is_admin: boolean;
  has_password: boolean;
  google_linked: boolean;
}

export type UserProfileUpdate = Partial<
  Pick<
    UserProfile,
    | "full_name"
    | "current_salary"
    | "salary_currency"
    | "salary_frequency"
    | "location"
    | "avatar_preset"
    | "phone"
    | "linkedin_url"
    | "portfolio_url"
    | "current_title"
    | "current_company"
    | "digest_enabled"
  >
>;

export const usersApi = {
  getMe: () => apiClient.get<UserProfile>("/api/v1/users/me").then((r) => r.data),

  /** Set a first password (Google account) or change it. Returns fresh tokens: other sessions are signed out. */
  setPassword: (newPassword: string, currentPassword?: string) =>
    apiClient
      .put<{ ok: boolean; access_token: string; refresh_token: string }>("/api/v1/users/me/password", {
        new_password: newPassword,
        current_password: currentPassword || null,
      })
      .then((r) => r.data),

  updateMe: (data: UserProfileUpdate) =>
    apiClient.patch<UserProfile>("/api/v1/users/me", data).then((r) => r.data),

  /** Queue a digest email to the signed-in user (goes through the real worker + SMTP path). */
  sendTestDigest: () => apiClient.post<{ queued: boolean }>("/api/v1/users/me/digest/test").then((r) => r.data),

  /** Public: the signed token from the email link is the credential. */
  unsubscribeDigest: (token: string) =>
    apiClient.post<{ ok: boolean }>("/api/v1/users/digest/unsubscribe", { token }).then((r) => r.data),
};
