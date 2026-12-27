import { startBiliPlayer } from "../bili-inline.js";
import { AVEncoder } from "../av-encoder.js";
import { AVPlayback } from "../av-playback.js";
import { CHANNEL } from "../shared.js";

// Keep the real player, DOM, pause handlers and teardown. Supply track events
// and finish connection B only after C has entered the encoder.
export async function reconnectTest(root, check, until) {
  const previous = { runtime: chrome.runtime, processor: window.MediaStreamTrackProcessor,
    start: AVEncoder.prototype.start, configure: AVPlayback.prototype.configure };
  let listener, track, rejectOpening, count = 0, encoded = 0, controls;
  const id = "local-test";
  const send = type => listener?.({ channel: CHANNEL, target: "inline", type, sessionId: id }, { id }, () => {});
  root.innerHTML = '<div id="live-player" style="position:relative;width:640px;height:360px"><video width="640" height="360"></video></div>';
  const source = root.querySelector("video");
  const mockTrack = () => Object.assign(new EventTarget(), { readyState: "live", stop() { this.readyState = "ended"; } });
  Object.defineProperties(source, { videoWidth: { value: 640 }, videoHeight: { value: 360 },
    paused: { value: false }, readyState: { value: 4 } });
  source.captureStream = () => {
    const audio = mockTrack(), video = mockTrack();
    track = audio;
    count++;
    return { getAudioTracks: () => [audio], getVideoTracks: () => [video], getTracks: () => [audio, video] };
  };
  try {
    chrome.runtime = { id, sendMessage: async () => ({ ok: true }),
      onMessage: { addListener(fn) { listener = fn; }, removeListener() { listener = null; } } };
    window.MediaStreamTrackProcessor = class {
      readable = { getReader: () => ({ read: async () => ({ value: { sampleRate: 48000, numberOfChannels: 2, close() {} } }),
        cancel: async () => {} }) };
    };
    AVEncoder.prototype.start = async () => { encoded = count; };
    AVPlayback.prototype.configure = function(...args) {
      if (count === 2) return new Promise((_, reject) => { rejectOpening = reject; });
      return previous.configure.apply(this, args);
    };
    // Inspect only the fixture's toolbar. Leave the production root closed.
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(options) {
      const shadow = attach.call(this, options);
      if (this.dataset.liveSync === "controls") controls = shadow;
      return shadow;
    };
    let state;
    try {
      state = await startBiliPlayer({ active: true, sessionId: id, phase: "capturing", delay: 3, quality: "720p30" });
    } finally { Element.prototype.attachShadow = attach; }
    await until(() => encoded === 1, "连接 A");
    track.dispatchEvent(new Event("ended"));
    await until(() => rejectOpening, "连接 B 等待中");
    track.dispatchEvent(new Event("ended"));
    await until(() => encoded === 3, "连接 C");
    rejectOpening(new Error("obsolete connection"));
    await new Promise(resolve => setTimeout(resolve, 0));
    check(state.active && root.querySelector("[data-live-sync=picture]"), "旧连接误停了新连接");
    const player = source.parentElement, ball = controls.getElementById("launcher");
    const bar = controls.getElementById("toolbar");
    player.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh";
    document.dispatchEvent(new Event("fullscreenchange"));
    const shell = ball.parentElement;
    await until(() => ball.offsetWidth === 48 && shell.offsetWidth === ball.offsetWidth, "全屏浮球");
    const pos = ball.getBoundingClientRect();
    check(bar.inert && pos.bottom < innerHeight - 45, "收起后挡住原生栏");
    ball.click();
    await until(() => Math.abs(shell.offsetWidth - bar.offsetWidth - ball.offsetWidth) <= 1, "原位栏展开");
    const expanded = ball.getBoundingClientRect();
    check(!bar.inert && !controls.getElementById("delay-slider").offsetWidth && !bar.querySelector(".delay-stats").offsetWidth &&
      pos.x === expanded.x && pos.y === expanded.y && shell.offsetHeight === bar.offsetHeight, "浮球和展开栏位置不一致");
    const quality = controls.getElementById("quality"), list = controls.getElementById("quality-options");
    quality.click();
    check(list.matches(":popover-open"), "全屏画质菜单未打开");
    list.firstElementChild.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    check(list.matches(":popover-open"), "封闭控件内部点击误判为外部点击");
    quality.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    check(!list.matches(":popover-open") && !bar.inert, "Esc 应先关闭菜单");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await until(() => bar.inert && shell.offsetWidth === ball.offsetWidth, "浮球收起");
    ball.click();
    ball.blur();
    controls.host.dispatchEvent(new PointerEvent("pointerleave"));
    await until(() => bar.inert, "离开后自动收起", 3600);
    player.style.cssText = "position:relative;width:640px;height:360px";
    document.dispatchEvent(new Event("fullscreenchange"));
    check(!ball.offsetWidth && controls.getElementById("delay-slider").offsetWidth > 0 && !bar.inert, "退出全屏后未恢复栏");
    send("STOP");
    check(!state.active && !root.querySelector("[data-live-sync]") && source.volume === 1, "未清理原位播放");
  } finally {
    send("STOP");
    window.MediaStreamTrackProcessor = previous.processor;
    AVEncoder.prototype.start = previous.start;
    AVPlayback.prototype.configure = previous.configure;
    if (previous.runtime) chrome.runtime = previous.runtime;
    else delete chrome.runtime;
    root.replaceChildren();
  }
}
