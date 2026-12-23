import { createContext, useContext } from "react";
import type * as THREE from "three";

/** 3D Studio · what everything drawn in a scene shares. */
export interface Engine {
  /** a model's id, or a media id → its address */
  files: Record<string, string>;
  /** the drawn objects, by id */
  nodes: Map<string, THREE.Object3D>;
  /** clips playing on surfaces (the video recording moves them by hand) */
  videos: Set<HTMLVideoElement>;
  /** the editor shows markers for things that can't be seen, and doesn't wait for models */
  editing: boolean;
}

export const newEngine = (files: Record<string, string>, editing: boolean): Engine => ({ files, nodes: new Map(), videos: new Set(), editing });

export const EngineContext = createContext<Engine | null>(null);
export function useEngine(): Engine {
  const e = useContext(EngineContext);
  if (!e) throw new Error("useEngine is used outside a 3D Studio scene");
  return e;
}
