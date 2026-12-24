import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { CompanyLogo } from "@/components/company-logo";
import { companyFromUrl } from "@/lib/company";

/** `url` is set only when the suggestion came from a pasted link, so the caller can keep it as the job URL. */
export type CompanySuggestion = { name: string; domain: string; logo?: string; url?: string };

/** Free Clearbit autocomplete – no key required. Small or new companies are often missing. */
async function fetchClearbit(q: string): Promise<CompanySuggestion[]> {
  try {
    const r = await fetch(`https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(q)}`);
    if (!r.ok) return [];
    const arr = (await r.json()) as CompanySuggestion[];
    return Array.isArray(arr) ? arr.slice(0, 6) : [];
  } catch {
    return [];
  }
}

const WIKIDATA = "https://www.wikidata.org/w/api.php";

/** Wikidata: companies Clearbit misses (many Indian and European employers), with their official
 *  website (P856) so the logo comes from the real domain. Entries without a website are dropped. */
async function fetchWikidata(q: string): Promise<CompanySuggestion[]> {
  try {
    const search = await fetch(
      `${WIKIDATA}?action=wbsearchentities&search=${encodeURIComponent(q)}&language=en&uselang=en&type=item&limit=3&format=json&origin=*`,
    );
    if (!search.ok) return [];
    const hits = ((await search.json())?.search ?? []) as { id: string; label?: string }[];
    const rows = await Promise.all(
      hits.slice(0, 3).map(async (h) => {
        try {
          const r = await fetch(`${WIKIDATA}?action=wbgetclaims&entity=${h.id}&property=P856&format=json&origin=*`);
          const site = (await r.json())?.claims?.P856?.[0]?.mainsnak?.datavalue?.value;
          const domain = typeof site === "string" ? new URL(site).hostname.replace(/^www\./, "").toLowerCase() : "";
          return domain && h.label ? { name: h.label, domain } : null;
        } catch {
          return null;
        }
      }),
    );
    return rows.filter((x): x is CompanySuggestion => x !== null);
  } catch {
    return [];
  }
}

const cache = new Map<string, CompanySuggestion[]>();

/** Clearbit first; Wikidata only when Clearbit has no exact name match (it rate-limits bursts,
 *  so it isn't asked on every keystroke). One row per domain, answers cached per query. */
async function fetchSuggestions(q: string): Promise<CompanySuggestion[]> {
  if (!q || q.length < 2) return [];
  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const cb = await fetchClearbit(q);
  const exact = cb.some((s) => s.name.toLowerCase() === key);
  const wd = exact || q.length < 3 ? [] : await fetchWikidata(q);
  const seen = new Set<string>();
  const out: CompanySuggestion[] = [];
  for (const s of [...cb, ...wd]) {
    const k = (s.domain || s.name).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  const result = out.slice(0, 8);
  if (cache.size > 200) cache.clear();
  cache.set(key, result);
  return result;
}

export function CompanyAutocomplete({
  value,
  onChange,
  onPick,
  placeholder,
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  onPick?: (s: CompanySuggestion) => void;
  placeholder?: string;
  required?: boolean;
}) {
  const [items, setItems] = useState<CompanySuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const lastQuery = useRef("");
  const picked = useRef<string | null>(null);

  function pick(s: CompanySuggestion) {
    picked.current = s.name;
    onChange(s.name);
    onPick?.(s);
    setOpen(false);
  }

  useEffect(() => {
    const q = value.trim();
    lastQuery.current = q;
    if (picked.current !== null && picked.current === value) { setOpen(false); return; }
    picked.current = null;
    if (q.length < 2) { setItems([]); setOpen(false); return; }
    // A typed or pasted domain/URL ("solumn.ai", "https://solumn.ai/careers") is answered locally:
    // the directory doesn't know every company, but the link always does.
    const fromUrl = companyFromUrl(q);
    if (fromUrl) { setItems([fromUrl]); setOpen(true); return; }
    const t = setTimeout(async () => {
      setLoading(true);
      const res = await fetchSuggestions(q);
      if (lastQuery.current === q) { setItems(res); setOpen(true); }
      setLoading(false);
    }, 250);
    return () => clearTimeout(t);
  }, [value]);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const typed = value.trim();
  const fromUrl = items.length === 1 && items[0].url !== undefined;
  const exact = items.some((s) => s.name.toLowerCase() === typed.toLowerCase());

  return (
    <div ref={wrapRef} className="relative">
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          // Pasting a company or careers link fills the name straight away.
          const s = companyFromUrl(e.clipboardData.getData("text"));
          if (s) { e.preventDefault(); pick(s); }
        }}
        onBlur={() => {
          // Never leave a raw URL in the company field.
          const s = companyFromUrl(value);
          if (s) pick(s);
        }}
        onFocus={() => typed.length >= 2 && setOpen(true)}
        placeholder={placeholder}
        required={required}
        autoComplete="off"
      />
      {open && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-72 overflow-auto rounded-md border bg-popover shadow-lg">
          {loading && <div className="px-3 py-2 text-xs text-muted-foreground">Searching…</div>}
          {items.map((s) => (
            <button
              type="button"
              key={`${s.name}-${s.domain}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(s)}
              className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground"
            >
              <span className="flex min-w-0 items-center gap-2">
                <CompanyLogo company={s.name} domain={s.domain} size={22} />
                <span className="truncate font-medium">{s.name}</span>
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{s.domain}</span>
            </button>
          ))}
          {!loading && !fromUrl && !exact && typed.length >= 2 && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpen(false)}
              className="w-full border-t px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent"
            >
              Use “<span className="font-medium text-foreground">{typed}</span>” as typed
              <span className="block">Not listed? Paste the company's website (e.g. solumn.ai) to pick up its logo.</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
