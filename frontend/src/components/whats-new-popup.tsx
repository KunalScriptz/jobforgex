import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CircleCheck, Sparkles, Wrench } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LATEST_RELEASE, type ReleaseItemType } from "@/lib/releases";

const SEEN_KEY = "jobforge_seen_release";
// Set by OnboardingGuide once a user has been welcomed; see components/onboarding-guide.tsx.
const ONBOARDED_KEY = "jobforge_onboarding_v1";
const GUIDE_PENDING_KEY = "jobforge_guide_pending";

const TYPE_META: Record<ReleaseItemType, { label: string; badge: string; icon: React.ReactNode }> = {
  feature: { label: "New", badge: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400", icon: <Sparkles className="h-3 w-3" /> },
  improvement: { label: "Improved", badge: "bg-sky-500/15 text-sky-600 dark:text-sky-400", icon: <Wrench className="h-3 w-3" /> },
  fix: { label: "Fixed", badge: "bg-amber-500/15 text-amber-600 dark:text-amber-400", icon: <CircleCheck className="h-3 w-3" /> },
};

/** Shows the latest release once per browser. Brand-new users get the welcome guide instead,
 *  and the release is marked as seen for them, since nothing changed from their point of view. */
export function WhatsNewPopup() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    try {
      if (localStorage.getItem(SEEN_KEY) === LATEST_RELEASE.id) return;
      const newUser = !localStorage.getItem(ONBOARDED_KEY) || sessionStorage.getItem(GUIDE_PENDING_KEY) === "1";
      if (newUser) {
        localStorage.setItem(SEEN_KEY, LATEST_RELEASE.id);
        return;
      }
      setOpen(true);
    } catch {
      /* storage blocked: skip the popup */
    }
  }, []);

  function dismiss() {
    try { localStorage.setItem(SEEN_KEY, LATEST_RELEASE.id); } catch { /* ignore */ }
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (v ? setOpen(true) : dismiss())}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-emerald-500" /> What's new in JobForge
          </DialogTitle>
          <DialogDescription>Update of {LATEST_RELEASE.date}</DialogDescription>
        </DialogHeader>
        <ul className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
          {LATEST_RELEASE.items.map((item) => {
            const meta = TYPE_META[item.type];
            return (
              <li key={item.title} className="flex gap-3">
                <span className={`mt-0.5 inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium ${meta.badge}`}>
                  {meta.icon}
                  {meta.label}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium">{item.title}</div>
                  <p className="text-xs text-muted-foreground">{item.description}</p>
                </div>
              </li>
            );
          })}
        </ul>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => { dismiss(); navigate("/whats-new"); }}>
            See all updates
          </Button>
          <Button onClick={dismiss}>Got it</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
