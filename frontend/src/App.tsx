import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/context/auth-context";
import { AppShell } from "@/components/app-shell";
import { Toaster } from "@/components/ui/sonner";
import { TourProvider } from "@/components/tour";
import AuthPage from "@/pages/auth";
import ResetPasswordPage from "@/pages/reset-password";
import VerifyEmailPage from "@/pages/verify-email";
import OnboardingPage from "@/pages/onboarding";
import JobsPage from "@/pages/jobs";
import ResumesPage from "@/pages/resumes";
import CheckerPage from "@/pages/checker";
import BuilderPage from "@/pages/builder";
import SettingsPage from "@/pages/settings";
import LandingPage from "@/pages/landing";
import PrivacyPage from "@/pages/privacy";
import WhatsNewPage from "@/pages/whats-new";
import UnsubscribePage from "@/pages/unsubscribe";
import AdminPage from "@/pages/admin";
import DiscoveryPage from "@/pages/discovery";
import GmailPage from "@/pages/gmail";
import { Snowfall } from "@/components/snowfall";
import { HolidayMusic } from "@/components/holiday-music";
import { AdminRoute } from "@/components/admin-route";

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/auth" state={{ from: location }} replace />;
  }

  return (
    <AppShell>
      {children}
    </AppShell>
  );
}

export default function App() {
  return (
    <TourProvider>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/auth" element={<AuthPage />} />
        <Route path="/auth/reset-password" element={<ResetPasswordPage />} />
        <Route path="/auth/verify-email" element={<VerifyEmailPage />} />
        <Route path="/onboarding" element={<OnboardingPage />} />
        <Route path="/unsubscribe" element={<UnsubscribePage />} />
        <Route path="/jobs" element={<ProtectedRoute><JobsPage /></ProtectedRoute>} />
        <Route path="/discovery" element={<ProtectedRoute><DiscoveryPage /></ProtectedRoute>} />
        <Route path="/gmail" element={<ProtectedRoute><GmailPage /></ProtectedRoute>} />
        <Route path="/resumes" element={<ProtectedRoute><ResumesPage /></ProtectedRoute>} />
        {/* Documents are generated from a job's Documents tab now. */}
        <Route path="/generate" element={<Navigate to="/jobs" replace />} />
        <Route path="/checker" element={<ProtectedRoute><CheckerPage /></ProtectedRoute>} />
        <Route path="/builder/:jobId" element={<ProtectedRoute><BuilderPage /></ProtectedRoute>} />
        {/* Pricing is switched off for now; keep old links working. */}
        <Route path="/billing" element={<Navigate to="/jobs" replace />} />
        <Route path="/billing-test" element={<Navigate to="/jobs" replace />} />
        <Route path="/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
        <Route path="/whats-new" element={<ProtectedRoute><WhatsNewPage /></ProtectedRoute>} />
        <Route path="/admin" element={<ProtectedRoute><AdminRoute><AdminPage /></AdminRoute></ProtectedRoute>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster position="top-right" />
      <Snowfall />
      <HolidayMusic />
    </TourProvider>
  );
}
