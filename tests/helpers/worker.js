import assert from "node:assert/strict";
import { idleState, CHANNEL } from "../../shared.js";

const event = () => {
  const listeners = [];
  return { listeners, addListener: fn => listeners.push(fn) };
};
const turn = () => new Promise(resolve => setImmediate(resolve));
export async function settle() { for (let i = 0; i < 8; i++) await turn(); }

export async function fixture({ beforeCaptureReady = async () => {}, beforeViewerReady = async () => {},
  onCapture = () => {}, onEngineMessage = () => {} } = {}) {
  const local = { delay: 30 }, session = {};
  let offscreen = false, engine = idleState(), captures = 0, starts = 0, closes = 0;
  let captureStatus = "active";
  const tab = { id: 8, title: "Local test", url: "https://example.test/", active: true, windowId: 1 };
  const injections = [];
  const viewers = new Map();
  const removed = [];
  const storage = data => ({
    get: async key => Array.isArray(key) ? Object.fromEntries(key.map(k => [k, structuredClone(data[k])])) : ({ [key]: structuredClone(data[key]) }),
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
        onEngineMessage(message, viewers);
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
        if (message.type === "SWITCH_TO_AUDIO") {
          engine = { ...engine, mode: "audio", viewerTabId: null, notice: "已切回纯音频模式。" };
        }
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
      update: async (id, options) => {
        const target = id === tab.id ? tab : viewers.get(id);
        if ("muted" in options) target.mutedInfo = { muted: options.muted };
        return Object.assign(target, options);
      },
      captureVisibleTab: async () => "data:image/jpeg;base64,test",
      remove: async id => { removed.push(id); viewers.delete(id); }, onRemoved: event() },
    windows: { create: async () => { throw new Error("Must not create a standalone window"); } },
  };
  globalThis.chrome = api;
  const load = () => import(`../../service-worker.js?instance=${crypto.randomUUID()}`);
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
