import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { useAuth } from "@/context/auth-context";
import { authApi } from "@/api/auth";
import { PageTitle } from "@/components/page-title";
import logoImg from "@/assets/logo.png";

const SIGNUP_ERRORS: Record<string, string> = {
  closed: "Signups are closed on this instance. If you already have an account, sign in with the email or Google account you used before.",
  not_invited: "This instance is invite-only. Ask the admin to add your email, then try again.",
};

type Mode = "signin" | "signup" | "forgot";

function errorText(e: any, fallback: string): string {
  const detail = e?.response?.data?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg).replace(/^Value error, /, "");
  return fallback;
}

function GoogleButton() {
  return (
    <Button
      type="button"
      variant="outline"
      className="w-full h-11"
      onClick={() =>
        (window.location.href = `${import.meta.env.VITE_API_URL || ""}/api/v1/auth/google/login`)
      }
    >
      <svg className="mr-2 h-5 w-5" viewBox="0 0 24 24">
        <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
        <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
        <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
        <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
      </svg>
      Continue with Google
    </Button>
  );
}

export default function AuthPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { isAuthenticated, login, register } = useAuth();
  const signupError = SIGNUP_ERRORS[searchParams.get("error") ?? ""];

  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Set once the form has signed someone in, so the effect below doesn't override our redirect.
  const redirecting = useRef(false);

  const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname;

  useEffect(() => {
    const token = searchParams.get("token");
    const refreshToken = searchParams.get("refresh_token");
    const isNewUser = searchParams.get("new_user") === "1";

    if (token && refreshToken) {
      localStorage.setItem("access_token", token);
      localStorage.setItem("refresh_token", refreshToken);
      if (isNewUser) {
        navigate("/onboarding");
      } else {
        navigate("/jobs");
      }
      return;
    }

    if (isAuthenticated && !redirecting.current) {
      navigate("/jobs");
    }
  }, [isAuthenticated, navigate, searchParams]);

  const switchMode = (m: Mode) => {
    setMode(m);
    setError("");
    setNotice("");
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    try {
      if (mode === "forgot") {
        await authApi.forgotPassword(email);
        setNotice("If an account exists for that email, a link to set a new password is on its way. Check your inbox (and spam).");
        return;
      }
      const res = mode === "signup"
        ? await register({ email, password, full_name: fullName || undefined })
        : await login({ email, password });
      redirecting.current = true;
      navigate(res.user?.workspace_id ? from || "/jobs" : "/onboarding", { replace: true });
    } catch (err: any) {
      setError(errorText(err, "Something went wrong. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const title = mode === "signup" ? "Create your account" : mode === "forgot" ? "Set a new password" : "Welcome to JobForge";
  const description =
    mode === "signup"
      ? "Sign up with your email, or use Google."
      : mode === "forgot"
        ? "We'll email you a link to set a password. Works for Google accounts too."
        : "Sign in with your email or Google.";

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <PageTitle title={mode === "signup" ? "Sign Up" : "Sign In"} />
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center">
            <img src={logoImg} alt="JobForge" className="h-12 w-12" />
          </div>
          <CardTitle className="mt-2">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {signupError && (
            <Alert variant="destructive">
              <AlertDescription>{signupError}</AlertDescription>
            </Alert>
          )}

          {mode !== "forgot" && (
            <>
              <GoogleButton />
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <div className="h-px flex-1 bg-border" /> or <div className="h-px flex-1 bg-border" />
              </div>
            </>
          )}

          <form onSubmit={onSubmit} className="space-y-3">
            {mode === "signup" && (
              <div className="space-y-1.5">
                <Label htmlFor="full_name">Name</Label>
                <Input id="full_name" autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            {mode !== "forgot" && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">Password</Label>
                  {mode === "signin" && (
                    <button type="button" className="text-xs text-primary hover:underline" onClick={() => switchMode("forgot")}>
                      Forgot password?
                    </button>
                  )}
                </div>
                <Input
                  id="password"
                  type="password"
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  required
                  minLength={mode === "signup" ? 8 : undefined}
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                {mode === "signup" && <p className="text-xs text-muted-foreground">At least 8 characters.</p>}
              </div>
            )}

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {notice && (
              <Alert>
                <AlertDescription>{notice}</AlertDescription>
              </Alert>
            )}

            <Button type="submit" className="w-full h-11" disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {mode === "signup" ? "Create account" : mode === "forgot" ? "Send link" : "Sign in"}
            </Button>
          </form>

          <p className="text-center text-sm text-muted-foreground">
            {mode === "signin" && (
              <>
                New here?{" "}
                <button type="button" className="text-primary hover:underline" onClick={() => switchMode("signup")}>
                  Create an account
                </button>
              </>
            )}
            {mode !== "signin" && (
              <>
                {mode === "signup" ? "Already have an account? " : ""}
                <button type="button" className="text-primary hover:underline" onClick={() => switchMode("signin")}>
                  {mode === "signup" ? "Sign in" : "Back to sign in"}
                </button>
              </>
            )}
          </p>
          <p className="text-center text-xs text-muted-foreground">
            Signed up with Google before? Use the same email: "Forgot password?" (or Settings, once signed in with Google) sets a password for that account, and all your data stays.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
