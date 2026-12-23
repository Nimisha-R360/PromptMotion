import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

/** 3D Studio · the scene's objects as one .glb file, for Blender and other 3D tools (no scripts, particles or sounds). */
export async function exportGlb(nodes: Map<string, THREE.Object3D>): Promise<Blob> {
  const root = new THREE.Scene();
  for (const n of nodes.values()) if (n.visible && !n.parent?.userData.id) root.add(n.clone(true));
  const drop: THREE.Object3D[] = [];
  const own: THREE.Material[] = [];
  root.traverse((n) => {
    if (n.userData.marker || n.userData.helper || (!n.visible && n !== root)) drop.push(n);
    const m = n as THREE.Mesh;
    if (m.isMesh && !Array.isArray(m.material) && (m.material as THREE.MeshStandardMaterial).map instanceof THREE.VideoTexture) {
      // a file can't hold a clip as a texture: the plain surface
      const c = (m.material as THREE.MeshStandardMaterial).clone();
      c.map = c.emissiveMap = null;
      own.push(c);
      m.material = c;
    }
    if ((n as THREE.SpotLight).isSpotLight || (n as THREE.DirectionalLight).isDirectionalLight) {
      // the format has lights look along their own -z: turn it down, where ours look
      const l = n as THREE.SpotLight;
      l.target = new THREE.Object3D();
      l.target.position.set(0, 0, -1);
      l.add(l.target);
      l.rotation.set(-Math.PI / 2, 0, 0);
    }
  });
  for (const n of drop) n.removeFromParent();
  try {
    const out = (await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true, maxTextureSize: 4096 })) as ArrayBuffer;
    return new Blob([out], { type: "model/gltf-binary" });
  } finally {
    for (const m of own) m.dispose();
  }
}

export function saveFile(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
