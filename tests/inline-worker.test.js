import test from "node:test";
import assert from "node:assert/strict";
import { fixture, settle } from "./helpers/worker.js";

function inlineFixture(f) {
  f.tab.url = "https://live.bilibili.com/82568";
  let current;
  f.api.scripting.executeScript = async ({ func, args, target }) => {
    assert.equal(func.name, "openBiliPlayer");
    assert.deepEqual(target, { tabId: f.tab.id, frameIds: [0] });
    current = { ...args[0], phase: "running" };
    return [{ result: structuredClone(current) }];
  };
  f.api.tabs.sendMessage = async (tabId, msg, options) => {
    assert.equal(tabId, f.tab.id);
    assert.deepEqual(options, { frameId: 0 });
    assert.equal(msg.sessionId, current.sessionId);
    assert.equal(msg.target, "inline");
    if (msg.type === "DELAY") current.delay = msg.delay;
    if (msg.type === "QUALITY") current.quality = msg.quality;
    if (msg.type === "STOP") current.active = false;
    return { ok: true, state: structuredClone(current) };
  };
  return () => current;
}

test("Bilibili starts inline by default, keeps one session across worker sleep and shares both controls", async () => {
  const f = await fixture(), current = inlineFixture(f);
  await f.message("VIDEO_OPTIONS", { options: { region: "player", quality: "720p60" } });
  const { state } = await f.message("START", { tabId: 8, mode: "av" });
  assert.equal(state.inline, true);
  assert.equal(state.region, "player");
  assert.equal(state.quality, "720p60");
  assert.equal(f.viewers.size, 0);
  assert.equal(f.captures(), 0);
  assert.equal(f.starts(), 0);
  assert.equal((await f.message("BILI_PLACEMENT", { placement: "tab" })).ok, false);
  await f.load();
  assert.equal((await f.message("STATE")).state.sessionId, state.sessionId);
  const sender = { url: f.tab.url, tab: f.tab, frameId: 0 };
  const send = (type, data = {}) => f.message(type, { sessionId: state.sessionId, ...data }, sender);
  assert.equal((await send("STOP", { sessionId: "stale" })).ok, false);
  assert.equal((await f.message("STOP", { sessionId: state.sessionId }, { ...sender, tab: { id: 3 } })).ok, false);
  assert.equal(await f.message("STOP", { sessionId: state.sessionId }, { ...sender, frameId: 1 }), undefined);
  await f.message("DELAY", { delay: 1 });
  await Promise.all([send("DELAY", { step: .5 }), send("DELAY", { step: .1 })]);
  assert.equal(current().delay, 1.6);
  assert.equal(f.local.delay, 1.6);
  await send("QUALITY", { quality: "1080p60" });
  assert.deepEqual(f.local.videoOptions, { region: "player", quality: "1080p60" });
  f.setCaptureStatus(null);
  f.api.tabCapture.onStatusChanged.listeners.at(-1)({ status: "stopped", tabId: 8 });
  await settle();
  assert.equal((await f.message("STATE")).state.active, true);
  assert.equal((await send("STOP")).state.active, false);
  assert.equal(current().active, false);
  assert.equal((await f.message("STATE")).state.region, "player");
  assert.deepEqual(f.removed, []);
});

test("only automatic Bilibili player capture uses the saved placement", async () => {
  const f = await fixture();
  f.tab.url = "https://live.bilibili.com/82568";
  await f.message("BILI_PLACEMENT", { placement: "inline" });
  const select = region => f.message("VIDEO_OPTIONS", { options: { region, quality: "720p30" } });
  const start = () => f.message("START", { tabId: 8, mode: "av" });
  for (const region of ["element", "manual", "tab"]) {
    await select(region);
    if (region === "manual") {
      assert.match((await start()).state.error, /SW-005/);
      f.session.manualCrop = { tabId: f.tab.id, url: f.tab.url, rect: { x: 0, y: 0, width: 1, height: 1 } };
    }
    const { state } = await start();
    assert.equal(state.region, region);
    assert.equal(state.viewerTabId, 9);
    assert.equal(f.viewers.size, 1);
    assert.equal(f.local.biliPlacement, "inline");
    await f.message("STOP");
  }
  await select("player");
  inlineFixture(f);
  assert.equal((await start()).state.inline, true);
  assert.equal(f.viewers.size, 0);
  await f.message("STOP");
});

test("independent tab preference persists on Bilibili and never enables inline on other sites", async () => {
  const f = await fixture();
  f.tab.url = "https://live.bilibili.com/82568";
  await f.message("BILI_PLACEMENT", { placement: "tab" });
  await f.load();
  assert.equal((await f.message("STATE")).state.biliPlacement, "tab");
  await f.message("START", { tabId: 8, mode: "av" });
  assert.equal(f.viewers.size, 1);
  await f.message("STOP");
  await f.message("BILI_PLACEMENT", { placement: "inline" });
  f.tab.url = "https://v.qq.com/82568";
  await f.message("START", { tabId: 8, mode: "av" });
  assert.equal(f.viewers.size, 1);
  assert.equal(f.captures(), 2);
});

test("unavailable, reloaded and closed Bilibili players never leave a running session", async () => {
  const f = await fixture();
  inlineFixture(f);
  const start = () => f.message("START", { tabId: 8, mode: "av" });
  const { state } = await start();
  await f.message("INLINE_ENDED", { sessionId: state.sessionId, error: "left" }, { url: f.tab.url, tab: f.tab, frameId: 0 });
  assert.equal((await f.message("STATE")).state.error, "left");
  await start();
  f.api.tabs.onRemoved.listeners.at(-1)(8);
  await settle();
  assert.equal(f.session.lastState.active, false);
  await start();
  f.api.tabs.sendMessage = async () => { throw new Error("page refreshed"); };
  f.api.scripting.executeScript = async () => [{ result: null }];
  assert.equal((await f.message("STATE")).state.active, false);
  f.api.scripting.executeScript = async () => [{ result: { error: "no video" } }];
  const failed = await start();
  assert.equal(failed.state.active, false);
  assert.match(failed.state.error, /no video/);
  assert.equal(f.viewers.size, 0);
});

test("inline STOP uses the known session even if a state query would fail", async () => {
  const f = await fixture(), current = inlineFixture(f);
  await f.message("START", { tabId: 8, mode: "av" });
  const send = f.api.tabs.sendMessage, calls = [];
  f.api.tabs.sendMessage = async (id, msg, opts) => {
    calls.push(msg.type);
    if (msg.type === "STATE") throw Error("port disconnected");
    return send(id, msg, opts);
  };
  assert.equal((await f.message("STOP")).ok, true);
  assert.deepEqual(calls, ["STOP"]);
  assert.equal(current().active, false);
});

test("unconfirmed inline disconnection blocks a second capture and permits STOP retry", async () => {
  const f = await fixture(), current = inlineFixture(f);
  const { state } = await f.message("START", { tabId: 8, mode: "av" });
  const send = f.api.tabs.sendMessage;
  f.api.tabs.sendMessage = async () => { throw Error("port disconnected"); };
  f.api.scripting.executeScript = async () => [{ result: state.sessionId }];
  assert.equal((await f.message("STOP")).ok, false);
  assert.equal(f.session.lastState.active, true);
  assert.equal((await f.message("STATE")).state.active, true);
  await f.message("START", { tabId: 8, mode: "audio" });
  assert.equal(f.starts(), 0);
  f.api.tabs.sendMessage = send;
  assert.equal((await f.message("STOP")).ok, true);
  assert.equal(current().active, false);
});

test("STOP cancels pending injection before its promise completes", async () => {
  const f = await fixture(), current = inlineFixture(f);
  const inject = f.api.scripting.executeScript;
  let complete;
  f.api.scripting.executeScript = async args => {
    const response = await inject(args);
    await new Promise(r => { complete = r; });
    return response;
  };
  const start = f.message("START", { tabId: 8, mode: "av" });
  await settle();
  const sender = { url: f.tab.url, tab: f.tab, frameId: 0 };
  const sessionId = current().sessionId;
  assert.equal((await f.message("INLINE_READY", { sessionId }, sender)).ok, true);
  assert.equal((await f.message("INLINE_READY", { sessionId: "stale" }, sender)).ok, false);
  const stop = f.message("STOP");
  await settle();
  assert.equal((await f.message("INLINE_READY", { sessionId }, sender)).ok, false);
  const early = !current().active;
  complete();
  await Promise.all([start, stop]);
  assert.ok(early);
  assert.equal(f.session.lastState.active, false);
});
