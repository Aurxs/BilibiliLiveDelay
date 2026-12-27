import { setHidden, setText } from "./shared.js";
import { bufferLabel, clockIcon, createDelayStrip, installControls, updateProgress } from "./playback-ui.js";
import { freezeFrame } from "./av-playback.js";

// Only intercept the live room's own pause control. The adjacent refresh,
// volume, fullscreen, chat inputs and all other page actions stay native.
export function bindPause(source, toggle, signal) {
  const doc = source.ownerDocument, player = source.closest("#live-player");
  const button = "#web-player-controller-wrap-el .left-area > span.icon:first-child";
  const style = doc.createElement("style");
  style.textContent = `
    [data-live-sync-paused] ${button} svg{display:none!important}
    [data-live-sync-paused] ${button}::after{content:"";display:block;width:0;height:0;border:9px solid transparent;border-left:14px solid white;transform:translateX(6px)}
  `;
  doc.head.append(style);
  const handle = e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.type === "click") {
      if (!e.target.closest?.(button) || !player.contains(e.target)) return;
    } else {
      if (e.code !== "Space" || e.target.isContentEditable ||
          e.target.closest?.("input,textarea,select,button,a,[role=button],[role=textbox],[data-live-sync=controls]")) return;
      const rect = player.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > doc.defaultView.innerHeight || !rect.width) return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat && e.type !== "keyup") toggle();
  };
  for (const name of ["click", "keydown", "keyup"]) doc.defaultView.addEventListener(name, handle, { signal, capture: true });
  signal.addEventListener("abort", () => {
    player.removeAttribute("data-live-sync-paused");
    style.remove();
  }, { once: true });
  return paused => player.toggleAttribute("data-live-sync-paused", paused);
}

// The two hosts are independent. Only the picture belongs in the composited
// video stack. The toolbar participates in normal page layout, below the gifts.
const styles = `
:host{all:initial;font:13px/1.45 var(--font);color:var(--ink);display:block;box-sizing:border-box;container-type:inline-size;position:relative;z-index:5;
  margin:8px 0;--control-height:30px}
:host([data-compact]){margin:0}
:host([data-compact]) section{padding:2px 8px;border-radius:4px}
:host([data-compact]) :is(button,label){height:24px}
.dock{display:contents}
:host([data-floating]){position:absolute;z-index:14;left:12px;margin:0;--ball:48px;
  transform:translateY(-50%);pointer-events:none}
:host([data-floating][data-right]){left:auto;right:12px}
:host([data-floating]) .dock{
  display:flex;align-items:center;width:max-content;max-width:var(--ball);height:var(--ball);
  overflow:clip;pointer-events:auto;border-radius:calc(var(--ball) / 2);
  background:#202328f2;box-shadow:0 2px 8px #0002;
}
:host([data-floating][data-right]) .dock{margin-left:auto;flex-direction:row-reverse}
:host([data-floating][data-open]) .dock{max-width:100%;height:auto;min-height:var(--ball)}
#launcher{display:none}
:host([data-floating]) #launcher{display:grid;place-items:center;flex:none;
  width:var(--ball);height:var(--ball);border-radius:50%;
  border:0;padding:0;touch-action:none;color:#e2e5e9;outline-offset:-4px;background:transparent}
:host([data-floating]) #launcher:is(:hover,:focus-visible){color:white;background-color:#ffffff0d}
:host([data-floating]) #launcher:active{cursor:grabbing}
#launcher svg{width:24px;height:24px;pointer-events:none}
:host([data-floating]) section{
  flex:none;background:transparent;border:0;min-height:var(--ball);gap:10px;
  width:max-content;max-width:calc(100cqi - var(--ball));padding:8px 14px 8px 4px;
  flex-wrap:wrap;justify-content:center;
}
:host([data-floating][data-right]) section{padding-inline:14px 4px}
:host([data-floating]:not([data-open])) section{opacity:0;visibility:hidden;pointer-events:none}
:host([data-floating]) :is(.delay-title,.delay-stats,#delay-slider){display:none}
@media (prefers-reduced-motion:no-preference){
  :host([data-floating]) .dock{transition:max-width .24s cubic-bezier(.22,1,.36,1)}
  :host([data-floating]) #launcher{transition:color .16s,background-color .16s}
  :host([data-floating]) section{transition:opacity .1s,visibility .1s}
  :host([data-floating][data-open]) section{transition:opacity .16s .05s}
}
section{display:flex;align-items:center;flex:1;padding:10px 16px;gap:14px;background:var(--surface);
  border:1px solid var(--line);border-radius:8px;white-space:nowrap}
.picker{width:140px;flex:none}
.delay-stats{font-size:12px;color:var(--sub);width:98px;font-variant-numeric:tabular-nums}
#stop{display:flex;align-items:center;gap:5px;color:var(--sub);border:0;background:none;padding:0 6px}
#stop::before{content:"";width:9px;height:9px;border-radius:2px;background:currentColor}
#play{color:var(--accent);background:var(--tint)}
@container (max-width:900px){section{gap:9px;padding:9px 10px}.delay-stats{display:none}}
@container (max-width:750px){.delay-title{display:none}}
@container (max-width:660px){section{flex-wrap:wrap;justify-content:center;gap:6px}.delay-strip #delay-slider{flex-basis:100%}}
@container (max-width:620px){:host([data-floating]) section{gap:6px}}
@container (max-width:400px){.delay-steps button{padding-inline:4px;min-width:32px}.delay-steps .seconds input{width:44px}}
`;

export function createControls(source, command) {
  const doc = source.ownerDocument;
  const host = doc.createElement("div");
  host.dataset.liveSync = "controls";
  const shadow = host.attachShadow({ mode: "closed" });
  shadow.innerHTML = `<style>${styles}</style><div class="dock">
    <button id="launcher" aria-controls="toolbar" aria-expanded="false" aria-label="音画延迟" title="音画延迟">${clockIcon}</button>
    <section class="player-bar" id="toolbar" aria-label="直播音画延迟">
      <div class="delay-strip"></div>
      <button id="play" hidden>点击播放</button><button id="stop" title="停止延迟，恢复实时直播">停止延迟</button>
    </section></div>`;
  installControls(shadow);
  const $ = id => shadow.getElementById(id);
  const strip = createDelayStrip(shadow.querySelector(".delay-strip"), command);
  // Keep Bilibili's player hotkeys away from the focused inputs only.
  for (const type of ["keydown", "keyup", "keypress", "click", "dblclick"]) {
    shadow.addEventListener(type, event => event.stopPropagation());
  }
  const column = source.closest("#player-ctnr") || source.closest("#live-player");
  const player = source.closest("#live-player");
  const row = column.closest(".player-and-aside-area") || column;
  row.after(host);
  const launcher = $("launcher");
  const events = new AbortController();
  const { signal } = events;
  let hideTimer, drag, moved = false, vertical = 1, blocked = false;
  function expand(open) {
    clearTimeout(hideTimer);
    if (!open) strip.quality.close();
    $("toolbar").inert = !open && host.hasAttribute("data-floating");
    host.toggleAttribute("data-open", open);
    launcher.setAttribute("aria-expanded", String(open));
  }
  // Keep the launcher outside the native transport row and let it snap to
  // either side. Store a fraction so it follows fullscreen and frame resizes.
  function place(height) {
    const top = Math.min(54, height / 2);
    const bottom = Math.max(top, height - 87);
    host.style.top = Math.round(top + vertical * (bottom - top)) + "px";
  }
  launcher.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.stopPropagation();
    moved = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    launcher.setPointerCapture(event.pointerId);
  };
  launcher.onpointermove = event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    moved = true;
    expand(false);
    const rect = player.getBoundingClientRect();
    host.toggleAttribute("data-right", event.clientX > rect.left + rect.width / 2);
    vertical = Math.max(0, Math.min(1, (event.clientY - rect.top - 54) / Math.max(1, rect.height - 141)));
    place(rect.height);
  };
  launcher.onlostpointercapture = () => { drag = null; };
  launcher.onclick = event => {
    if (event.detail && moved) return;
    expand(!host.hasAttribute("data-open"));
  };
  doc.addEventListener("pointerdown", event => {
    if (host.hasAttribute("data-open") && !event.composedPath().includes(host)) expand(false);
  }, { signal, capture: true });
  doc.addEventListener("keydown", event => {
    if (event.key === "Escape" && !strip.quality.isOpen && host.hasAttribute("data-open")) {
      expand(false);
      launcher.focus({ preventScroll: true });
    }
  }, { signal, capture: true });
  host.onpointerenter = () => clearTimeout(hideTimer);
  host.onpointerleave = () => {
    if (!host.hasAttribute("data-open")) return;
    hideTimer = setTimeout(() => {
      if (!strip.quality.isOpen && !shadow.activeElement?.matches("input[type=text],:focus-visible")) expand(false);
    }, 2600);
  };
  const fit = () => {
    const bounds = player.getBoundingClientRect();
    const fullscreen = doc.fullscreenElement?.contains(player) ||
      (bounds.top <= 1 && bounds.top >= -1 && bounds.height >= doc.defaultView.innerHeight - 100);
    const embedded = doc !== document;
    const remaining = doc.defaultView.innerHeight - row.getBoundingClientRect().bottom;
    const floating = fullscreen || (embedded && remaining < 30);
    host.toggleAttribute("data-floating", !!floating);
    host.toggleAttribute("data-compact", embedded && !floating && remaining < 68);
    if (floating) {
      if (host.parentNode !== player) { expand(false); player.append(host); }
      place(bounds.height);
    } else if (host.parentNode === player) {
      expand(false);
      host.style.removeProperty("top");
      row.after(host);
    }
    host.style.width = Math.round(floating ? Math.min(700, bounds.width - 24) : column.getBoundingClientRect().width) + "px";
    const bg = doc.defaultView.getComputedStyle(doc.querySelector("#gift-control-vm") || doc.body).backgroundColor;
    const rgb = bg.match(/\d+/g)?.map(Number);
    host.toggleAttribute("data-dark", Boolean(floating || (rgb && rgb[3] !== 0 && rgb[1] < 120)));
  };
  const resize = new ResizeObserver(fit);
  resize.observe(column);
  resize.observe(player);
  doc.addEventListener("fullscreenchange", fit);
  fit();

  $("stop").onclick = () => command("STOP");
  $("play").onclick = () => command("PLAY");
  return {
    host,
    update(state) {
      strip.update(state.delay, state.quality);
      if (state.blocked && !blocked && host.hasAttribute("data-floating")) expand(true);
      blocked = state.blocked;
      const play = $("play");
      setHidden(play, !state.blocked && !state.userPaused);
      setText(play, state.userPaused ? "继续播放" : "点击播放");
      const text = state.outputFps ? `${state.outputHeight}p · ${Math.round(state.outputFps)} fps` : "";
      setText(strip.stats, text);
    },
    close() {
      clearTimeout(hideTimer);
      strip.quality.close();
      resize.disconnect();
      doc.removeEventListener("fullscreenchange", fit);
      events.abort();
      host.remove();
    },
  };
}

export function createPicture(source, toggle) {
  const doc = source.ownerDocument;
  const layer = doc.createElement("div");
  layer.dataset.liveSync = "picture";
  layer.style.cssText = "position:absolute;inset:0;z-index:2;background:black;pointer-events:none;overflow:hidden";
  const shadow = layer.attachShadow({ mode: "closed" });
  shadow.innerHTML = `<style>
    video,canvas{display:block;width:100%;height:100%;object-fit:contain}
    canvas{position:absolute;inset:0;background:black}
  </style><video playsinline preload="auto"></video><canvas hidden></canvas><div class="sync-overlay"><span>准备音画缓冲…</span><i class="track"><b class="fill"></b></i><button hidden>继续播放</button></div>`;
  installControls(shadow);
  const video = shadow.querySelector("video"), status = shadow.querySelector("div");
  const frozen = shadow.querySelector("canvas"), resume = shadow.querySelector("button");
  resume.onclick = event => { event.stopPropagation(); toggle(); };
  const label = shadow.querySelector("span"), progress = shadow.querySelector("b");
  source.after(layer);
  return { layer, video, update(state) {
    freezeFrame(video, frozen, state.userPaused);
    if (state.userPaused) {
      setHidden(status, false);
      setHidden(resume, false);
      setText(label, "已暂停");
      setHidden(progress.parentElement, true);
      return;
    }
    setHidden(resume, true);
    const left = state.bufferRemaining || state.pauseRemaining;
    setHidden(status, state.phase === "running" && !state.blocked && !(left > .05));
    if (status.hidden) return;
    const text = state.blocked ? "等待播放" : state.notice ||
      (left > .05 ? bufferLabel(left, state.pauseRemaining) : "正在等待直播画面…");
    setText(label, text);
    setHidden(progress.parentElement, !(left > .05) || state.blocked);
    if (left > .05) updateProgress(progress, left, state.delay);
  } };
}
