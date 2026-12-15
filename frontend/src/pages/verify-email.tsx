import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";

import { authApi } from "@/api/auth";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageTitle } from "@/components/page-title";
import logoImg from "@/assets/logo.png";

type State = "working" | "done" | "error";

/** Public page behind the "Verify email" link sent at email/password signup. */
export default function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get("token");
  const [state, setState] = useState<State>(token ? "working" : "error");
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true; // tokens are single-use: don't fire twice under StrictMode
    authApi
      .verifyEmail(token)
      .then(() => setState("done"))
      .catch(() => setState("error"));
  }, [token]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <PageTitle title="Verify Email" />
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <img src={logoImg} alt="JobForge" className="mx-auto h-12 w-12" />
          <CardTitle className="mt-2">Email verification</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-center">
          {state === "working" && (
            <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Verifying...
            </p>
          )}
          {state === "done" && (
            <>
              <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-500" />
              <p className="text-sm">Your email is verified. Thanks!</p>
            </>
          )}
          {state === "error" && (
            <>
              <AlertTriangle className="mx-auto h-8 w-8 text-amber-500" />
              <p className="text-sm">This link is invalid, already used, or expired.</p>
            </>
          )}
          <Link to="/jobs" className="text-sm text-primary hover:underline">Continue to JobForge</Link>
        </CardContent>
      </Card>
    </div>
  );
}
