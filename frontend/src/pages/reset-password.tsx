import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";

import { authApi } from "@/api/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageTitle } from "@/components/page-title";
import logoImg from "@/assets/logo.png";

/** Public page behind the emailed reset link. Also how a Google-only account gets a password. */
export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get("token");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(token ? "" : "This reset link is incomplete. Request a new one from the sign-in page.");
  const [done, setDone] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (password !== confirm) {
      setError("The passwords don't match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await authApi.resetPassword(token, password);
      setDone(true);
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      setError(typeof detail === "string" ? detail : "Couldn't set the password. The link may have expired; request a new one.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <PageTitle title="Set Password" />
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <img src={logoImg} alt="JobForge" className="mx-auto h-12 w-12" />
          <CardTitle className="mt-2">Set a new password</CardTitle>
          <CardDescription>You'll use it with your email to sign in. Google sign-in keeps working too.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {done ? (
            <>
              <Alert>
                <AlertDescription>Password set. Sign in with your email and new password.</AlertDescription>
              </Alert>
              <Button className="w-full" onClick={() => navigate("/auth", { replace: true })}>
                Go to sign in
              </Button>
            </>
          ) : (
            <form onSubmit={onSubmit} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="new_password">New password</Label>
                <Input id="new_password" type="password" autoComplete="new-password" required minLength={8} maxLength={128}
                  value={password} onChange={(e) => setPassword(e.target.value)} disabled={!token} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="confirm_password">Confirm password</Label>
                <Input id="confirm_password" type="password" autoComplete="new-password" required minLength={8} maxLength={128}
                  value={confirm} onChange={(e) => setConfirm(e.target.value)} disabled={!token} />
              </div>
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <Button type="submit" className="w-full h-11" disabled={busy || !token}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Set password
              </Button>
              <p className="text-center text-sm">
                <Link to="/auth" className="text-primary hover:underline">Back to sign in</Link>
              </p>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
