import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./index.css";
import { App } from "./app";

// a published 3D Studio build: public, on its own, before anything of the signed-in app
const play = /^\/play\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1];
const PlayPage = lazy(() => import("@/components/studio3d/play-page"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {play ? (
      <Suspense fallback={null}>
        <PlayPage token={play} />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
