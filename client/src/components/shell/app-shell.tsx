import { useState } from "react";
import { useTheme } from "next-themes";
import { Box, Clapperboard, Film, House, LayoutGrid, LogOut, Menu, Moon, MoreVertical, ShieldCheck, Sun, Trash2, UsersRound, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import type { Session } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { HomeRail, type HomeRailActions } from "./home-rail";

/** films: one AI picture set or AI video, open (it belongs to Home: AI work is listed on Home and the Videos page) */
export type ShellPage = "home" | "videos" | "library" | "studio" | "bin" | "characters" | "films" | "studio3d";

const NAV: { id: ShellPage; label: string; icon: LucideIcon; hint: string }[] = [
  { id: "home", label: "Home", icon: House, hint: "Overview" },
  { id: "videos", label: "Videos", icon: Film, hint: "Your videos" },
  { id: "library", label: "Library", icon: LayoutGrid, hint: "Components, code & previews" },
  { id: "characters", label: "Characters", icon: UsersRound, hint: "Reusable characters for your videos" },
  { id: "studio", label: "Video studio", icon: Clapperboard, hint: "Create with the AI director" },
  { id: "studio3d", label: "3D Studio", icon: Box, hint: "Build 3D scenes with the 3D agent" },
  { id: "bin", label: "Bin", icon: Trash2, hint: "Deleted videos (kept 30 days)" },
];

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

interface ShellProps {
  page: ShellPage;
  session: Session;
  onNavigate: (page: ShellPage) => void;
  onSignOut: () => void;
  /** Home, Videos and Library use the studio-style icon rail with side panels instead of the wide sidebar */
  homeRail?: HomeRailActions;
  children: React.ReactNode;
}

/** Signed-in layout for Home, Videos and Library: a vertical sidebar on the left, the page on the right. */
export function AppShell({ page, session, onNavigate, onSignOut, homeRail, children }: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const go = (p: ShellPage) => {
    setMobileOpen(false);
    onNavigate(p);
  };
  return (
    <div className="flex h-dvh bg-background">
      {/* desktop sidebar (Home, Videos and Library: the studio-style rail) */}
      {page !== "studio" && homeRail ? (
        <HomeRail page={page} session={session} actions={homeRail} onHome={() => go("home")} onStudio={() => go("studio")} onSignOut={onSignOut} />
      ) : (
        <aside className="hidden w-60 shrink-0 flex-col border-r bg-sidebar md:flex">
          <SidebarBody page={page} session={session} onNavigate={go} onSignOut={onSignOut} />
        </aside>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* mobile top bar */}
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 md:hidden">
          <Button variant="ghost" size="icon" className="size-9" aria-label="Open navigation" onClick={() => setMobileOpen(true)}>
            <Menu />
          </Button>
          <Brand />
        </header>
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="left" className="w-64 gap-0 bg-sidebar p-0">
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            <SidebarBody page={page} session={session} onNavigate={go} onSignOut={onSignOut} />
          </SheetContent>
        </Sheet>

        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}

function Brand() {
  return (
    <span className="flex items-center gap-2.5">
      <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-md shadow-primary/25">
        <Clapperboard className="size-4" />
      </span>
      <span className="text-sm font-semibold tracking-tight">Prompt Motion</span>
    </span>
  );
}

function SidebarBody({ page, session, onNavigate, onSignOut }: Omit<ShellProps, "children">) {
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center px-4">
        <Brand />
      </div>

      <nav aria-label="Main" className="flex flex-col gap-0.5 px-2.5 pt-2">
        <p className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-[0.14em] text-muted-foreground/70 uppercase">Workspace</p>
        {NAV.map(({ id, label, icon: Icon, hint }) => {
          const active = page === id || (id === "home" && page === "films");
          return (
            <button
              key={id}
              onClick={() => onNavigate(id)}
              aria-current={active ? "page" : undefined}
              title={hint}
              className={cn(
                "group relative flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                active ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn("absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-full bg-primary transition-all duration-300", active ? "opacity-100" : "scale-y-0 opacity-0")}
              />
              <Icon className={cn("size-4 shrink-0 transition-colors", active ? "text-primary" : "group-hover:text-foreground")} />
              {label}
            </button>
          );
        })}
      </nav>

      <div className="mt-auto flex flex-col gap-1 border-t p-2.5">
        <button
          onClick={() => setTheme(dark ? "light" : "dark")}
          className="flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          {dark ? "Light mode" : "Dark mode"}
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex items-center gap-2.5 rounded-lg p-2 text-left transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label={`Account: ${session.name}`}>
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary to-cyan-500 text-xs font-semibold text-white">{initials(session.name)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{session.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{session.email}</span>
              </span>
              <MoreVertical className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-56">
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Signed in as {session.email}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <a href="/admin">
                <ShieldCheck /> Admin console
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onSignOut}>
              <LogOut /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
