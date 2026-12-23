import { noInput, type Input } from "./sim";

/** 3D Studio · what the player's hands do, gathered between two frames: keys and mouse, or a touch screen. */
const MOUSE = 0.0022;
const TOUCH = 0.005;

export class Controls {
  private readonly keys = new Set<string>();
  private yaw = 0;
  private pitch = 0;
  private events: Input["events"] = [];
  private pressed = false;
  private leap = false;
  /** the thumb stick, -1 to 1 */
  private stick = { x: 0, y: 0 };
  private jumping = false;

  push(x: number, y: number) {
    this.stick = { x, y };
  }
  jump(on: boolean) {
    this.jumping = on;
    if (on) this.leap = true;
  }

  down(code: string) {
    if (this.keys.has(code)) return;
    this.keys.add(code);
    this.events.push(["down", code]);
    if (code === "KeyE") this.pressed = true;
    if (code === "Space") this.leap = true;
  }
  up(code: string) {
    if (this.keys.delete(code)) this.events.push(["up", code]);
  }
  /** the page lost the keyboard: nothing stays pressed */
  releaseAll() {
    for (const k of [...this.keys]) this.up(k);
    this.stick = { x: 0, y: 0 };
    this.jumping = false;
  }
  look(dx: number, dy: number, touch = false) {
    const k = touch ? TOUCH : MOUSE;
    this.yaw -= dx * k;
    this.pitch -= dy * k;
  }
  interact() {
    this.pressed = true;
  }

  take(): Input {
    const on = (...codes: string[]) => (codes.some((c) => this.keys.has(c)) ? 1 : 0);
    const input: Input = {
      ...noInput(),
      forward: on("KeyW", "ArrowUp") - on("KeyS", "ArrowDown") - this.stick.y,
      side: on("KeyD", "ArrowRight") - on("KeyA", "ArrowLeft") + this.stick.x,
      run: !!on("ShiftLeft", "ShiftRight") || Math.hypot(this.stick.x, this.stick.y) > 0.98,
      jump: this.leap || this.jumping || !!on("Space"),
      yaw: this.yaw,
      pitch: this.pitch,
      events: this.events,
      interact: this.pressed,
    };
    this.yaw = this.pitch = 0;
    this.events = [];
    this.pressed = this.leap = false;
    return input;
  }
}
/** keys the page would scroll or move the focus with */
export const GAME_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"]);
