import type * as THREE from "three";
import type { Vec3 } from "@backend/lib/studio3d/scene-types";

/** 3D Studio · finding a way around walls (Recast, loaded when a game has something that walks by itself). */
export interface Nav {
  /** corners of the way from one place to another; null: there is none */
  path(from: Vec3, to: Vec3): Vec3[] | null;
  dispose(): void;
}

export async function buildNav(meshes: THREE.Mesh[], groundSize: number): Promise<Nav | null> {
  const [{ init, NavMeshQuery }, { threeToSoloNavMesh }] = await Promise.all([import("recast-navigation"), import("@recast-navigation/three")]);
  await init();
  // the grid gets coarser as the ground gets larger, so building it stays quick
  const cs = Math.min(1, Math.max(0.15, groundSize / 800));
  const ch = 0.1;
  const { success, navMesh } = threeToSoloNavMesh(meshes, { cs, ch, walkableRadius: Math.ceil(0.4 / cs), walkableHeight: Math.ceil(1.7 / ch), walkableClimb: Math.ceil(0.4 / ch), walkableSlopeAngle: 45 });
  if (!success || !navMesh) return null;
  const query = new NavMeshQuery(navMesh);
  const at = ([x, y, z]: Vec3) => ({ x, y, z });
  return {
    path(from, to) {
      const r = query.computePath(at(from), at(to), { halfExtents: { x: 3, y: 4, z: 3 } });
      return r.success && r.path.length ? r.path.map((p): Vec3 => [p.x, p.y, p.z]) : null;
    },
    dispose() {
      query.destroy();
      navMesh.destroy();
    },
  };
}
