import test from "node:test";
import assert from "node:assert/strict";
import { idleState, CHANNEL } from "../shared.js";

const event = () => {
  const listeners = [];
  return { listeners, addListener: fn => listeners.push(fn) };
};
const turn = () => new Promise(resolve => setImmediate(resolve));
async function settle() { for (let i = 0; i < 8; i++) await turn(); }

async function fixture({ beforeCaptureReady = async () => {}, beforeViewerReady = async () => {}, onCapture = () => {} } = {}) {
  const local = { delay: 30 }, session = {};
  let offscreen = false, engine = idleState(), captures = 0, starts = 0, closes = 0;
  let captureStatus = "active";
  const tab = { id: 8, title: "Local test", url: "https://example.test/", active: true, windowId: 1 };
  const injections = [];
  const viewers = new Map();
  const removed = [];
  const storage = data => ({
    get: async key => ({ [key]: structuredClone(data[key]) }),
    set: async update => Object.assign(data, structuredClone(update)),
    remove: async key => { delete data[key]; },
  });
  const api = {
    runtime: {
      id: "test-id", getURL: name => `chrome-extension://test-id/${name}`,
      getContexts: async filter => {
        if (filter.contextTypes.includes("OFFSCREEN_DOCUMENT")) return offscreen ? [{}] : [];
        return [...viewers.values()].filter(tab => filter.tabIds.includes(tab.id) && filter.documentUrls.includes(tab.url));
      },
      onMessage: event(), onInstalled: event(), onStartup: event(),
      sendMessage: async message => {
        if (message.target === "control") return;
        if (!offscreen) throw new Error("No document");
        if (message.type === "START") {
          starts++;
          const data = message.data;
          await beforeCaptureReady();
          let viewerTabId = null;
          if (data.mode === "av") {
            const opened = await workerMessage("OPEN_STARTING_VIEWER", { sessionId: data.sessionId }, { url: api.runtime.getURL("offscreen.html") });
            if (!opened?.ok) return { ok: false, error: opened?.error };
            viewerTabId = opened.state.viewerTabId;
            await beforeViewerReady();
          }
          engine = { ...idleState(data.delay), ...data, viewerTabId, active: true, phase: "running" };
        }
        if (message.type === "STOP") engine = idleState(engine.delay);
        if (message.type === "INTERRUPT") engine = { ...engine, active: false, phase: "interrupted", error: message.reason };
        if (message.type === "DELAY") engine.delay = message.delay;
        if (message.type === "QUALITY") engine.quality = message.quality;
        return { ok: true, state: structuredClone(engine) };
      },
    },
    offscreen: { createDocument: async options => { assert.deepEqual(options.reasons, ["USER_MEDIA"]); offscreen = true; }, closeDocument: async () => { offscreen = false; closes++; } },
    tabCapture: {
      getMediaStreamId: async options => { assert.deepEqual(options, { targetTabId: 8 }); onCapture(viewers); captures++; return "id"; },
      getCapturedTabs: async () => captureStatus ? [{ tabId: 8, status: captureStatus }] : [],
      onStatusChanged: event(),
    },
    action: { onClicked: event(), setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
    storage: { local: storage(local), session: storage(session) },
    scripting: { executeScript: async options => {
      assert.deepEqual(options.target, { tabId: 8, frameIds: [0] });
      assert.match(options.func.name, /^(locatePlayer|releaseLocator|pickElement|cancelElementPicker)$/);
      injections.push({ name: options.func.name, args: options.args });
      return [{ result: options.func.name === "releaseLocator" ? undefined : {
        viewport: { width: 1600, height: 1000 }, rect: { x: 0.1, y: 0.1, width: 0.75, height: 0.675 } } }];
    } },
    tabs: { get: async id => { if (viewers.has(id)) return viewers.get(id); assert.equal(id, tab.id); return tab; },
      query: async () => [tab],
      create: async options => { const viewer = { id: 9, ...options }; viewers.set(9, viewer); return viewer; },
      update: async (id, options) => Object.assign(id === tab.id ? tab : viewers.get(id), options),
      captureVisibleTab: async () => "data:image/jpeg;base64,test",
      remove: async id => { removed.push(id); viewers.delete(id); }, onRemoved: event() },
    windows: { create: async () => { throw new Error("Must not create a standalone window"); } },
  };
  globalThis.chrome = api;
  const load = () => import(`../service-worker.js?instance=${crypto.randomUUID()}`);
  await load();
  async function workerMessage(type, data = {}, sender = { url: api.runtime.getURL("control.html") }) {
    return new Promise(resolve => {
      const fn = api.runtime.onMessage.listeners.at(-1);
      const handled = fn({ channel: CHANNEL, target: "worker", type, ...data }, { id: "test-id", ...sender }, resolve);
      if (!handled) resolve(undefined);
    });
  }
  return { api, local, session, tab, viewers, removed, injections, load, message: workerMessage, captures: () => captures, starts: () => starts, closes: () => closes, setCaptureStatus: value => { captureStatus = value; } };
}

test("popup starts its pinned tab; duplicate Start and worker restart keep the same capture", async () => {
  const f = await fixture();
  assert.equal(f.api.action.onClicked.listeners.length, 0);
  await Promise.all([f.message("START", { tabId: 8 }), f.message("START", { tabId: 8 })]);
  assert.equal(f.captures(), 1); assert.equal(f.starts(), 1);
  await f.load(); // Fresh worker globals, same browser contexts/session storage.
  const reply = await f.message("STATE");
  assert.equal(reply.state.active, true); assert.equal(reply.state.tabId, 8);
  assert.equal(f.captures(), 1);
  const stopped = await f.message("STOP");
  assert.equal(stopped.state.active, false); assert.equal(f.closes(), 1);
});

test("A/V mode creates one viewer, survives worker restart, and closing viewer releases capture", async () => {
  const f = await fixture();
  await f.message("MODE", { mode: "av" });
  const started = await f.message("START", { tabId: 8, mode: "av" });
  assert.equal(started.state.mode, "av");
  assert.equal(started.state.delay, 30);
  assert.equal(f.viewers.size, 1);
  assert.equal(f.viewers.get(9).active, true);
  assert.equal((await f.message("MODE", { mode: "audio" })).ok, false);
  await f.load();
  await f.message("START", { tabId: 8, mode: "av" });
  assert.equal(f.captures(), 1);
  f.viewers.delete(9);
  f.api.tabs.onRemoved.listeners.at(-1)(9);
  await settle();
  assert.equal((await f.message("STATE")).state.active, false);
  assert.equal(f.closes(), 1);
});

test("A/V creates the foreground viewer after acquisition and before waiting for player readiness", async () => {
  let signalCapture, resolveCapture, signalViewer, resolveViewer;
  const acquiring = new Promise(resolve => { signalCapture = resolve; });
  const captureReady = new Promise(resolve => { resolveCapture = resolve; });
  const opening = new Promise(resolve => { signalViewer = resolve; });
  const viewerReady = new Promise(resolve => { resolveViewer = resolve; });
  let viewersAtAuthorization;
  const f = await fixture({
    onCapture: viewers => { viewersAtAuthorization = viewers.size; },
    beforeCaptureReady: async () => { signalCapture(); await captureReady; },
    beforeViewerReady: async () => { signalViewer(); await viewerReady; },
  });
  const pending = f.message("START", { tabId: 8, mode: "av" });
  try {
    await acquiring;
    assert.equal(viewersAtAuthorization, 0);
    assert.equal(f.viewers.size, 0);
    resolveCapture();
    await Promise.race([opening, pending.then(() => assert.fail("START returned before the viewer was ready"))]);
    const viewer = f.viewers.get(9);
    assert.equal(viewer.active, true);
    assert.equal(viewer.windowId, f.tab.windowId);
    assert.equal(f.viewers.size, 1);
  } finally {
    resolveCapture();
    resolveViewer();
    await pending;
    await f.message("STOP");
  }
});

test("only the current viewer can adjust the shared settings, including rapid relative steps", async () => {
  const f = await fixture();
  const { state } = await f.message("START", { tabId: 8, mode: "av" });
  const sender = { url: f.viewers.get(9).url, tab: { id: 9 } };
  const send = (type, data) => f.message(type, { sessionId: state.sessionId, ...data }, sender);
  await f.load();
  await Promise.all([send("DELAY", { step: 0.1 }), send("DELAY", { step: 0.1 }), send("DELAY", { step: -0.5 })]);
  assert.equal(f.local.delay, 29.7);
  assert.equal((await send("DELAY", { delay: 150 })).state.delay, 150);
  assert.equal((await send("DELAY", { step: 0.5 })).state.delay, 150);
  assert.equal((await send("QUALITY", { quality: "1080p60" })).state.sessionId, state.sessionId);
  assert.deepEqual(f.local.videoOptions, { region: "player", quality: "1080p60" });
  assert.equal(f.captures(), 1);
  assert.equal((await f.message("DELAY", { sessionId: state.sessionId, delay: 1 }, { ...sender, tab: { id: 10 } })).ok, false);
  assert.equal(await send("STOP", {}), undefined);
  await f.message("STOP");
  await f.message("START", { tabId: 8, mode: "av" });
  assert.equal((await send("DELAY", { step: -0.1 })).ok, false);
  assert.equal(f.local.delay, 150);
});

test("late stopped event does not end a new active capture; real closure releases document", async () => {
  const f = await fixture();
  await f.message("START", { tabId: 8 });
  f.api.tabCapture.onStatusChanged.listeners[0]({ tabId: 8, status: "stopped" }); await settle();
  assert.equal((await f.message("STATE")).state.active, true);
  f.setCaptureStatus(null);
  f.api.tabs.onRemoved.listeners[0](8); await settle();
  const ended = await f.message("STATE");
  assert.equal(ended.state.phase, "interrupted"); assert.equal(ended.state.active, false);
  assert.equal(f.closes(), 1);
});

test("Stop closes only the session viewer when Edge hides tabs.Tab.url", async () => {
  const f = await fixture();
  await f.message("START", { tabId: 8, mode: "av" });
  f.api.tabs.get = async id => id === f.tab.id ? f.tab : { id };
  await f.message("STOP");
  assert.deepEqual(f.removed, [9]);

  await f.message("START", { tabId: 8, mode: "av" });
  f.viewers.get(9).url = "https://example.test/";
  await f.message("STOP");
  assert.deepEqual(f.removed, [9]);
});

test("settings survive worker restart; internal pages do not start capture", async () => {
  const f = await fixture();
  assert.equal((await f.message("DELAY", { delay: 1.24 })).state.delay, 1.2);
  await f.load();
  f.api.runtime.onStartup.listeners.at(-1)(); await settle();
  assert.equal((await f.message("STATE")).state.delay, 1.2);
  assert.equal((await f.message("START")).ok, false);
  f.tab.url = "chrome://extensions/";
  await f.message("START", { tabId: 8 });
  assert.equal(f.captures(), 0);
  assert.equal((await f.message("STATE")).state.phase, "error");
});

test("video choices persist; running capture rejects changes; manual selection binds to its source tab", async () => {
  const f = await fixture();
  await f.message("VIDEO_OPTIONS", { options: { quality: "1080p60", region: "player" } });
  f.tab.mutedInfo = { muted: true };
  await f.load();
  assert.equal((await f.message("STATE")).state.quality, "1080p60");
  const started = await f.message("START", { tabId: 8, mode: "av" });
  assert.equal(started.state.geometry.viewport.width, 1600);
  assert.equal(f.viewers.get(9).muted, true);
  assert.equal((await f.message("VIDEO_OPTIONS", { options: { quality: "720p30" } })).ok, false);
  await f.message("STOP");
  await f.message("CROP_PICKER", { tabId: 8 });
  const picker = f.session.cropPicker;
  const sender = { id: "test-id", url: f.api.runtime.getURL("crop.html") };
  const cropMessage = rect => new Promise(resolve => f.api.runtime.onMessage.listeners.at(-1)(
    { channel: CHANNEL, target: "worker", type: "CROP_SAVE", key: picker.key, rect }, sender, resolve));
  assert.equal((await cropMessage({ x: -1, y: 0, width: 1, height: 1 })).ok, false);
  const rect = { x: 0.1, y: 0.1, width: 0.8, height: 0.7 };
  assert.equal((await cropMessage(rect)).ok, true);
  assert.equal(f.session.manualCrop.tabId, 8);
  assert.deepEqual(f.session.manualCrop.rect, rect);
  assert.equal(f.session.cropPicker, undefined);
});

test("element picker prepares a region without starting capture or opening a viewer", async () => {
  const f = await fixture();
  await f.message("MODE", { mode: "av" });
  await f.message("VIDEO_OPTIONS", { options: { region: "element" } });
  const pick = () => f.message("ELEMENT_PICKER", { tabId: f.tab.id });
  assert.equal((await pick()).state.active, false);
  assert.equal((await f.message("CANCEL_ELEMENT_PICKER", { tabId: f.tab.id })).state.active, false);
  assert.deepEqual(f.injections.map(call => call.name), ["pickElement", "cancelElementPicker"]);
  assert.equal(f.captures(), 0);
  assert.equal(f.viewers.size, 0);
  await f.load();
  const started = await f.message("START", { tabId: f.tab.id });
  assert.equal(started.state.region, "element");
  assert.equal(f.injections.at(-1).args[1], "element");
  assert.equal(f.captures(), 1);
  assert.equal((await pick()).ok, false);
  await f.message("STOP");
});
