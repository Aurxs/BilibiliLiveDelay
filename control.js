import {
  CHANNEL, DEFAULT_DELAY, STANDARD_MAX_DELAY,
  delayRangeMax, delayRangeStep, effectiveDelayRange, idleState, normalizeDelay, normalizeDelayRange,
} from "./shared.js";
import { videoOptions } from "./video-options.js";
import { checkForUpdate } from "./release-update.js";

const $ = id => document.getElementById(id);
const modeButtons = document.querySelectorAll("#mode button[data-mode]");
const rangeButtons = document.querySelectorAll(".range-switch button[data-range]");
const stepButtons = document.querySelectorAll(".fine-controls button[data-step]");
const labels = { idle: "未启动", capturing: "正在捕获", running: "正常运行", interrupted: "捕获中断", error: "发生错误" };
let state = idleState();
let busy = false;
let adjusting = false;
let editingInput = false;
let editVersion = 0;
let delayTimer;
let pendingDelay = null;
let delaySending = false;
let currentDelay = DEFAULT_DELAY;
let savedRange = "default";
let uiError = "";
let selectedTab = null;
let selectingTab = true;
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
}).catch(error => { uiError = error.message; }).finally(() => {
  selectingTab = false;
  render();
});

async function send(type, data = {}) {
  const reply = await chrome.runtime.sendMessage({ channel: CHANNEL, target: "worker", type, ...data });
  if (!reply?.ok) throw new Error(reply?.error || "后台没有响应，请回到网页点击扩展图标重试。");
  return reply.state;
}

function render(next = state) {
  if (next) state = next;
  const tabTitle = state.active ? state.tabTitle : selectedTab?.title || state.tabTitle;
  $("tab-title").textContent = tabTitle || (selectingTab ? "正在读取当前标签页…" : "尚未选择");
  $("tab-title").title = tabTitle || "";
  const pausing = state.phase === "running" && state.pauseRemaining > 0.02;
  $("status-label").textContent = pausing ? "暂停输出 · 正在增加延迟" : labels[state.phase] || "未启动";
  $("status-dot").className = `dot ${state.phase}`;
  const buffering = state.bufferRemaining > 0.15;
  const av = state.mode === "av";
  const detail = state.notice || (state.active
    ? pausing ? `直播继续缓存，约 ${state.pauseRemaining.toFixed(1)} 秒后自动恢复${av ? "音画" : "声音"}。`
      : buffering ? `正在填充${av ? "音画" : "音频"}缓冲，预计还需 ${state.bufferRemaining.toFixed(1)} 秒。`
      : state.transitionRemaining > 0.01 ? "正在切换到已有音频缓冲，不改变播放速度。"
        : av ? `输出 ${state.outputWidth || state.width || "—"} × ${state.outputHeight || state.height || "—"} · 实测 ${state.outputFps?.toFixed(1) ?? "—"}fps` : ""
    : "");
  $("status-detail").textContent = detail;
  $("status-detail").hidden = !detail;
  if (!adjusting && pendingDelay === null && !delaySending) showDelay(state.delay);
  else applyRangeUI(currentDelay);
  $("start").disabled = busy || state.active || selectingTab;
  $("stop").disabled = busy || !state.active;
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
  $("quality").value = options.quality;
  $("region").value = options.region;
  $("quality").disabled = $("region").disabled = busy || state.active;
  $("pick-region").hidden = options.region !== "manual";
  $("pick-region").disabled = busy || state.active || selectingTab;
  $("video-format").hidden = !state.active && !(state.phase === "error" && state.captureWidth);
  $("video-format").textContent = `${state.sourceWidth ? `播放器源 ${state.sourceWidth}×${state.sourceHeight} · ` : ""}`
    + `${state.cropWidth ? `采集区域 ${state.cropWidth}×${state.cropHeight}` : `网页采集 ${state.captureWidth || "—"}×${state.captureHeight || "—"}`}`
    + `${state.videoBitrate ? ` · 目标编码 ${(state.videoBitrate / 1_000_000).toFixed(0)}Mbps` : ""}`;
  if (state.encodedMbps) $("video-format").textContent += ` · 数据平均 ${state.encodedMbps.toFixed(1)}Mbps`;
  if (state.bufferedSeconds) $("video-format").textContent += ` · 缓冲 ${state.bufferedSeconds.toFixed(1)}秒`;
  $("open-viewer").hidden = !state.active || !av;
  $("long-delay-hint").hidden = !(av && (range === "extended" || currentDelay > STANDARD_MAX_DELAY) && options.quality.startsWith("1080p"));
  for (const button of rangeButtons) button.disabled = busy;
  updateStepButtons(delayRangeMax(range));
  $("error").textContent = uiError || state.error || "";
  $("error").hidden = !$("error").textContent;
}

function applyRangeUI(value) {
  const range = effectiveDelayRange(savedRange, value);
  const max = delayRangeMax(range);
  const slider = $("delay-slider");
  slider.max = String(max);
  slider.step = String(delayRangeStep(range));
  $("range-max-label").textContent = `${max} 秒`;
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
  if (busy) return;
  busy = true;
  uiError = "";
  render();
  try {
    // Commit the last slider edit before starting/stopping.
    await flushDelay();
    if (type === "START" || type === "CROP_PICKER") {
      await targetReady;
      if (!Number.isInteger(selectedTab?.id)) throw new Error("请在直播网页上点击扩展图标，再点击开始延迟。");
    }
    render(await send(type, type === "START" ? { tabId: selectedTab.id, mode: state.mode || "audio" }
      : type === "CROP_PICKER" ? { tabId: selectedTab.id } : {}));
  } catch (error) { uiError = error.message; }
  finally { busy = false; render(); }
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
    catch (error) { uiError = error.message; }
  })();
  await delaySending;
  delaySending = false;
  if (pendingDelay !== null) return flushDelay();
  render();
}

$("start").addEventListener("click", () => void command("START"));
$("stop").addEventListener("click", () => void command("STOP"));
$("open-viewer").addEventListener("click", () => void command("OPEN_VIEWER"));
$("pick-region").addEventListener("click", () => void command("CROP_PICKER"));
for (const id of ["quality", "region"]) $(id).addEventListener("change", async () => {
  if (busy || state.active) return;
  const options = { quality: $("quality").value, region: $("region").value };
  busy = true; uiError = ""; render();
  try { render(await send("VIDEO_OPTIONS", { options })); }
  catch (error) { uiError = error.message; }
  finally { busy = false; render(); }
});
for (const button of modeButtons) button.addEventListener("click", async () => {
  const mode = button.dataset.mode;
  if (busy || state.active || mode === (state.mode || "audio")) return;
  busy = true;
  render();
  try { render(await send("MODE", { mode })); } catch (error) { uiError = error.message; }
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
  const version = editVersion;
  try {
    const next = await send("STATE");
    if (!busy && version === editVersion && !delaySending && pendingDelay === null) render(next);
  } catch (error) { uiError = error.message; render(); }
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
