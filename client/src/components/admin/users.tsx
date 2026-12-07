import { Fragment, useEffect, useMemo, useState } from "react";
import { ArrowDown, ChevronRight, Search, UserRound, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { PURPOSE_LABEL } from "@/lib/usage-format";
import { adminApi } from "@/lib/admin-api";
import type { AdminUser, AdminUsers } from "@backend/lib/admin/types";
import type { UsagePurpose } from "@backend/lib/usage-types";
import { fmtCost, fmtExact, fmtNum, Panel, StatTile, timeAgo } from "./parts";

const RANGES = [7, 30, 90] as const;
type SortKey = "tokens" | "today" | "month" | "cost" | "generations" | "active";
const SORTS: { id: SortKey; label: string; value: (u: AdminUser) => number }[] = [
  { id: "tokens", label: "Tokens", value: (u) => u.range.tokens },
  { id: "today", label: "Today", value: (u) => u.today.tokens },
  { id: "month", label: "This month", value: (u) => u.month.tokens },
  { id: "cost", label: "Cost", value: (u) => u.range.costUsd },
  { id: "generations", label: "Images & videos", value: (u) => u.range.generations },
  { id: "active", label: "Last active", value: (u) => (u.lastActiveAt ? new Date(u.lastActiveAt).getTime() : 0) },
];

const fmtCredits = (n: number) => n.toLocaleString("en", { maximumFractionDigits: 2 });
/** "1 call" · "3 calls" */
const count = (n: number, word: string) => `${fmtExact(n)} ${word}${n === 1 ? "" : "s"}`;

/** Users: each account's token usage (and Kie.ai generations), today, this month and over a range. */
export function UsersTab({ refreshKey }: { refreshKey: number | null }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<AdminUsers | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("tokens");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    adminApi
      .users(days)
      .then((d) => alive && setData(d))
      .catch((e: Error) => alive && toast.error(e.message));
    return () => {
      alive = false;
    };
  }, [days, refreshKey]);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const by = SORTS.find((s) => s.id === sort)!.value;
    return data.users.filter((u) => !q || `${u.name} ${u.email}`.toLowerCase().includes(q)).sort((a, b) => by(b) - by(a));
  }, [data, query, sort]);

  if (!data) return <div className="h-72 animate-pulse rounded-xl border bg-muted/40" aria-busy="true" aria-label="Loading users" />;

  const totalTokens = data.users.reduce((s, u) => s + u.range.tokens, 0) + data.unattributed.tokens;
  const activeToday = data.users.filter((u) => u.today.calls + u.today.generations > 0).length;
  const top = [...data.users].sort((a, b) => b.range.tokens - a.range.tokens)[0];
  const maxTokens = Math.max(1, ...data.users.map((u) => u.range.tokens));

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Users" value={fmtExact(data.users.length)} hint={count(data.users.reduce((s, u) => s + u.projects, 0), "project")} />
        <StatTile label="Active today" value={fmtExact(activeToday)} hint="made a model call or a generation" />
        <StatTile label={`Tokens, last ${days} days`} value={fmtNum(totalTokens)} hint={data.unattributed.tokens ? `${fmtNum(data.unattributed.tokens)} not linked to a user` : "all linked to a user"} />
        <StatTile label="Top user" value={top && top.range.tokens > 0 ? fmtNum(top.range.tokens) : "–"} hint={top && top.range.tokens > 0 ? top.name : "no usage yet"} />
      </div>

      <Panel
        title="Usage per user"
        description="Tokens are counted for the user who owns the project the call was made for. Click a user to see what their tokens went to."
        action={
          <div role="radiogroup" aria-label="Range" className="flex rounded-lg bg-muted p-0.5 text-xs">
            {RANGES.map((r) => (
              <button
                key={r}
                role="radio"
                aria-checked={days === r}
                onClick={() => setDays(r)}
                className={cn("rounded-md px-2.5 py-1 transition-colors", days === r ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {r} days
              </button>
            ))}
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search users" placeholder="Search by name or email" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 pl-8" />
            {query && (
              <button aria-label="Clear search" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                <X className="size-4" />
              </button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
            <ArrowDown className="size-3.5" aria-hidden /> Sort by
            <select
              aria-label="Sort users by"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              className="h-8 rounded-md border bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {!data.users.length ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <Users className="size-6 text-muted-foreground" />
            <p className="text-sm font-medium">No users yet</p>
            <p className="text-sm text-muted-foreground">Accounts appear here when people sign up.</p>
          </div>
        ) : !rows.length ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No users match “{query}”.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2 font-normal">User</th>
                  <th className="px-4 py-2 font-normal">Tokens · last {days} days</th>
                  <th className="px-4 py-2 text-right font-normal">Today</th>
                  <th className="px-4 py-2 text-right font-normal">This month</th>
                  <th className="px-4 py-2 text-right font-normal">Cost</th>
                  <th className="px-4 py-2 text-right font-normal">Images & videos</th>
                  <th className="px-4 py-2 text-right font-normal">Last active</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => {
                  const expanded = open === u.id;
                  return (
                    <Fragment key={u.id}>
                      <tr
                        className={cn("cursor-pointer border-b hover:bg-muted/40", expanded && "bg-muted/30")}
                        onClick={() => setOpen(expanded ? null : u.id)}
                        aria-expanded={expanded}
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2.5">
                            <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")} aria-hidden />
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                              <UserRound className="size-4" />
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate font-medium">{u.name}</span>
                              <span className="block truncate text-xs text-muted-foreground">{u.email}</span>
                            </span>
                          </div>
                        </td>
                        <td className="min-w-48 px-4 py-2.5">
                          <div className="flex flex-col gap-1">
                            <span className="text-xs tabular-nums">
                              <span className="font-medium">{fmtNum(u.range.tokens)}</span>
                              <span className="text-muted-foreground"> · {count(u.range.calls, "call")}</span>
                            </span>
                            <div className="h-1.5 w-full rounded-full bg-muted">
                              <div className="h-full rounded-full bg-primary/80" style={{ width: `${u.range.tokens ? Math.max(1, (u.range.tokens / maxTokens) * 100) : 0}%` }} />
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{fmtNum(u.today.tokens)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{fmtNum(u.month.tokens)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{fmtCost(u.range.costUsd)}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">
                          {fmtExact(u.range.generations)}
                          {u.range.credits > 0 && <span className="block text-xs text-muted-foreground">{fmtCredits(u.range.credits)} credits</span>}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap text-muted-foreground" title={u.lastActiveAt ? new Date(u.lastActiveAt).toLocaleString() : undefined}>
                          {u.lastActiveAt ? timeAgo(u.lastActiveAt) : "never"}
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="border-b bg-muted/20">
                          <td colSpan={7} className="px-4 py-3">
                            <UserDetail user={u} days={days} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data.unattributed.calls + data.unattributed.generations > 0 && (
          <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
            Not linked to a user: {fmtNum(data.unattributed.tokens)} tokens in {fmtExact(data.unattributed.calls)} calls
            {data.unattributed.generations ? ` and ${fmtExact(data.unattributed.generations)} generations` : ""} ({fmtCost(data.unattributed.costUsd)}). These are projects made before
            accounts moved to the server; they link to their owner when that person signs in on the browser that made them.
          </p>
        )}
      </Panel>
    </div>
  );
}

function UserDetail({ user, days }: { user: AdminUser; days: number }) {
  const total = user.byPurpose.reduce((s, p) => s + p.tokens, 0) || 1;
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_1.4fr]">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
        <dt className="text-muted-foreground">Joined</dt>
        <dd>{new Date(user.createdAt).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" })}</dd>
        <dt className="text-muted-foreground">Last sign-in</dt>
        <dd>{user.lastLoginAt ? timeAgo(user.lastLoginAt) : "never"}</dd>
        <dt className="text-muted-foreground">Projects</dt>
        <dd className="tabular-nums">{fmtExact(user.projects)}</dd>
        <dt className="text-muted-foreground">Tokens in / out</dt>
        <dd className="tabular-nums">
          {fmtNum(user.range.input)} / {fmtNum(user.range.output)}
        </dd>
        <dt className="text-muted-foreground">Kie.ai credits</dt>
        <dd className="tabular-nums">{fmtCredits(user.range.credits)}</dd>
      </dl>
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">What the tokens went to · last {days} days</p>
        {user.byPurpose.length ? (
          user.byPurpose.map((p) => (
            <div key={p.purpose} className="flex flex-col gap-1">
              <div className="flex justify-between gap-3 text-xs">
                <span>{PURPOSE_LABEL[p.purpose as UsagePurpose] ?? p.purpose}</span>
                <span className="text-muted-foreground tabular-nums">
                  <span className="font-medium text-foreground">{fmtNum(p.tokens)}</span> · {count(p.calls, "call")}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary/80" style={{ width: `${Math.max(1, (p.tokens / total) * 100)}%` }} />
              </div>
            </div>
          ))
        ) : (
          <p className="text-xs text-muted-foreground">No model calls in this period.</p>
        )}
      </div>
    </div>
  );
}
