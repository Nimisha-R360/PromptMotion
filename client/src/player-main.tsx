import { createRoot } from "react-dom/client";
import type { GameBundle } from "@backend/lib/studio3d/scene-types";
import { GameView } from "@/components/studio3d/engine/game-view";

/** The player inside a downloaded 3D Studio build (and the page the walkthrough video is recorded from): plays game.json. */
const root = document.getElementById("root")!;
const record = Number(new URLSearchParams(window.location.search).get("record")) || undefined;

fetch("game.json")
  .then((r) => (r.ok ? (r.json() as Promise<GameBundle>) : Promise.reject(new Error(`game.json: ${r.status}`))))
  .then((bundle) => {
    document.title = bundle.title;
    createRoot(root).render(<GameView bundle={bundle} record={record} />);
  })
  .catch((e: Error) => {
    root.textContent = window.location.protocol === "file:" ? "Open this through a web server: README.txt says how." : `The game can't be loaded (${e.message}).`;
  });
