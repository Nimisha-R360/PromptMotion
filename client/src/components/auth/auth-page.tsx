import { useRef, useState } from "react";
import { AlertCircle, ArrowLeft, ArrowRight, Clapperboard, Eye, EyeOff, Loader2, Lock, Mail, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AuthError, EMAIL_RE, MIN_PASSWORD, ROUTES, signIn, signUp } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { AmbientGlow, useAmbientGlow, useEntrance } from "./motion";

export type Mode = "signin" | "signup";

/** Sign in / create account (dummy, browser-only — SSO replaces this later; see lib/auth.ts). */
export function AuthPage({ mode, onModeChange }: { mode: Mode; onModeChange: (mode: Mode) => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useAmbientGlow(rootRef);
  useEntrance(rootRef);
  useEntrance(formRef, [mode]);

  const signup = mode === "signup";
  const emailOk = EMAIL_RE.test(email.trim());
  const passwordOk = password.length >= MIN_PASSWORD || !signup;
  const nameOk = !signup || !!name.trim();
  const fieldError = touched ? (!nameOk ? "name" : !emailOk ? "email" : !passwordOk || !password ? "password" : null) : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (!nameOk || !emailOk || !password || !passwordOk) return;
    setBusy(true);
    try {
      if (signup) await signUp(name, email, password);
      else await signIn(email, password);
    } catch (err) {
      setError(err instanceof AuthError ? err.message : "Something went wrong. Try again.");
      setBusy(false);
    }
  };

  const switchMode = (m: Mode) => {
    onModeChange(m);
    setError(null);
    setTouched(false);
  };

  return (
    <div ref={rootRef} className="relative isolate flex h-dvh flex-col items-center justify-center overflow-y-auto px-4 py-10">
      <AmbientGlow />

      <a
        href={ROUTES.landing}
        className="absolute top-4 left-4 flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:top-5 sm:left-6"
      >
        <ArrowLeft className="size-3.5" /> Back to site
      </a>

      <div data-enter className="mb-7 flex items-center gap-2.5 opacity-0">
        <span className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-lg shadow-primary/30">
          <Clapperboard className="size-5" />
        </span>
        <span className="text-lg font-semibold tracking-tight">Prompt Motion</span>
      </div>

      <Card data-enter className="w-full max-w-[400px] border-border/60 bg-card/80 opacity-0 shadow-2xl shadow-black/20 backdrop-blur-xl">
        <CardHeader className="gap-1.5 text-center">
          <CardTitle className="text-xl">{signup ? "Create your account" : "Welcome back"}</CardTitle>
          <CardDescription>{signup ? "Start turning ideas into animated videos." : "Sign in to continue to your studio."}</CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-5">
          <Tabs value={mode} onValueChange={(v) => switchMode(v as Mode)}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="signin">Sign in</TabsTrigger>
              <TabsTrigger value="signup">Sign up</TabsTrigger>
            </TabsList>
          </Tabs>

          <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
            {signup && (
              <Field data-enter id="auth-name" label="Name" icon={User} invalid={fieldError === "name"} hint={fieldError === "name" ? "Enter your name." : undefined}>
                <Input id="auth-name" autoComplete="name" placeholder="Ada Lovelace" value={name} onChange={(e) => setName(e.target.value)} className="pl-9" autoFocus aria-invalid={fieldError === "name"} />
              </Field>
            )}
            <Field data-enter id="auth-email" label="Email" icon={Mail} invalid={fieldError === "email"} hint={fieldError === "email" ? "Enter a valid email address." : undefined}>
              <Input
                id="auth-email"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="pl-9"
                autoFocus={!signup}
                aria-invalid={fieldError === "email"}
              />
            </Field>
            <Field
              data-enter
              id="auth-password"
              label="Password"
              icon={Lock}
              invalid={fieldError === "password"}
              hint={fieldError === "password" ? (password ? `Use at least ${MIN_PASSWORD} characters.` : "Enter your password.") : signup ? `At least ${MIN_PASSWORD} characters.` : undefined}
            >
              <Input
                id="auth-password"
                type={showPassword ? "text" : "password"}
                autoComplete={signup ? "new-password" : "current-password"}
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="pr-10 pl-9"
                aria-invalid={fieldError === "password"}
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute top-1/2 right-1.5 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </Field>

            {error && (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                <AlertCircle className="mt-px size-3.5 shrink-0" /> {error}
              </p>
            )}

            <Button data-enter type="submit" disabled={busy} className="group mt-1 h-10 w-full">
              {busy ? <Loader2 className="animate-spin" /> : null}
              {signup ? "Create account" : "Sign in"}
              {!busy && <ArrowRight className="transition-transform group-hover:translate-x-0.5" />}
            </Button>
          </form>
        </CardContent>

        <CardFooter className="justify-center">
          <p className="text-xs text-muted-foreground">
            {signup ? "Already have an account?" : "New to Prompt Motion?"}{" "}
            <button type="button" onClick={() => switchMode(signup ? "signin" : "signup")} className="font-medium text-primary hover:underline focus-visible:underline focus-visible:outline-none">
              {signup ? "Sign in" : "Create one"}
            </button>
          </p>
        </CardFooter>
      </Card>

      <p data-enter className="mt-6 max-w-[400px] text-center text-[11px] text-muted-foreground/70 opacity-0">
        Demo sign-in: accounts are kept in this browser only. Single sign-on is coming.
      </p>
    </div>
  );
}

function Field({
  id,
  label,
  icon: Icon,
  hint,
  invalid,
  children,
  ...rest
}: {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  hint?: string;
  invalid?: boolean;
  children: React.ReactNode;
  "data-enter"?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5" {...rest}>
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      <div className="relative">
        <Icon className={cn("pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2", invalid ? "text-destructive" : "text-muted-foreground")} />
        {children}
      </div>
      {hint && <p className={cn("text-[11px]", invalid ? "text-destructive" : "text-muted-foreground")}>{hint}</p>}
    </div>
  );
}
