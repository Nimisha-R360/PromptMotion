// MP4 export, the sound track: what ffmpeg is asked to do with the voiceovers. (The sound itself is checked against a
// real recording: each voice starts within 10 ms of where the player starts it and keeps its volume.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { soundArgs, type Voice } from "@backend/lib/mp4/sound";

const voice = (slide: number, at: number, duration: number): Voice => ({ slide, file: `/tmp/v${slide}.mp3`, at, duration });

test("no voiceovers: no sound track at all", () => {
  assert.deepEqual(soundArgs([], 12), { inputs: [], output: [] });
});

test("each voice is an input after the video, placed where it starts and cut where the player stops it", () => {
  const { inputs, output } = soundArgs([voice(1, 6.7, 12.345), voice(3, 21.01, 9)], 64.8);
  assert.deepEqual(inputs, ["-i", "/tmp/v1.mp3", "-i", "/tmp/v3.mp3"]);
  const filter = output[output.indexOf("-filter_complex") + 1];
  assert.match(filter, /\[1:a\][^;]*atrim=0:12\.345,asetpts=PTS-STARTPTS,adelay=6700:all=1\[v0\]/);
  assert.match(filter, /\[2:a\][^;]*atrim=0:9\.000,asetpts=PTS-STARTPTS,adelay=21010:all=1\[v1\]/);
  // mono on both speakers at full volume
  assert.match(filter, /\[1:a\]aformat=channel_layouts=mono,pan=stereo\|c0=c0\|c1=c0,/);
  // added, not averaged, then exactly the video's length
  assert.match(filter, /\[v0\]\[v1\]amix=inputs=2:normalize=0,apad,atrim=0:64\.800,aformat=sample_rates=48000:channel_layouts=stereo\[sound\]$/);
  assert.deepEqual(output.slice(2), ["-map", "[sound]", "-c:a", "aac", "-b:a", "128k"]);
});

test("one voice: no mixing needed", () => {
  const filter = soundArgs([voice(0, 0.4, 5)], 8).output[1];
  assert.doesNotMatch(filter, /amix/);
  assert.match(filter, /\[v0\]anull,apad,atrim=0:8\.000,/);
});

test("a voice can't start before the video or have a negative length", () => {
  const filter = soundArgs([voice(0, -0.2, -1)], 8).output[1];
  assert.match(filter, /atrim=0:0\.000,asetpts=PTS-STARTPTS,adelay=0:all=1/);
});
