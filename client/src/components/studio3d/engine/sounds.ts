import * as THREE from "three";
import type { AudioComponent, SceneObject } from "@backend/lib/studio3d/scene-types";

/** 3D Studio · the scene's sounds: near an object they are louder, or heard everywhere. */
export class Sounds {
  private readonly listener = new THREE.AudioListener();
  private readonly made = new Map<string, { sound: THREE.Audio<AudioNode>; a: AudioComponent; want: boolean }>();
  private over = false;

  constructor(
    private readonly camera: THREE.Camera,
    objects: SceneObject[],
    nodes: Map<string, THREE.Object3D>,
    files: Record<string, string>,
  ) {
    camera.add(this.listener);
    const loader = new THREE.AudioLoader();
    for (const o of objects) {
      const a = o.components.audio;
      const node = nodes.get(o.id);
      if (!a || !node || !files[a.media]) continue;
      let sound: THREE.Audio<AudioNode>;
      if (a.distance > 0) {
        const s = new THREE.PositionalAudio(this.listener);
        s.setDistanceModel("linear");
        s.setRefDistance(Math.min(1, a.distance / 4));
        s.setMaxDistance(a.distance);
        sound = s as unknown as THREE.Audio<AudioNode>;
        sound.userData.helper = true;
        node.add(sound);
      } else sound = new THREE.Audio(this.listener) as unknown as THREE.Audio<AudioNode>;
      sound.setLoop(a.loop);
      sound.setVolume(a.volume);
      const entry = { sound, a, want: a.autoplay && o.visible };
      this.made.set(o.id, entry);
      loader.load(files[a.media], (buffer) => {
        if (this.over) return;
        sound.setBuffer(buffer);
        if (entry.want) sound.play();
      }, undefined, () => undefined);
    }
  }

  play(id: string, on: boolean) {
    const e = this.made.get(id);
    if (!e) return;
    e.want = on;
    if (!e.sound.buffer) return;
    if (e.sound.isPlaying) e.sound.stop();
    if (on) e.sound.play();
  }

  dispose() {
    this.over = true;
    for (const { sound } of this.made.values()) {
      if (sound.isPlaying) sound.stop();
      sound.removeFromParent();
    }
    this.camera.remove(this.listener);
  }
}
