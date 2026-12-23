import { createContext, useContext } from "react";
import type { Make } from "@backend/lib/studio3d/scene-types";

export interface MakeRequest {
  make: Make;
  prompt?: string;
  /** the object it is for */
  target?: string;
}
/** Opens the dialog that makes something with AI (after the user agrees to what it costs). */
export const MakeContext = createContext<(r: MakeRequest) => void>(() => undefined);
export const useOpenMake = () => useContext(MakeContext);
