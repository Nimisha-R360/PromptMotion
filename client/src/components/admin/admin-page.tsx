import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Boxes, Gauge, KeyRound, LayoutDashboard, Loader2, Lock, LogOut, Mail, RefreshCw, ShieldAlert, UserCog, Users, Workflow, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useSearchParam } from "@/hooks/use-search-param";
import { AdminError, adminApi, adminToken } from "@/lib/admin-api";
import type { AdminOverview, AiModel, ProviderKey } from "@backend/lib/admin/types";
import { OverviewTab } from "./overview";
import { LimitsTab } from "./limits";
import { ModelsTab } from "./models";
import { KeysTab } from "./keys";
import { UsersTab } from "./users";
import { AgentsTab } from "./agents";
import { AdminsTab, ChangePasswordForm, PASSWORD_RULE } from "./admins";
import { CreditLimitsPanel, creditLimitsReached } from "./credits";
import { timeAgo } from "./parts";

type Tab = "overview" | "users" | "limits" | "models" | "keys" | "agents" | "admins";
const TABS: { id: Tab; label: string; icon: LucideIcon; title: string; description: string }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard, title: "Overview", description: "What AI text, pictures and videos cost across the whole site." },
  { id: "users", label: "Users", icon: Users, title: "Users", description: "Token usage per user: today, this month and over time, and what it went to." },
  { id: "limits", label: "Limits", icon: Gauge, title: "Limits", description: "Cap the kie.ai credits and the AI text tokens used per day or per month." },
  { id: "models", label: "Models", icon: Boxes, title: "Models", description: "The language, image and video models the site offers, and their prices." },
  { id: "keys", label: "API keys", icon: KeyRound, title: "API keys", description: "Provider keys and the model the agents run on." },
  { id: "agents", label: "Agents", icon: Workflow, title: "Agents", description: "How the agents hand work to each other, and the model each one runs on. Edit an agent to give it its own model." },
  { id: "admins", label: "Admins", icon: UserCog, title: "Admins", description: "Who can sign in to this console, and your own password." },
];

type Gate = { state: "checking" } | { state: "ok"; email: string; canChangePassword: boolean } | { state: "change"; email: string } | { state: "login"; error?: string };

/**
 * The admin console (/admin): monitor model usage and spend, set token limits, manage the model catalog and the API
 * keys, all live (no deploy). Admins sign in with their email and password (a 12-hour session, kept in this tab).
 */
export function AdminPage({ onExit }: { onExit: () => void }) {
  const [gate, setGate] = useState<Gate>({ state: "checking" });
  /** ask the server whether this tab may use the admin API (state is set when it answers) */
  const verify = useCallback(
    () =>
      adminApi
        .session()
        .then((s) => setGate(s.mustChangePassword ? { state: "change", email: s.email } : { state: "ok", email: s.email, canChangePassword: s.canChangePassword }))
        .catch((e: AdminError) => {
          if (e.status === 401) {
            const expired = !!adminToken.get();
            adminToken.set("");
            setGate({ state: "login", error: expired ? "Your session ended. Sign in again." : undefined });
          } else setGate({ state: "login", error: e.message });
        }),
    [],
  );
  const signOut = useCallback(async () => {
    await adminApi.logout().catch(() => {});
    adminToken.set("");
    setGate({ state: "login" });
  }, []);
  useEffect(() => {
    document.title = "Admin console · Prompt Motion";
    void verify();
  }, [verify]);

  if (gate.state === "ok")
    return (
      <Console
        email={gate.email}
        canChangePassword={gate.canChangePassword}
        onExit={onExit}
        onSignOut={() => void signOut()}
        onExpired={() => {
          adminToken.set("");
          setGate({ state: "login", error: "Your session ended. Sign in again." });
        }}
      />
    );
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-6">
      <div className="w-full max-w-sm rounded-2xl border bg-card p-6 shadow-sm">
        <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Lock className="size-5" />
        </span>
        <h1 className="mt-4 text-lg font-semibold">{gate.state === "change" ? "Choose your own password" : "Sign in to the admin console"}</h1>
        {gate.state === "change" ? (
          <div className="mt-2 flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              You signed in as {gate.email} with a starting or temporary password. Choose your own before using the console. {PASSWORD_RULE}
            </p>
            <ChangePasswordForm submitLabel="Save and continue" onDone={() => void verify()} />
            <Button variant="ghost" size="sm" className="-ml-2 self-start" onClick={() => void signOut()}>
              <LogOut /> Sign out
            </Button>
          </div>
        ) : gate.state === "checking" ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Checking access…
          </p>
        ) : (
          <SignInForm error={gate.error} onSignedIn={() => void verify()} />
        )}
        <Button variant="ghost" size="sm" className="mt-4 -ml-2" onClick={onExit}>
          <ArrowLeft /> Back to the app
        </Button>
      </div>
    </div>
  );
}

function SignInForm({ error: initialError, onSignedIn }: { error?: string; onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const ready = !!email.trim() && !!password;
  return (
    <form
      className="mt-2 flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        setBusy(true);
        setError(undefined);
        try {
          const s = await adminApi.login(email.trim(), password);
          adminToken.set(s.token);
          onSignedIn();
        } catch (err) {
          setError((err as Error).message);
          setPassword("");
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-sm text-muted-foreground">Use your admin email and password.</p>
      <div className="relative">
        <Mail className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="email" autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" aria-label="Email" className="pl-8" />
      </div>
      <div className="relative">
        <Lock className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          aria-label="Password"
          aria-invalid={!!error}
          className="pl-8"
        />
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={!ready || busy}>
        {busy && <Loader2 className="animate-spin" />} {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

function Console({ email, canChangePassword, onExit, onSignOut, onExpired }: { email: string; canChangePassword: boolean; onExit: () => void; onSignOut: () => void; onExpired: () => void }) {
  const [tabParam, setTabParam] = useSearchParam("tab");
  const tab: Tab = TABS.some((t) => t.id === tabParam) ? (tabParam as Tab) : "overview";
  const setTab = (t: Tab) => setTabParam(t === "overview" ? null : t, { push: true });
  const [days, setDays] = useState(30);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [models, setModels] = useState<AiModel[] | null>(null);
  const [keys, setKeys] = useState<ProviderKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [, tick] = useState(0);

  /** fetch everything (state is set when the answers arrive) */
  const fetchAll = useCallback(
    (d: number) =>
      Promise.all([adminApi.overview(d), adminApi.models(), adminApi.keys()])
        .then(([o, m, k]) => {
          setOverview(o);
          setModels(m);
          setKeys(k);
          setError(null);
          setLoadedAt(Date.now());
        })
        .catch((e: AdminError) => (e.status === 401 || e.code === "password_change_required" ? onExpired() : setError(e.message)))
        .finally(() => setRefreshing(false)),
    [onExpired],
  );
  const load = useCallback(() => {
    setRefreshing(true);
    return fetchAll(days);
  }, [fetchAll, days]);
  useEffect(() => {
    void fetchAll(days);
  }, [fetchAll, days]);
  // live numbers: the overview refreshes every 30 s while it is shown (and the "updated" label ticks)
  useEffect(() => {
    const t = setInterval(() => {
      tick((n) => n + 1);
      if ((tab === "overview" || tab === "users") && document.visibilityState === "visible") void load();
    }, 30_000);
    return () => clearInterval(t);
  }, [tab, load]);

  const info = TABS.find((t) => t.id === tab)!;
  const reached = (overview?.limits.filter((l) => l.enabled && l.used >= l.maxTokens).length ?? 0) + (overview ? creditLimitsReached(overview.credits) : 0);
  const usedModels = overview ? [...new Set(overview.byModel.map((m) => m.model))] : [];

  return (
    <div className="flex h-dvh bg-background">
      <aside className="hidden w-60 shrink-0 flex-col border-r bg-sidebar md:flex">
        <div className="flex h-14 items-center gap-2.5 px-4">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <ShieldAlert className="size-4" />
          </span>
          <span className="flex flex-col leading-tight">
            <span className="text-sm font-semibold">Admin console</span>
            <span className="text-[11px] text-muted-foreground">Prompt Motion</span>
          </span>
        </div>
        <nav aria-label="Admin" className="flex flex-col gap-0.5 px-2.5 pt-2">
          {TABS.map((t) => (
            <NavButton key={t.id} item={t} active={tab === t.id} onClick={() => setTab(t.id)} badge={t.id === "limits" && reached ? reached : undefined} />
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-0.5 border-t p-2.5">
          <button onClick={onExit} className="flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground">
            <ArrowLeft className="size-4" /> Back to the app
          </button>
          <p className="truncate px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground" title={email}>
            Signed in as <span className="text-foreground">{email}</span>
          </p>
          <button onClick={onSignOut} className="flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground">
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 overflow-y-auto">
        {/* mobile: tabs across the top */}
        <div className="flex gap-1 overflow-x-auto border-b px-3 py-2 md:hidden [scrollbar-width:none]">
          <Button variant="ghost" size="icon" className="size-8 shrink-0" onClick={onExit} aria-label="Back to the app">
            <ArrowLeft />
          </Button>
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={cn("shrink-0 rounded-lg px-3 py-1.5 text-sm", tab === t.id ? "bg-accent font-medium" : "text-muted-foreground")}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8">
          <header className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-[26px] leading-tight font-medium">{info.title}</h1>
              <p className="mt-1 text-sm text-muted-foreground">{info.description}</p>
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {loadedAt && <span aria-live="polite">Updated {timeAgo(new Date(loadedAt).toISOString())}</span>}
              <Button variant="outline" size="sm" onClick={() => void load()} disabled={refreshing}>
                <RefreshCw className={cn(refreshing && "animate-spin")} /> Refresh
              </Button>
            </div>
          </header>

          {error && !overview ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-14 text-center">
              <p className="text-sm text-muted-foreground">{error}</p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                Try again
              </Button>
            </div>
          ) : !overview || !models || !keys ? (
            <SkeletonGrid />
          ) : tab === "overview" ? (
            <OverviewTab
              data={overview}
              days={days}
              onDays={(d) => {
                setDays(d);
              }}
              onOpenLimits={() => setTab("limits")}
            />
          ) : tab === "users" ? (
            <UsersTab refreshKey={loadedAt} />
          ) : tab === "limits" ? (
            <div className="flex flex-col gap-8">
              <CreditLimitsPanel status={overview.credits} onSaved={() => void load()} />
              <section className="flex flex-col gap-3" aria-label="AI text tokens">
                <h2 className="text-base font-medium">AI text tokens</h2>
                <LimitsTab limits={overview.limits} models={models} usedModels={usedModels} onChange={() => void load()} />
              </section>
            </div>
          ) : tab === "agents" ? (
            <AgentsTab refreshKey={loadedAt} />
          ) : tab === "admins" ? (
            <AdminsTab me={email} canChangePassword={canChangePassword} onExpired={onExpired} />
          ) : tab === "models" ? (
            <ModelsTab models={models} agent={overview.agent} onChange={() => void load()} />
          ) : (
            <KeysTab keys={keys} models={models} agent={overview.agent} onChange={() => void load()} />
          )}
        </div>
      </main>
    </div>
  );
}

function NavButton({ item, active, onClick, badge }: { item: (typeof TABS)[number]; active: boolean; onClick: () => void; badge?: number }) {
  const Icon = item.icon;
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <span aria-hidden className={cn("absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-full bg-primary transition-all duration-300", active ? "opacity-100" : "scale-y-0 opacity-0")} />
      <Icon className={cn("size-4 shrink-0", active && "text-primary")} />
      {item.label}
      {badge ? (
        <span className="ml-auto rounded-full bg-red-500 px-1.5 text-[10px] leading-4 font-medium text-white" title={`${badge} limit${badge > 1 ? "s" : ""} reached`}>
          {badge}
        </span>
      ) : null}
    </button>
  );
}

function SkeletonGrid() {
  return (
    <div className="flex flex-col gap-5" aria-busy="true" aria-label="Loading">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-24 animate-pulse rounded-xl border bg-muted/40" />
        ))}
      </div>
      <div className="h-72 animate-pulse rounded-xl border bg-muted/40" />
    </div>
  );
}
