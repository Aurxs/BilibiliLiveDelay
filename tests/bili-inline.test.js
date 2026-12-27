import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isBiliRoom, biliPlacement } from "../bili-room.js";
import { TimedComments } from "../bili-danmaku.js";
import { routeVolume, captureSource } from "../bili-inline.js";

test("placement applies only to Bilibili live rooms and event pages", () => {
  for (const path of ["/82568?live_from=1", "/blanc/8", "/blackboard/era/abc.html"]) {
    assert.equal(isBiliRoom("https://live.bilibili.com" + path), true);
  }
  for (const url of ["https://www.bilibili.com/video/1", "https://live.bilibili.com/", "https://live.bilibili.com.evil.test/8",
    "http://live.bilibili.com/8", "https://tv.cctv.com/8", "https://v.qq.com/8", undefined]) assert.equal(isBiliRoom(url), false);
  assert.equal(biliPlacement(undefined), "inline");
  assert.equal(biliPlacement("tab"), "tab");
  const { web_accessible_resources: resources } = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url)));
  assert.deepEqual(resources.map(rule => rule.matches), [["https://live.bilibili.com/*"]]);
  assert.equal(resources[0].resources.includes("service-worker.js"), false);
});

test("the delayed output follows the native mute switch and volume, then releases the source", () => {
  const source = Object.assign(new EventTarget(), { muted: true, volume: .85 }), video = {};
  const restore = routeVolume(source, video);
  assert.equal(Math.fround(source.volume), 0);
  assert.deepEqual(video, { muted: true, volume: .85 });
  source.muted = false;
  source.dispatchEvent(new Event("volumechange"));
  assert.deepEqual(video, { muted: false, volume: .85 });
  source.volume = .43;
  source.dispatchEvent(new Event("volumechange"));
  source.dispatchEvent(new Event("volumechange"));
  assert.equal(video.volume, .43);
  assert.equal(Math.fround(source.volume), 0);
  restore();
  source.dispatchEvent(new Event("volumechange"));
  assert.equal(video.muted, true);
  assert.equal(source.volume, .43);
  assert.equal(source.muted, false);
});

test("comment timing follows media position through buffering, delay increases and jumps", () => {
  const comments = new TimedComments(), events = [];
  const tick = t => comments.drain(t, (value, age) => events.push([value, age]));
  comments.add(1, "one");
  comments.add(2, "two");
  comments.add(2, "three");
  tick(.9); tick(.9);
  assert.deepEqual(events, []);
  tick(1); tick(1); tick(1.5);
  assert.deepEqual(events, [["one", 0]]);
  tick(3.5);
  assert.deepEqual(events, [["one", 0], ["two", 1.5], ["three", 1.5]]);
  tick(10);
  assert.equal(events.length, 3);
  for (let i = 0; i < 20000; i++) comments.add(i, i);
  assert.ok(comments.queue.length <= 3000);
  assert.equal(comments.queue.at(-1).value, 19999);
});

test("native volume zero is distinct from the extension's silent output and survives stop", () => {
  const source = Object.assign(new EventTarget(), { volume: .6, muted: false }), video = {};
  const restore = routeVolume(source, video);
  source.volume = 0;
  source.dispatchEvent(new Event("volumechange"));
  assert.equal(video.volume, 0);
  restore();
  assert.equal(source.volume, 0);
});

test("MediaStream input owns its original tracks across a stop", t => {
  const original = globalThis.MediaStream;
  t.after(() => { globalThis.MediaStream = original; });
  globalThis.MediaStream = class {
    track = { readyState: "live", stop() { this.readyState = "ended"; } };
    clone() { return new MediaStream(); }
    getTracks() { return [this.track]; }
  };
  const srcObject = new MediaStream();
  const stream = captureSource({ srcObject, captureStream: () => srcObject });
  stream.getTracks().forEach(track => track.stop());
  assert.equal(stream.track.readyState, "ended");
  assert.equal(srcObject.track.readyState, "live");
});
