import { Suspense, lazy, useEffect, useState } from "react";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { Studio } from "@/components/studio/studio";
import { AuthPage } from "@/components/auth/auth-page";
import { HomePage } from "@/components/home/home-page";
import { LibraryPage } from "@/components/library/library-page";
import { VideosPage } from "@/components/videos/videos-page";
import { BinPage } from "@/components/bin/bin-page";
import { CharactersPage } from "@/components/characters/characters-page";
import { NewCharacterPage } from "@/components/characters/new-character-page";
import { AdminPage } from "@/components/admin/admin-page";
import { FilmsPage } from "@/components/films/films-page";
import { AppShell, type ShellPage } from "@/components/shell/app-shell";
import { makeKindOf, type MakeKind } from "@/components/shell/make-kind";
import { ROUTES, signOut, useSession } from "@/lib/auth";
import { startAi, type AiChoices } from "@/lib/films-api";
import type { StartOptions } from "@backend/lib/start-options";
import type { FilmKind } from "@backend/lib/film/types";
// 3D Studio: loaded only when opened (three.js, its React renderer and the physics engine are large)
const Studio3dPage = lazy(() => import("@/components/studio3d/studio3d-page"));

/**
 * Routes (URL path, named after the nav):
 *   signed in  — / → home, /videos → the user's videos, /library → the component library,
 *                /trash → the Bin (deleted videos, kept 30 days), /characters → the user's reusable
 *                characters, /characters/new → create a character (themes + prompt), /project → the video studio
 *                (?p=<id> opens a project), /films?f=<id> → one AI picture set or AI video, in its chat (without an
 *                id: home), /3d → 3D Studio (?d=<id> opens a 3D design); #/login and #/signup go home
 *   signed out — #/login, #/signup → the auth page; the protected pages above (not /) → #/login;
 *                anything else → the landing page (/landing)
 *                /admin → the admin console (model usage, token limits, models, API keys; its own admin sign-in)
 * Old hash links (#/videos, #/library, #/bin, #/studio) are redirected to their paths.
 * Home, Videos, Library and Bin share the left sidebar (AppShell); the studio keeps its own full-screen layout.
 * Starting something new asks what to make: slides, an image or a video. One switch (Slides · Image · Video), shared by
 * Home, the studio's start screen and the Videos page, shows that kind's box and work: AI pictures and videos are listed
 * on Home and the Videos page only.
 */
type View = ShellPage | "admin" | "newCharacter";
type AuthMode = "signin" | "signup";
/** the URL path of each page */
const PATHS: Record<View, string> = {
  home: "/",
  videos: "/videos",
  library: "/library",
  bin: "/trash",
  characters: "/characters",
  newCharacter: "/characters/new",
  studio: "/project",
  films: "/films",
  studio3d: "/3d",
  admin: "/admin",
};
const LEGACY_HASH: Record<string, View> = { videos: "videos", library: "library", bin: "bin", studio: "studio", films: "films" };
const hashRoute = () => window.location.hash.replace(/^#\/?/, "").split("?")[0];
const pathRoute = () => window.location.pathname.replace(/\/+$/, "") || "/";
const pathView = (): View | null => (Object.keys(PATHS) as View[]).find((v) => PATHS[v] === pathRoute()) ?? null;
/** the AI picture set or AI video open on /films (?f=<id>) */
const readFilmId = () => new URLSearchParams(window.location.search).get("f");
/** the 3D design open on /3d (?d=<id>); without one, 3D Studio lists the designs */
const readDesignId = () => new URLSearchParams(window.location.search).get("d");
const readView = (): View => {
  const v = pathView() ?? "home";
  return v === "films" && !readFilmId() ? "home" : v;
};
/** what Home, the studio's start screen and the Videos page show (Slides · Image · Video), kept for this browser tab */
const KIND_KEY = "pm-home-kind";
const readKind = (): MakeKind => {
  const k = sessionStorage.getItem(KIND_KEY);
  return k === "image" || k === "video" ? k : "slides";
};
const readAuthMode = (): AuthMode | null => (hashRoute() === "signup" ? "signup" : hashRoute() === "login" ? "signin" : null);
// old links (#/videos, #/studio?p=…): the same page at its path, before anything reads the URL
{
  const legacy = LEGACY_HASH[hashRoute()];
  if (legacy) history.replaceState(null, "", PATHS[legacy] + window.location.search);
}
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
  // the Slides · Image · Video switch, and when "New" asked for an image or a video (Home's box then takes the focus)
  const [homeKind, setHomeKindState] = useState<MakeKind>(readKind);
  const [focusAt, setFocusAt] = useState<number>();
  const setHomeKind = (k: MakeKind) => {
    setHomeKindState(k);
    sessionStorage.setItem(KIND_KEY, k);
  };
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
  const route = pathRoute();
  // the admin console has its own sign-in (admin email + password), with or without an app session
  const adminRoute = route === PATHS.admin;
  const toLanding = !session && !authMode && !adminRoute && (pathView() ?? "home") === "home";
  useEffect(() => {
    if (adminRoute && !readAuthMode()) return;
    if (session) {
      // already signed in: no auth page (a new sign-in starts at home), and an unknown path shows home at /
      if (readAuthMode()) setUrl(view === "studio" ? PATHS.studio + window.location.search : PATHS[view], true);
      else if (!pathView()) setUrl(PATHS.home + window.location.search, true);
      else if (pathView() === "films" && !readFilmId()) setUrl(PATHS.home, true);
      return;
    }
    if (toLanding) window.location.replace(ROUTES.landing);
    else if (!authMode) setHash("#/login", true);
  }, [session, authMode, toLanding, route, view, adminRoute]);
  const mode: AuthMode = authMode ?? "signin";

  /** go to a page; the studio can open a project (?p=<id>) and films an AI picture set or AI video (?f=<id>), other pages drop it */
  const go = (v: View, projectId?: string) => {
    setFocusAt(undefined);
    const search =
      v === "studio" && projectId
        ? `?p=${encodeURIComponent(projectId)}`
        : v === "films" && projectId
          ? `?f=${encodeURIComponent(projectId)}`
          : v === "studio3d" && projectId
            ? `?d=${encodeURIComponent(projectId)}`
            : "";
    const url = `${PATHS[v]}${search}`;
    if (url !== window.location.pathname + window.location.search + window.location.hash) setUrl(url);
    setNav({ view: v, at: session?.signedInAt ?? null });
  };
  /** an AI picture or AI video from an idea typed on Home or the studio's start screen: create it and open its chat */
  const startAiWith = async (kind: FilmKind, idea: string, choices: AiChoices) => go("films", await startAi(kind, idea, choices));
  const openAi = (id: string) => go("films", id);
  /** "New" → Image or Video: Home, switched to that kind, ready to type */
  const newAiFor = (kind: FilmKind) => {
    setHomeKind(makeKindOf(kind));
    go("home");
    setFocusAt(Date.now());
  };
  /** "New video": the studio's start screen, on Slides */
  const newSlides = () => {
    setHomeKind("slides");
    go("studio");
  };
  const filmId = view === "films" ? readFilmId() : null;
  const logOut = () => {
    signOut();
    window.location.replace(ROUTES.landing);
  };

  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <TooltipProvider delayDuration={250}>
        {adminRoute && !authMode ? (
          <AdminPage onExit={() => go("home")} />
        ) : !session ? (
          toLanding ? null : (
            <AuthPage
              mode={mode}
              onModeChange={(m) => {
                setHash(m === "signup" ? "#/signup" : "#/login", true);
                setAuthMode(m);
              }}
            />
          )
        ) : view === "admin" ? (
          <AdminPage onExit={() => go("home")} />
        ) : view === "newCharacter" ? (
          <NewCharacterPage onBack={() => go("characters")} />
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
            kind={homeKind}
            onKindChange={setHomeKind}
            onStartAi={startAiWith}
            onOpenAi={openAi}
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
              onNewVideo: newSlides,
              onNewAi: newAiFor,
              onOpenVideos: () => go("videos"),
              onOpenBin: () => go("bin"),
              onOpenCharacters: () => go("characters"),
              onOpen3d: () => go("studio3d"),
            }}
          >
            {filmId ? (
              <FilmsPage
                key={filmId}
                filmId={filmId}
                onBack={(kind) => {
                  setHomeKind(makeKindOf(kind));
                  go("home");
                }}
              />
            ) : view === "studio3d" ? (
              <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading 3D Studio…</p>}>
                <Studio3dPage designId={readDesignId()} onOpen={(id) => go("studio3d", id)} onBack={() => go("studio3d")} />
              </Suspense>
            ) : view === "bin" ? (
              <BinPage key="bin" onOpenProject={(id) => go("studio", id)} />
            ) : view === "characters" ? (
              <CharactersPage key="characters" session={session} onNewCharacter={() => go("newCharacter")} />
            ) : view === "videos" ? (
              <VideosPage
                key="videos"
                kind={homeKind}
                onKindChange={setHomeKind}
                onOpenProject={(id) => go("studio", id)}
                onNewVideo={newSlides}
                onOpenAi={openAi}
                onNewAi={newAiFor}
              />
            ) : view === "library" ? (
              <LibraryPage key={`library:${libraryQuery}`} initialQuery={libraryQuery} onUseInStudio={() => go("studio")} />
            ) : (
              <HomePage
                key="home"
                session={session}
                kind={homeKind}
                onKindChange={setHomeKind}
                focusAt={focusAt}
                onOpen={(to) => {
                  setLibraryQuery("");
                  go(to);
                }}
                onOpenProject={(id) => go("studio", id)}
                onStart={(start) => {
                  setStartWith(start);
                  go("studio");
                }}
                onStartAi={startAiWith}
                onOpenAi={openAi}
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
