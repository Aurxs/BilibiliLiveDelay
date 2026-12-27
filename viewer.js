import { bufferLabel, createDelayStrip, installControls, updateProgress } from "./playback-ui.js";
import { renderError } from "./error-display.js";
import {
  AV_CHANNEL, CHANNEL, STANDARD_MAX_DELAY,
  delayRangeMax, delayRangeStep, effectiveDelayRange, errorText, normalizeDelayRange, setText, setHidden,
} from "./shared.js";
import { AVPlayback, freezeFrame } from "./av-playback.js";

installControls();
const $ = id => document.getElementById(id);
const sessionId = location.hash.slice(1);
const channel = new BroadcastChannel(AV_CHANNEL(sessionId));
let configured = false;
let lastReport = 0;
let ended = false;
let currentDelay = 30;
let savedRange = "default";
const video = $("video");
let rateStart, rateBytes = 0, mbps;
const metrics = ["缓冲位置差 ", "", "码率 "].map(label => {
  const item = document.createElement("span");
  $("detail").append(item);
  return value => {
    setHidden(item, value == null);
    if (value != null) setText(item, label + value);
  };
});
let format = {}, fps = null, sampleTime = performance.now(), sampleFrames = 0;
const playback = new AVPlayback($("video"), {
  onStatus: state => {
    const now = performance.now();
    const quality = $("video").getVideoPlaybackQuality();
    const displayed = quality.totalVideoFrames - quality.droppedVideoFrames;
    if ($("video").paused || !playback.started) { sampleTime = now; sampleFrames = displayed; fps = null; }
    else if (now - sampleTime >= 3000) {
      fps = Math.max(0, (displayed - sampleFrames) * 1000 / (now - sampleTime));
      sampleTime = now; sampleFrames = displayed;
    }
    const { userPaused, blocked, pauseRemaining, bufferRemaining } = state;
    const left = pauseRemaining || bufferRemaining;
    const waiting = left > .05;
    const mode = userPaused ? "paused" : blocked ? "blocked" : waiting ? "capturing" : state.phase;
    setPhase(mode, ({ running: "播放中", paused: "已暂停", blocked: "等待播放", capturing: "缓冲中", interrupted: "等待恢复" })[mode]);
    freezeFrame(video, $("freeze"), userPaused);
    setHidden($("overlay"), mode === "running");
    setHidden($("play"), !blocked && !userPaused);
    setHidden($("progress"), mode !== "capturing");
    setHidden($("status"), mode === "capturing" && waiting);
    updateIcon("pause", userPaused, userPaused ? "继续播放" : "暂停延迟播放");
    if (mode !== "running") {
      setText($("play"), userPaused ? "继续播放" : "播放声音与画面");
      setText($("status"), userPaused ? "已暂停" : blocked ? "等待播放"
        : waiting ? bufferLabel(left, pauseRemaining) : mode === "interrupted" ? "正在恢复画面…" : "正在等待直播画面…");
      if (waiting) updateProgress($("bar"), left, playback.delay);
    }
    const width = video.videoWidth || format.width, height = video.videoHeight || format.height;
    if (!lastReport || now - lastReport > 500) {
      setHidden($("detail"), !state.bufferedSeconds);
      metrics[0]((state.actualDelay ?? state.bufferedSeconds).toFixed(1) + " 秒");
      const size = width && height ? width + " × " + height : "";
      metrics[1]([size, fps != null ? fps.toFixed(1) + " fps" : ""].filter(Boolean).join(" · ") || null);
      metrics[2](mbps != null ? mbps.toFixed(2) + " Mbps" : null);
      lastReport = now;
      channel.postMessage({ type: "STATUS", ...state, outputFps: fps, outputWidth: width, outputHeight: height });
    }
  },
  onError: error => {
    terminal(error, true);
    channel.postMessage({ type: "ERROR", error });
  },
});

function setPhase(mode, label) {
  const phase = $("phase");
  if (phase.dataset.state !== mode) phase.dataset.state = mode;
  setText(phase, label);
}

function terminal(message, failure = false) {
  clearInterval(hello);
  clearTimeout(hideTimer);
  setPanel(false);
  freezeFrame(video, $("freeze"), false);
  $("status").hidden = false;
  $("quick-controls").hidden = $("progress").hidden = $("play").hidden = true;
  $("overlay").hidden = false;
  $("detail").textContent = "";
  setPhase(failure ? "error" : "idle", failure ? "播放中断" : "已停止");
  if (failure) renderError($("status"), message);
  else $("status").textContent = message;
}

function updateIcon(id, alternate, label) {
  const button = $(id);
  if (button.dataset.alternate === String(alternate)) return;
  button.dataset.alternate = String(alternate);
  button.setAttribute("aria-label", label);
  button.title = label + ({ pause: "（空格）", fullscreen: "（F）" }[id] || "");
  const paths = button.querySelectorAll("path");
  paths[paths.length - 2].toggleAttribute("hidden", alternate);
  paths[paths.length - 1].toggleAttribute("hidden", !alternate);
}

const panel = $("quick-settings");
const strip = createDelayStrip(document.querySelector(".delay-strip"), send, panel);
const rangeButtons = document.querySelectorAll(".range-switch button[data-range]");
chrome.storage.local.get("delayRange").then(({ delayRange }) => {
  savedRange = normalizeDelayRange(delayRange);
  showDelay(currentDelay);
}).catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.delayRange) {
    savedRange = normalizeDelayRange(changes.delayRange.newValue);
    showDelay(currentDelay);
  }
});

function showDelay(value) {
  currentDelay = value;
  const range = effectiveDelayRange(savedRange, value);
  for (const button of rangeButtons) button.setAttribute("aria-pressed", String(button.dataset.range === range));
  setText($("range-max-label"), delayRangeMax(range) + " 秒");
  strip.setRange(delayRangeMax(range), delayRangeStep(range));
  strip.update(value, format.quality);
}

function showQuality(quality) {
  format.quality = quality;
  strip.update(currentDelay, quality);
}

async function send(type, options) {
  $("control-error").hidden = true;
  try {
    const reply = await chrome.runtime.sendMessage({ channel: CHANNEL, target: "worker", type, sessionId, ...options });
    if (!reply?.ok) throw new Error(reply?.error || "[VIEW-001] 设置未保存，请重试。");
    if (type === "DELAY" && Number.isFinite(reply.state?.delay)) showDelay(reply.state.delay);
    if (type === "QUALITY" && reply.state?.quality) showQuality(reply.state.quality);
    return true;
  } catch (error) {
    renderError($("control-error"), errorText(error, "[VIEW-003] 播放页设置未保存。"));
    showDelay(playback.delay);
    return false;
  }
}

for (const button of rangeButtons) button.addEventListener("click", () => {
  savedRange = normalizeDelayRange(button.dataset.range);
  void chrome.storage.local.set({ delayRange: savedRange }).catch(() => {});
  if (savedRange === "default" && playback.delay > STANDARD_MAX_DELAY) {
    showDelay(STANDARD_MAX_DELAY);
    void send("DELAY", { delay: STANDARD_MAX_DELAY });
  } else {
    showDelay(currentDelay);
  }
});
function positionPanel() {
  const controls = $("quick-controls").getBoundingClientRect();
  const anchor = strip.trigger.getBoundingClientRect();
  const offset = controls.right - anchor.left - anchor.width / 2 - panel.offsetWidth / 2;
  panel.style.right = Math.max(8, Math.min(controls.width - panel.offsetWidth - 8, offset)) + "px";
}
function setPanel(open) {
  if (!open) strip.quality.close();
  panel.inert = !open;
  panel.hidden = !open;
  strip.trigger.setAttribute("aria-expanded", String(open));
  if (open) {
    positionPanel();
    strip.slider.focus({ preventScroll: true });
  }
}
strip.trigger.addEventListener("click", () => setPanel(panel.hidden));
window.addEventListener("resize", () => { if (!panel.hidden) positionPanel(); });
for (const type of ["pointerdown", "focusin"]) document.addEventListener(type, event => {
  if (!panel.hidden && !event.target.closest("#quick-settings, .delay-steps")) setPanel(false);
  if (type === "pointerdown" && !event.target.closest("#control-error")) $("control-error").hidden = true;
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || panel.hidden) return;
  event.preventDefault();
  setPanel(false);
  strip.trigger.focus({ preventScroll: true });
});

let hideTimer;
function wake() {
  if (!document.fullscreenElement) return;
  $("stage").toggleAttribute("data-awake", true);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => $("stage").removeAttribute("data-awake"), 2500);
}
document.addEventListener("fullscreenchange", () => {
  setPanel(false);
  const full = document.fullscreenElement === $("stage");
  (full ? $("stage") : $("viewer-footer")).append($("quick-controls"));
  updateIcon("fullscreen", full, full ? "退出全屏" : "全屏");
  if (full) wake();
  else {
    clearTimeout(hideTimer);
    $("stage").removeAttribute("data-awake");
  }
});
$("stage").addEventListener("pointermove", wake);
$("stage").addEventListener("pointerdown", wake);
$("pause").onclick = () => playback.setUserPaused(!playback.userPaused);
$("mute").onclick = () => {
  if (video.volume === 0) { video.volume = 1; video.muted = false; }
  else video.muted = !video.muted;
};
$("volume").oninput = event => {
  video.volume = event.target.valueAsNumber;
  video.muted = false;
};
video.addEventListener("volumechange", () => {
  const silent = video.muted || !video.volume;
  $("volume").value = silent ? 0 : video.volume;
  $("volume").style.setProperty("--progress", 100 * Number($("volume").value) + "%");
  updateIcon("mute", silent, silent ? "取消静音" : "静音");
});
video.ondblclick = () => $("fullscreen").click();
document.addEventListener("keydown", event => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      event.target.closest("input,select,button,summary") || $("quick-controls").hidden) return;
  if (!["Space", "KeyF"].includes(event.code)) return;
  event.preventDefault();
  wake();
  $(event.code === "Space" ? "pause" : "fullscreen").click();
});
$("switch-audio").addEventListener("click", async () => {
  $("switch-audio").disabled = true;
  const switched = await send("SWITCH_TO_AUDIO");
  if (!switched) $("switch-audio").disabled = false;
});

channel.onmessage = async ({ data }) => {
  if (ended) return;
  if (data.type === "CONFIG" && !configured) {
    configured = true;
    format = data;
    $("title").textContent = $("title").title = document.title = data.tabTitle;
    playback.maxQueuedBytes = Math.max(16 * 1024 * 1024, Math.min(32 * 1024 * 1024, data.maxQueuedBytes || 0));
    clearInterval(hello);
    try {
      showQuality(data.quality);
      showDelay(data.delay);
      $("switch-audio").hidden = !data.alignAudio;
      await playback.configure(data.mime, data.delay);
      if (playback.closed) return;
      $("quick-controls").hidden = false;
      channel.postMessage({ type: "READY" });
    } catch (error) { playback.fail(errorText(error, "[VIEW-004] 延迟播放页初始化失败。")); }
  }
  if (data.type === "CHUNK") {
    const now = performance.now();
    rateStart ??= now;
    rateBytes += data.bytes.byteLength;
    if (now - rateStart >= 2000) {
      mbps = rateBytes * 8 / (now - rateStart) / 1000;
      rateBytes = 0;
      rateStart = now;
    }
    playback.append(data.bytes, data.sequence, data.mime);
    if (!playback.closed) channel.postMessage({ type: "RECEIVED", sequence: data.sequence });
  }
  if (data.type === "STARTED" || data.type === "CLOCK") playback.origin = data.origin;
  if (data.type === "DELAY") {
    lastReport = 0;
    playback.setDelay(data.delay);
    showDelay(data.delay);
  }
  if (data.type === "QUALITY") {
    playback.maxQueuedBytes = data.maxQueuedBytes;
    showQuality(data.quality);
  }
  if (data.type === "STOP") {
    ended = true;
    $("quick-controls").hidden = true;
    playback.close();
    channel.postMessage({ type: "RELEASED" });
    if ($("phase").dataset.state !== "error") terminal(data.handoff ? "正在切回纯音频…" : "已停止音画延迟，网页恢复原声。");
  }
};
const hello = setInterval(() => channel.postMessage({ type: "HELLO" }), 500);
channel.postMessage({ type: "HELLO" });
$("play").addEventListener("click", () => {
  if (playback.userPaused) playback.setUserPaused(false);
  else void playback.play(true);
});
$("fullscreen").addEventListener("click", async () => {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await $("stage").requestFullscreen(); }
  catch (error) { renderError($("control-error"), errorText(error, "[VIEW-002] 无法进入全屏。")); }
});
window.addEventListener("pagehide", () => {
  ended = true;
  strip.quality.close();
  clearInterval(hello);
  clearTimeout(hideTimer);
  playback.close();
  channel.postMessage({ type: "CLOSED" });
  channel.close();
});
