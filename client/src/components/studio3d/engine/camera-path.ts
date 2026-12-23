import * as THREE from "three";
import { sceneBox, worldTransforms } from "@backend/lib/studio3d/scene-math";
import type { Scene } from "@backend/lib/studio3d/scene-types";

/**
 * 3D Studio · the camera's way through a walkthrough video: from one camera of the scene to the next in their order; with
 * a single camera, a slow move from it; without any, once around everything.
 */
export function cameraPath(scene: Scene): (u: number, camera: THREE.PerspectiveCamera) => void {
  const world = worldTransforms(scene.objects);
  const stops = scene.objects
    .filter((o) => o.components.camera && o.visible)
    .sort((a, b) => a.components.camera!.order - b.components.camera!.order)
    .map((o) => {
      const t = world.get(o.id)!;
      return { p: new THREE.Vector3(...t.position), q: new THREE.Quaternion(...t.rotation), fov: o.components.camera!.fov };
    });
  const set = (camera: THREE.PerspectiveCamera, fov: number) => {
    camera.near = 0.1;
    camera.far = 5000;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  };
  if (stops.length === 1) {
    const [s] = stops;
    const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(s.q);
    return (u, camera) => {
      camera.position.copy(s.p).addScaledVector(ahead, u * 1.5);
      camera.quaternion.copy(s.q);
      set(camera, s.fov);
    };
  }
  if (stops.length > 1) {
    const curve = new THREE.CatmullRomCurve3(stops.map((s) => s.p), false, "centripetal");
    return (u, camera) => {
      const at = Math.min(u, 0.99999) * (stops.length - 1);
      const i = Math.floor(at);
      const k = at - i;
      const ease = k * k * (3 - 2 * k);
      camera.position.copy(curve.getPoint((i + ease) / (stops.length - 1)));
      camera.quaternion.copy(stops[i].q).slerp(stops[i + 1].q, ease);
      set(camera, THREE.MathUtils.lerp(stops[i].fov, stops[i + 1].fov, ease));
    };
  }
  const box = sceneBox(scene.objects) ?? { min: [-5, 0, -5], max: [5, 3, 5] };
  const min = new THREE.Vector3(...box.min);
  const max = new THREE.Vector3(...box.max);
  const centre = min.clone().add(max).multiplyScalar(0.5);
  const radius = Math.max(3, max.distanceTo(min) / 2);
  return (u, camera) => {
    // once around, coming a little closer and lower
    const a = Math.PI * 0.2 + u * Math.PI * 2;
    const far = radius * (2.1 - 0.5 * Math.sin(u * Math.PI));
    camera.position.set(centre.x + Math.sin(a) * far, Math.max(1.6, centre.y + radius * (0.9 - 0.45 * u)), centre.z + Math.cos(a) * far);
    camera.lookAt(centre.x, centre.y * 0.8, centre.z);
    set(camera, 50);
  };
}
