import { useEffect, useState } from "react";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { Studio } from "@/components/studio/studio";
import { AuthPage } from "@/components/auth/auth-page";
import { HomePage } from "@/components/home/home-page";
import { LibraryPage } from "@/components/library/library-page";
import { VideosPage } from "@/components/videos/videos-page";
import { BinPage } from "@/components/bin/bin-page";
import { AppShell, type ShellPage } from "@/components/shell/app-shell";
import { ROUTES, signOut, useSession } from "@/lib/auth";
import type { StartOptions } from "@backend/lib/start-options";

/**
 * Routes (URL hash):
 *   signed out — #/login, #/signup → the auth page; the protected #/videos, #/bin, #/library and #/studio → #/login;
 *                anything else → the landing page (/landing)
 *   signed in  — (none) → home, #/videos → the user's videos, #/bin → deleted videos (kept 30 days), #/library → the component library, #/studio → the
 *                video studio (?p=<id> opens a project); #/login and #/signup go home
 * Home, Videos and Library share the left sidebar (AppShell); the studio keeps its own full-screen layout.
 */
type View = ShellPage;
type AuthMode = "signin" | "signup";
const hashRoute = () => window.location.hash.replace(/^#\/?/, "").split("?")[0];
const readView = (): View => {
  const h = hashRoute();
  return h === "studio" || h === "library" || h === "videos" || h === "bin" ? h : "home";
};
const readAuthMode = (): AuthMode | null => (hashRoute() === "signup" ? "signup" : hashRoute() === "login" ? "signin" : null);
const setUrl = (url: string, replace = false) => (replace ? history.replaceState(null, "", url) : history.pushState(null, "", url));
const setHash = (hash: string, replace = false) => setUrl(hash || window.location.pathname + window.location.search, replace);

export function App() {
  const session = useSession();
  // the view belongs to one sign-in: a new sign-in always starts at home, a page refresh keeps the view
  const [nav, setNav] = useState(() => ({ view: readView(), at: session?.signedInAt ?? null }));
  const [authMode, setAuthMode] = useState<AuthMode | null>(readAuthMode);
  // hand-offs from the home page: a video to start in the studio, a search to open the library with
  const [startWith, setStartWith] = useState<{ prompt: string; options?: StartOptions; files?: File[] } | null>(null);
  const [libraryQuery, setLibraryQuery] = useState("");
  const view: View = session && nav.at === session.signedInAt ? nav.view : "home";

  useEffect(() => {
    const onHash = () => {
      setNav({ view: readView(), at: session?.signedInAt ?? null });
      setAuthMode(readAuthMode());
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, [session]);

  // signed out: protected pages go to sign-in, everything that isn't an auth page goes to the landing page
  const route = hashRoute();
  const toLanding = !session && !authMode && route !== "studio" && route !== "library" && route !== "videos" && route !== "bin";
  useEffect(() => {
    if (session) {
      if (readAuthMode()) setHash("", true); // already signed in: no auth page
      return;
    }
    if (toLanding) window.location.replace(ROUTES.landing);
    else if (!authMode) setHash("#/login", true);
  }, [session, authMode, toLanding, route]);
  const mode: AuthMode = authMode ?? "signin";

  /** go to a page; the studio can open a project (?p=<id>), other pages drop it */
  const go = (v: View, projectId?: string) => {
    const search = v === "studio" && projectId ? `?p=${encodeURIComponent(projectId)}` : "";
    const url = `${window.location.pathname}${search}${v === "home" ? "" : `#/${v}`}`;
    if (url !== window.location.pathname + window.location.search + window.location.hash) setUrl(url);
    setNav({ view: v, at: session?.signedInAt ?? null });
  };
  const logOut = () => {
    signOut();
    window.location.replace(ROUTES.landing);
  };

  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <TooltipProvider delayDuration={250}>
        {!session ? (
          toLanding ? null : (
            <AuthPage
              mode={mode}
              onModeChange={(m) => {
                setHash(m === "signup" ? "#/signup" : "#/login", true);
                setAuthMode(m);
              }}
            />
          )
        ) : view === "studio" ? (
          <Studio
            onHome={() => go("home")}
            onSignOut={logOut}
            startWith={startWith}
            onStarted={() => setStartWith(null)}
            session={session}
            onOpenLibrary={(q) => {
              setLibraryQuery(q);
              go("library");
            }}
            onOpenVideos={() => go("videos")}
            onOpenBin={() => go("bin")}
          />
        ) : (
          <AppShell
            page={view}
            session={session}
            onNavigate={(p) => {
              setLibraryQuery("");
              go(p);
            }}
            onSignOut={logOut}
            homeRail={{
              onOpenProject: (id) => go("studio", id),
              onStart: (start) => {
                setStartWith(start);
                go("studio");
              },
              onSearchLibrary: (q) => {
                setLibraryQuery(q);
                go("library");
              },
              onNewVideo: () => go("studio"),
              onOpenVideos: () => go("videos"),
              onOpenBin: () => go("bin"),
            }}
          >
            {view === "bin" ? (
              <BinPage key="bin" onOpenProject={(id) => go("studio", id)} />
            ) : view === "videos" ? (
              <VideosPage key="videos" onOpenProject={(id) => go("studio", id)} onNewVideo={() => go("studio")} />
            ) : view === "library" ? (
              <LibraryPage key={`library:${libraryQuery}`} initialQuery={libraryQuery} onUseInStudio={() => go("studio")} />
            ) : (
              <HomePage
                key="home"
                session={session}
                onOpen={(to) => {
                  setLibraryQuery("");
                  go(to);
                }}
                onOpenProject={(id) => go("studio", id)}
                onStart={(start) => {
                  setStartWith(start);
                  go("studio");
                }}
                onSearchLibrary={(q) => {
                  setLibraryQuery(q);
                  go("library");
                }}
              />
            )}
          </AppShell>
        )}
      </TooltipProvider>
      <Toaster position="bottom-center" richColors />
    </ThemeProvider>
  );
}
