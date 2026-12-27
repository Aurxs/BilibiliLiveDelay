import { bufferLabel, installControls } from "./playback-ui.js";
import { renderError } from "./error-display.js";
import {
  CHANNEL, DEFAULT_DELAY, STANDARD_MAX_DELAY,
  delayRangeMax, delayRangeStep, effectiveDelayRange, errorText, idleState, normalizeDelay, normalizeDelayRange,
} from "./shared.js";
import { elementPickerStatus } from "./element-picker.js";
import { VIDEO_PRESETS, videoOptions } from "./video-options.js";
import { createPicker } from "./picker.js";
import { isBiliRoom, biliPlacement } from "./bili-room.js";
import { checkForUpdate } from "./release-update.js";

installControls();
const $ = id => document.getElementById(id);
// In an unpacked install Chrome can serve new popup files while the registered
// manifest and service worker still describe a previous build.
const inlineRegistered = chrome.runtime.getManifest().web_accessible_resources
  ?.some(rule => rule.resources.includes("bili-inline.js"));
const modeButtons = document.querySelectorAll("#mode button[data-mode]");
const placementButtons = document.querySelectorAll("#bili-placement button[data-placement]");
const rangeButtons = document.querySelectorAll(".range-switch button[data-range]");
const stepButtons = document.querySelectorAll(".fine-controls button[data-step]");
const labels = { idle: "未启动", capturing: "正在捕获", running: "正常运行", interrupted: "捕获中断", error: "发生错误" };
let state = idleState();
let busy = false;
let opening = false;
let stopping = false;
let adjusting = false;
let editingInput = false;
let editVersion = 0;
let delayTimer;
let pendingDelay = null;
let delaySending = false;
let currentDelay = DEFAULT_DELAY;
let savedRange = "default";
let uiError = "";
let displayedError = "";
let refreshError = "";
let refreshFailures = 0;
let refreshing = false;
let selectedTab = null;
let selectingTab = true;
let pickerStatus = null;
let pickerRequest = null;
let pendingOptions = null;
const regionPicker = createPicker($("region"), {
  player: { label: "自动识别播放器" }, element: { label: "点选网页组件" },
  manual: { label: "手动框选" }, tab: { label: "整个标签页" },
}, "player", value => saveVideoOption("region", value));
const qualityPicker = createPicker($("quality"), VIDEO_PRESETS, "720p30", value => saveVideoOption("quality", value));
chrome.storage.local.get("delayRange").then(({ delayRange }) => {
  savedRange = normalizeDelayRange(delayRange);
  render();
}).catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.delayRange) {
    savedRange = normalizeDelayRange(changes.delayRange.newValue);
    render();
  }
});
const targetReady = chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => {
  selectedTab = tabs[0] || null;
}).catch(error => { uiError = errorText(error, "[UI-003] 无法读取当前标签页。"); }).finally(() => {
  selectingTab = false;
  render();
});

async function send(type, data = {}) {
  const reply = await chrome.runtime.sendMessage({ channel: CHANNEL, target: "worker", type, ...data });
  if (!reply?.ok) throw new Error(reply?.error || "[UI-001] 后台没有响应，请回到网页点击扩展图标重试。");
  return reply.state;
}

function render(next = state) {
  if (next) state = next;
  const tabTitle = state.active ? state.tabTitle : selectedTab?.title || state.tabTitle;
  $("tab-title").textContent = tabTitle || (selectingTab ? "正在读取当前标签页…" : "尚未选择");
  $("tab-title").title = tabTitle || "";
  const av = state.mode === "av";
  const left = state.pauseRemaining || state.bufferRemaining;
  const status = state.userPaused ? "已暂停" : state.blocked ? "等待播放"
    : state.active && left > .05 ? (av ? bufferLabel(left, state.pauseRemaining) : "音频缓冲 · " + left.toFixed(1) + " 秒")
    : labels[state.phase] || "未启动";
  $("status-label").textContent = status;
  $("status-dot").className = "dot " + state.phase;
  const detail = state.active && !state.userPaused && state.notice !== status ? state.notice : "";
  $("status-detail").textContent = detail;
  $("status-detail").hidden = !detail;
  if (!adjusting && pendingDelay === null && !delaySending) showDelay(state.delay);
  else applyRangeUI(currentDelay);
  $("start").disabled = busy || stopping || state.active || selectingTab;
  $("stop").disabled = stopping || (busy && !opening) || !state.active;
  $("delay-slider").disabled = busy;
  $("delay-value").disabled = busy;
  const currentMode = state.mode || "audio";
  for (const button of modeButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === currentMode));
    button.disabled = busy || state.active;
  }
  const options = videoOptions(state);
  const range = effectiveDelayRange(savedRange, currentDelay);
  $("video-settings").hidden = !av;
  const bili = av && isBiliRoom(selectedTab?.url) && (!state.active || state.tabId === selectedTab.id) && !(state.active && state.alignAudio);
  const stale = !state.active && bili && (!inlineRegistered || state.inlineRegion !== "player");
  $("reload-extension").hidden = !stale;
  if (stale) $("start").disabled = true;
  $("bili-field").hidden = !bili || options.region !== "player";
  const placement = state.active ? (state.inline ? "inline" : "tab") : biliPlacement(state.biliPlacement);
  for (const button of placementButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.placement === placement));
    button.disabled = busy || state.active || stale;
  }
  qualityPicker.setValue((pendingOptions ?? options).quality);
  regionPicker.setValue((pendingOptions ?? options).region);
  qualityPicker.setDisabled(!av || busy || state.active);
  regionPicker.setDisabled(!av || busy || state.active);
  const elementMode = av && options.region === "element";
  if (elementMode && !state.active && selectedTab?.id != null) {
    if (!pickerRequest) {
      const request = chrome.scripting.executeScript({ target: { tabId: selectedTab.id, frameIds: [0] }, func: elementPickerStatus })
        .then(results => results[0]?.result).catch(() => null);
      pickerRequest = request;
      void request.then(status => {
        if (pickerRequest === request) {
          pickerStatus = status || { picking: false, selected: false };
          render();
        }
      });
    }
  } else { pickerRequest = null; pickerStatus = null; }
  $("pick-region").hidden = !elementMode && options.region !== "manual";
  let pickLabel = "框选区域";
  if (elementMode) {
    pickLabel = pickerStatus?.selected ? "重选组件" : "在网页中点选组件";
    if (pickerStatus?.picking) pickLabel = "取消选择";
    if (!pickerStatus || pickerStatus.picking) $("start").disabled = true;
  }
  $("pick-region").textContent = pickLabel;
  $("pick-region").disabled = busy || state.active || selectingTab || (elementMode && !pickerStatus);
  const metrics = [
    state.sourceWidth && `源 ${state.sourceWidth}×${state.sourceHeight}`,
    state.cropWidth && !state.inline && `选区 ${state.cropWidth}×${state.cropHeight}`,
    state.outputWidth && `画布 ${state.outputWidth}×${state.outputHeight}`,
    state.outputFps && state.outputFps.toFixed(1) + " fps",
    state.encodedMbps && state.encodedMbps.toFixed(1) + " Mbps",
    state.bufferedSeconds && "缓冲 " + state.bufferedSeconds.toFixed(1) + " 秒",
  ].filter(Boolean);
  $("video-format").hidden = !av || !metrics.length || !state.active;
  $("video-format").textContent = metrics.join(" · ");
  $("align-in-viewer").hidden = !state.active || av;
  $("align-in-viewer").disabled = busy || selectingTab;
  $("switch-audio").hidden = !state.active || !av || !state.alignAudio;
  $("switch-audio").disabled = busy;
  $("open-viewer").hidden = !state.active || !av || !Number.isInteger(state.viewerTabId);
  for (const button of rangeButtons) button.disabled = busy;
  updateStepButtons(delayRangeMax(range));
  const message = uiError || state.error || refreshError;
  if (message !== displayedError) {
    displayedError = message;
    renderError($("error"), message);
  }
}

function applyRangeUI(value) {
  const range = effectiveDelayRange(savedRange, value);
  const max = delayRangeMax(range);
  const slider = $("delay-slider");
  slider.max = String(max);
  slider.step = String(delayRangeStep(range));
  slider.style.setProperty("--progress", 100 * value / max + "%");
  slider.title = `0 至 ${max} 秒`;
  for (const button of rangeButtons) button.setAttribute("aria-pressed", String(button.dataset.range === range));
  return range;
}

function updateStepButtons(max) {
  for (const button of stepButtons) {
    const step = Number(button.dataset.step);
    button.disabled = busy || (step < 0 ? currentDelay <= 0 : currentDelay >= max);
  }
}

function showDelay(value) {
  currentDelay = normalizeDelay(value);
  const range = applyRangeUI(currentDelay);
  $("delay-slider").value = currentDelay;
  if (!editingInput) $("delay-value").value = currentDelay.toFixed(1);
  updateStepButtons(delayRangeMax(range));
}

async function command(type) {
  if (type === "STOP" && opening && !stopping) {
    stopping = true;
    render();
    try { render(await send("STOP")); }
    catch (error) { uiError = errorText(error, "[UI-010] 未能停止启动中的采集。"); }
    finally { stopping = false; render(); }
    return;
  }
  if (busy || stopping) return;
  opening = type === "START" || type === "ALIGN_IN_VIEWER";
  busy = true;
  uiError = "";
  render();
  try {
    // Commit the last slider edit before starting/stopping.
    await flushDelay();
    if (type === "START" || type === "ALIGN_IN_VIEWER" || type.endsWith("_PICKER")) {
      await targetReady;
      if (!Number.isInteger(selectedTab?.id)) throw new Error("[UI-002] 请在直播网页上点击扩展图标，再点击开始延迟。");
    }
    if (type === "CANCEL_ELEMENT_PICKER") {
      await cancelPendingPick();
      return;
    }
    render(await send(type, type === "START" ? { tabId: selectedTab.id, mode: state.mode || "audio" }
      : type === "ALIGN_IN_VIEWER" || type.endsWith("_PICKER") ? { tabId: selectedTab.id } : {}));
    if (type === "ELEMENT_PICKER") window.close();
  } catch (error) { uiError = errorText(error, "[UI-004] 无法执行面板操作。"); }
  finally { busy = opening = false; render(); }
}

async function cancelPendingPick() {
  const status = await pickerRequest;
  if (!status?.picking) return;
  await send("CANCEL_ELEMENT_PICKER", { tabId: selectedTab.id });
  pickerRequest = null;
  pickerStatus = null;
}

function queueDelay(value, defer = false) {
  ++editVersion;
  pendingDelay = normalizeDelay(value);
  showDelay(pendingDelay);
  clearTimeout(delayTimer);
  if (defer || adjusting) return; // Dragging previews only; commit on release.
  delayTimer = setTimeout(() => { void flushDelay(); }, 120);
}

async function flushDelay() {
  clearTimeout(delayTimer);
  // One in-flight update; subsequent slider edits coalesce to their latest value.
  if (delaySending) {
    await delaySending;
    return flushDelay();
  }
  if (pendingDelay === null) return;
  const delay = pendingDelay;
  pendingDelay = null;
  delaySending = (async () => {
    try { uiError = ""; render(await send("DELAY", { delay })); }
    catch (error) { uiError = errorText(error, "[UI-005] 延迟设置未保存。"); }
  })();
  await delaySending;
  delaySending = false;
  if (pendingDelay !== null) return flushDelay();
  render();
}

$("start").addEventListener("click", () => void command("START"));
$("reload-extension").addEventListener("click", async () => {
  if (!busy && !state.active && !(await send("STATE")).active) chrome.runtime.reload();
});
$("stop").addEventListener("click", () => void command("STOP"));
$("align-in-viewer").addEventListener("click", () => void command("ALIGN_IN_VIEWER"));
$("switch-audio").addEventListener("click", () => void command("SWITCH_TO_AUDIO"));
$("open-viewer").addEventListener("click", () => void command("OPEN_VIEWER"));
$("pick-region").addEventListener("click", () => {
  if (state.region !== "element") return void command("CROP_PICKER");
  void command(pickerStatus?.picking ? "CANCEL_ELEMENT_PICKER" : "ELEMENT_PICKER");
});
for (const button of placementButtons) button.addEventListener("click", async () => {
  const placement = button.dataset.placement;
  if (busy || state.active || $("bili-field").hidden || placement === biliPlacement(state.biliPlacement)) return;
  busy = true;
  uiError = "";
  const previous = state.biliPlacement;
  render({ ...state, biliPlacement: placement });
  try {
    render(await send("BILI_PLACEMENT", { placement }));
  } catch (error) {
    state.biliPlacement = previous;
    uiError = errorText(error, "[UI-009] 播放位置未保存。");
  }
  finally { busy = false; render(); }
});
async function saveVideoOption(id, value) {
  if (busy || state.active) return;
  ++editVersion;
  const options = { ...videoOptions(state), [id]: value };
  pendingOptions = options;
  busy = true; uiError = ""; render();
  try {
    if (id === "region") await cancelPendingPick();
    render(await send("VIDEO_OPTIONS", { options }));
  }
  catch (error) { uiError = errorText(error, "[UI-006] 采集设置未保存。"); }
  finally { pendingOptions = null; busy = false; render(); }
}
for (const button of modeButtons) button.addEventListener("click", async () => {
  const mode = button.dataset.mode;
  if (busy || state.active || mode === (state.mode || "audio")) return;
  busy = true;
  render();
  try {
    await cancelPendingPick();
    render(await send("MODE", { mode }));
  } catch (error) { uiError = errorText(error, "[UI-007] 模式切换失败。"); }
  finally { busy = false; render(); }
});
function setRange(next) {
  savedRange = normalizeDelayRange(next);
  void chrome.storage.local.set({ delayRange: savedRange }).catch(() => {});
  if (savedRange === "default" && currentDelay > STANDARD_MAX_DELAY) {
    queueDelay(STANDARD_MAX_DELAY, true);
    void flushDelay();
  }
  render();
}

function commitDelayInput() {
  if (!editingInput) return;
  editingInput = false;
  const raw = $("delay-value").value.trim();
  const parsed = Number(raw);
  if (!raw || !Number.isFinite(parsed)) {
    $("delay-value").value = currentDelay.toFixed(1);
    return;
  }
  const next = normalizeDelay(parsed);
  if (next > STANDARD_MAX_DELAY && savedRange !== "extended") {
    savedRange = "extended";
    void chrome.storage.local.set({ delayRange: savedRange }).catch(() => {});
  }
  queueDelay(next, true);
  void flushDelay();
  render();
}

for (const button of rangeButtons) {
  button.addEventListener("click", () => setRange(button.dataset.range));
}
for (const button of stepButtons) {
  button.addEventListener("click", () => {
    const step = Number(button.dataset.step);
    const max = delayRangeMax(effectiveDelayRange(savedRange, currentDelay));
    queueDelay(Math.min(max, Math.max(0, currentDelay + step)));
  });
}
$("delay-value").addEventListener("focus", event => {
  editingInput = true;
  event.target.select();
});
$("delay-value").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    commitDelayInput();
    event.target.blur();
  } else if (event.key === "Escape") {
    event.preventDefault();
    editingInput = false;
    event.target.value = currentDelay.toFixed(1);
    event.target.blur();
  }
});
$("delay-value").addEventListener("blur", () => commitDelayInput());
$("delay-slider").addEventListener("pointerdown", () => { adjusting = true; });
$("delay-slider").addEventListener("input", event => queueDelay(Number(event.target.value), true));
window.addEventListener("pointerup", () => { adjusting = false; void flushDelay(); });
window.addEventListener("pointercancel", () => { adjusting = false; void flushDelay(); });
$("delay-slider").addEventListener("change", () => { adjusting = false; void flushDelay(); });

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id === chrome.runtime.id && message?.channel === CHANNEL && message.target === "control" && message.type === "STATE_CHANGED") render(message.state);
});

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  const version = editVersion;
  try {
    const next = await send("STATE");
    refreshFailures = 0;
    refreshError = "";
    if (!busy && version === editVersion && !delaySending && pendingDelay === null) render(next);
  } catch (error) {
    // A worker can wake up or a session can close between polls.
    if (++refreshFailures >= 3) {
      refreshError = errorText(error, "[UI-008] 无法读取扩展状态。");
      render();
    }
  } finally { refreshing = false; }
}

// Poll only while this UI is open. Audio playback never depends on this timer.
void refresh();
void checkForUpdate($("update-link")).catch(() => {});
const refreshTimer = setInterval(() => { void refresh(); }, 250);
window.addEventListener("pagehide", () => {
  commitDelayInput();
  clearInterval(refreshTimer);
  clearTimeout(delayTimer);
  if (pendingDelay !== null) {
    void chrome.runtime.sendMessage({ channel: CHANNEL, target: "worker", type: "DELAY", delay: pendingDelay }).catch(() => {});
  }
});
render();
