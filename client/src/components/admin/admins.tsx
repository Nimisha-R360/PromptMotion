import { useCallback, useEffect, useState } from "react";
import { Dices, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { AdminError, adminApi } from "@/lib/admin-api";
import { MIN_ADMIN_PASSWORD, type AdminAccount } from "@backend/lib/admin/types";
import { Panel, timeAgo } from "./parts";

export const PASSWORD_RULE = `At least ${MIN_ADMIN_PASSWORD} characters, with letters and numbers or symbols.`;

/** why a new password won't be accepted (the server checks the same); null when it will */
function passwordProblem(p: string): string | null {
  if (p.length < MIN_ADMIN_PASSWORD) return `Use at least ${MIN_ADMIN_PASSWORD} characters.`;
  if (!/[a-z]/i.test(p) || !/[^a-z]/i.test(p)) return "Mix letters with numbers or symbols.";
  return null;
}

/** a random temporary password: 14 letters and digits, without look-alikes (0/O, 1/l/I) */
function makePassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  const p = Array.from(bytes, (b) => chars[b % chars.length]).join("");
  return /\d/.test(p) ? p : `${p.slice(0, 13)}7`;
}

/** Change your own password: the current one, then the new one twice. Used by the first sign-in and the Admins tab. */
export function ChangePasswordForm({ onDone, submitLabel = "Change password" }: { onDone: () => void; submitLabel?: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = next ? passwordProblem(next) : null;
  const mismatch = !!again && again !== next;
  const ready = !!current && !!next && !problem && again === next;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        setBusy(true);
        setError(null);
        try {
          await adminApi.changePassword(current, next);
          setCurrent("");
          setNext("");
          setAgain("");
          toast.success("Password changed. Your other sessions were signed out.");
          onDone();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} placeholder="Current password" aria-label="Current password" />
      <div className="flex flex-col gap-1">
        <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} placeholder="New password" aria-label="New password" aria-invalid={!!problem} />
        <span className={problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{problem ?? PASSWORD_RULE}</span>
      </div>
      <div className="flex flex-col gap-1">
        <Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} placeholder="New password again" aria-label="New password again" aria-invalid={mismatch} />
        {mismatch && <span className="text-xs text-destructive">The two new passwords are different.</span>}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={!ready || busy} className="self-start">
        {busy && <Loader2 className="animate-spin" />} {submitLabel}
      </Button>
    </form>
  );
}

/** Admins: who can sign in to the console, adding and removing them, and your own password. */
export function AdminsTab({ me, canChangePassword, onExpired }: { me: string; canChangePassword: boolean; onExpired: () => void }) {
  const [admins, setAdmins] = useState<AdminAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AdminAccount | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    () =>
      adminApi
        .admins()
        .then((a) => {
          setAdmins(a);
          setError(null);
        })
        .catch((e: AdminError) => (e.status === 401 ? onExpired() : setError(e.message))),
    [onExpired],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const remove = async () => {
    const a = removing;
    setRemoving(null);
    if (!a) return;
    setBusy(a.id);
    try {
      setAdmins(await adminApi.removeAdmin(a.id));
      toast.success(`${a.email} can no longer sign in to the console`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <Panel title="Admins" description="Everyone here can sign in to this console and change keys, models and limits.">
        {error ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">{error}</p>
        ) : !admins ? (
          <p className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : (
          <ul className="flex flex-col">
            {admins.map((a) => {
              const isMe = a.email === me;
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3 last:border-0">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span className="truncate">{a.email}</span>
                      {isMe && <Badge variant="secondary">You</Badge>}
                      {a.mustChangePassword && <Badge variant="outline">Hasn&apos;t chosen a password yet</Badge>}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      Added {timeAgo(a.createdAt)} · {a.lastLoginAt ? `last signed in ${timeAgo(a.lastLoginAt)}` : "never signed in"}
                    </span>
                  </span>
                  {!isMe && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:text-destructive"
                      onClick={() => setRemoving(a)}
                      disabled={busy === a.id || admins.length <= 1}
                      aria-label={`Remove ${a.email}`}
                    >
                      {busy === a.id ? <Loader2 className="animate-spin" /> : <Trash2 />} Remove
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <AddAdmin onAdded={setAdmins} />
        <Panel title="Your password" description={canChangePassword ? "Changing it signs you out everywhere else." : "You signed in with the server token, which has no password."}>
          <div className="p-4">
            {canChangePassword ? (
              <ChangePasswordForm onDone={() => void load()} />
            ) : (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <KeyRound className="size-4" /> Sign in with an admin email to change a password.
              </p>
            )}
          </div>
        </Panel>
      </div>

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this admin?</AlertDialogTitle>
            <AlertDialogDescription>{removing?.email} will be signed out and can no longer use the admin console. You can add them again later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void remove()}>
              Remove admin
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Add an admin with a temporary password, given to them by hand; they choose their own when they first sign in. */
function AddAdmin({ onAdded }: { onAdded: (a: AdminAccount[]) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const problem = password ? passwordProblem(password) : null;
  const ready = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && !!password && !problem;
  return (
    <Panel title="Add an admin" description="Give them the temporary password yourself. They must choose their own the first time they sign in.">
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ready) return;
          setBusy(true);
          try {
            onAdded(await adminApi.addAdmin(email.trim(), password));
            toast.success(`${email.trim()} added. Send them the temporary password.`);
            setEmail("");
            setPassword("");
          } catch (err) {
            toast.error((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Their email" aria-label="Their email" />
        <div className="flex flex-col gap-1">
          <div className="flex gap-2">
            <Input
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Temporary password"
              aria-label="Temporary password"
              aria-invalid={!!problem}
              className="font-mono"
            />
            <Button type="button" variant="outline" onClick={() => setPassword(makePassword())} title="Make a random password">
              <Dices /> Make one
            </Button>
          </div>
          <span className={problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{problem ?? PASSWORD_RULE}</span>
        </div>
        <Button type="submit" disabled={!ready || busy} className="self-start">
          {busy ? <Loader2 className="animate-spin" /> : <Plus />} Add admin
        </Button>
      </form>
    </Panel>
  );
}
