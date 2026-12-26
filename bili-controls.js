import { MAX_DELAY, normalizeDelay } from "./shared.js";
import { VIDEO_PRESETS } from "./video-options.js";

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
:host{all:initial;display:block;box-sizing:border-box;container-type:inline-size;position:relative;z-index:5;
  color:#18191c;--bg:#fff;--line:#e3e5e7;--muted:#61666d;--soft:#f1f2f3;--accent:#008fc7;--tint:#e6f7ff;
  color-scheme:light;margin:8px 0;font:14px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft Yahei",sans-serif}
:host([data-dark]){color:#f2f3f5;--bg:#252629;--line:#393b40;--muted:#bbbec4;--soft:#33353a;--accent:#46c7ff;--tint:#133e52;color-scheme:dark}
:host([data-compact]){margin:0}
:host([data-compact]) section{padding:2px 8px;border-radius:4px}
:host([data-compact]) :is(button,select,label){height:24px}
:host([data-floating]){position:absolute;z-index:14;bottom:56px;left:50%;transform:translateX(-50%);margin:0;
  opacity:0;visibility:hidden;transition:opacity .15s,visibility .15s}
:host([data-floating][data-awake]),:host([data-floating]:focus-within),:host([data-floating]:hover){opacity:1;visibility:visible}
:host([data-floating]) section{background:#1a1d22eb;border-color:#ffffff30}
*{box-sizing:border-box}
[hidden]{display:none!important}
section,.group,label,button{display:flex;align-items:center;justify-content:center}
section{padding:10px 16px;gap:14px;background:var(--bg);border:1px solid var(--line);border-radius:8px;white-space:nowrap}
.group{gap:4px}
svg{width:20px;height:20px;color:var(--accent);margin-right:3px}
strong{font-size:14px;font-weight:550}
#info{font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;width:98px;font-variant-numeric:tabular-nums}
button,select,input{font:inherit;line-height:normal;cursor:pointer;border:0;color:inherit;padding:0;margin:0;background:none;outline-offset:2px;accent-color:#00aeec}
button,select,label{height:30px;border-radius:6px;font-size:13px}
button{padding:0 9px;min-width:40px;background:var(--soft);font-variant-numeric:tabular-nums}
button:hover:not(:disabled),#stop:hover,select:hover{color:var(--accent);background:var(--tint)}
button:disabled{opacity:.4;cursor:default}
label{border:1px solid var(--line);padding:0 8px 0 3px;color:var(--muted);gap:3px}
label:focus-within{border-color:var(--accent)}
#value{width:52px;cursor:text;font-size:16px;font-weight:600;text-align:center;font-variant-numeric:tabular-nums;color:var(--accent);outline:none}
#slider{flex:1;min-width:60px;height:20px;appearance:none;background:transparent}
#slider::-webkit-slider-runnable-track{height:4px;border-radius:4px;background:linear-gradient(to right,#00aeec var(--progress),var(--line) var(--progress))}
#slider::-webkit-slider-thumb{appearance:none;width:13px;height:13px;margin-top:-4.5px;background:#00aeec;border-radius:50%}
select{color:var(--muted);padding:0 4px;max-width:130px}
#stop{gap:5px;color:var(--muted);background:none;padding:0 6px}
#stop::before{content:"";width:9px;height:9px;border-radius:2px;background:currentColor}
#play{color:var(--accent);background:var(--tint)}
@container (max-width:900px){section{gap:9px;padding:9px 10px}#info{display:none}}
@container (max-width:730px){#slider{display:none}section{justify-content:space-between}}
@container (max-width:625px){section{flex-wrap:wrap;justify-content:center;gap:6px}.title{display:none}button{min-width:32px;padding:0 5px}}
`;

export function createControls(source, command) {
  const doc = source.ownerDocument;
  const host = doc.createElement("div");
  host.dataset.liveSync = "controls";
  const shadow = host.attachShadow({ mode: "closed" });
  shadow.innerHTML = `<style>${styles}</style>
    <section aria-label="直播音画延迟">
      <div class="group title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10a9 9 0 1 1 1 7M3 5v5h5M12 7v5l3 2"/></svg><strong>音画延迟</strong></div>
      <span id="info" role="status"></span>
      <input id="slider" type="range" min="0" max="60" step=".1" aria-label="目标延迟秒数">
      <div class="group">
        <button data-step="-0.5" aria-label="减少 0.5 秒">−0.5</button><button data-step="-0.1" aria-label="减少 0.1 秒">−0.1</button>
        <label title="点击输入 0 至 150 秒"><input id="value" type="text" inputmode="decimal" aria-label="延迟秒数">秒</label>
        <button data-step="0.1" aria-label="增加 0.1 秒">+0.1</button><button data-step="0.5" aria-label="增加 0.5 秒">+0.5</button>
      </div>
      <select id="quality" title="延迟画面目标画质" aria-label="延迟画面目标画质"></select>
      <button id="play" hidden>点击播放</button><button id="stop" title="停止延迟，恢复实时直播">停止延迟</button>
    </section>`;
  const $ = id => shadow.getElementById(id);
  const slider = $("slider"), field = $("value"), quality = $("quality");
  const buttons = shadow.querySelectorAll("[data-step]");
  for (const [key, preset] of Object.entries(VIDEO_PRESETS)) quality.add(new Option(preset.label, key));
  // Keep Bilibili's player hotkeys away from the focused inputs only.
  for (const type of ["keydown", "keyup", "keypress", "click", "dblclick"]) {
    shadow.addEventListener(type, event => event.stopPropagation());
  }
  const column = source.closest("#player-ctnr") || source.closest("#live-player");
  const player = source.closest("#live-player");
  const row = column.closest(".player-and-aside-area") || column;
  row.after(host);
  let hideTimer;
  const wake = () => {
    if (!host.hasAttribute("data-floating")) return;
    host.toggleAttribute("data-awake", true);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => host.removeAttribute("data-awake"), 2200);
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
    if (floating && host.parentNode !== player) { player.append(host); wake(); }
    if (!floating && host.parentNode === player) row.after(host);
    host.style.width = Math.round(floating ? Math.min(940, bounds.width - 32) : column.getBoundingClientRect().width) + "px";
    const bg = doc.defaultView.getComputedStyle(doc.querySelector("#gift-control-vm") || doc.body).backgroundColor;
    const rgb = bg.match(/\d+/g)?.map(Number);
    host.toggleAttribute("data-dark", Boolean(floating || (rgb && rgb[3] !== 0 && rgb[1] < 120)));
  };
  const resize = new ResizeObserver(fit);
  resize.observe(column);
  resize.observe(player);
  doc.addEventListener("fullscreenchange", fit);
  player.addEventListener("pointermove", wake);
  fit();

  let delay = 0, dragging = false, editing = false, pending = 0;
  function display(value) {
    slider.max = value > 60 ? String(MAX_DELAY) : "60";
    slider.value = value;
    slider.style.setProperty("--progress", 100 * value / Number(slider.max) + "%");
    field.value = value.toFixed(1);
    for (const button of buttons) button.disabled = Number(button.dataset.step) < 0 ? value <= 0 : value >= MAX_DELAY;
  }
  function change(value) {
    const next = normalizeDelay(value);
    display(next);
    if (next !== delay) {
      pending++;
      command("DELAY", { delay: next }).finally(() => { pending--; });
    }
  }
  for (const button of buttons) button.onclick = () => command("DELAY", { step: Number(button.dataset.step) });
  slider.oninput = () => {
    dragging = true;
    field.value = Number(slider.value).toFixed(1);
    slider.style.setProperty("--progress", 100 * slider.value / Number(slider.max) + "%");
  };
  slider.onchange = () => { dragging = false; change(Number(slider.value)); };
  slider.onpointercancel = slider.onblur = () => { dragging = false; };
  field.onfocus = () => { editing = true; field.select(); };
  field.onkeydown = event => {
    if (event.key === "Escape") field.value = delay.toFixed(1);
    if (event.key === "Enter" || event.key === "Escape") field.blur();
  };
  field.onblur = () => {
    editing = false;
    const raw = field.value.trim();
    change(raw && Number.isFinite(Number(raw)) ? Number(raw) : delay);
  };
  quality.onchange = () => command("QUALITY", { quality: quality.value });
  $("stop").onclick = () => command("STOP");
  $("play").onclick = () => command("PLAY");
  return {
    host,
    update(state) {
      delay = state.delay;
      if (!editing && !dragging && !pending && field.value !== delay.toFixed(1)) display(delay);
      if (quality.value !== state.quality) quality.value = state.quality;
      $("play").hidden = !state.blocked && !state.userPaused;
      $("play").textContent = state.userPaused ? "继续播放" : "点击播放";
      const text = state.notice || (state.bufferRemaining > 0.05 ? `缓冲 ${state.bufferRemaining.toFixed(1)} 秒`
        : state.pauseRemaining > 0.05 ? `等待 ${state.pauseRemaining.toFixed(1)} 秒`
        : state.outputFps ? `${state.outputHeight}p · ${Math.round(state.outputFps)} fps` : "");
      if ($("info").textContent !== text) $("info").textContent = text;
    },
    close() {
      clearTimeout(hideTimer);
      resize.disconnect();
      doc.removeEventListener("fullscreenchange", fit);
      player.removeEventListener("pointermove", wake);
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
    button{border:0;background:#00aeec;color:#fff;font-size:14px;padding:9px 18px;border-radius:6px;cursor:pointer;pointer-events:auto}
    div{position:absolute;inset:0;display:grid;place-content:center;justify-items:center;gap:12px;
      background:#080a10aa;font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:white}
    i{height:3px;width:160px;border-radius:4px;background:#ffffff40;overflow:hidden}
    b{display:block;background:#00aeec;height:100%;transition:width .2s}
    [hidden]{display:none!important}
  </style><video playsinline preload="auto"></video><canvas hidden></canvas><div><span>准备音画缓冲…</span><i><b></b></i><button hidden>继续播放</button></div>`;
  const video = shadow.querySelector("video"), status = shadow.querySelector("div");
  const frozen = shadow.querySelector("canvas"), resume = shadow.querySelector("button");
  resume.onclick = event => { event.stopPropagation(); toggle(); };
  const label = shadow.querySelector("span"), progress = shadow.querySelector("b");
  source.after(layer);
  return { layer, video, update(state) {
    if (state.userPaused) {
      if (frozen.hidden && video.readyState >= 2 && video.videoWidth) {
        frozen.width = video.videoWidth;
        frozen.height = video.videoHeight;
        frozen.getContext("2d").drawImage(video, 0, 0);
        frozen.hidden = false;
      }
      status.hidden = resume.hidden = false;
      label.textContent = `已暂停 · 继续时保持 ${state.delay.toFixed(1)} 秒延迟`;
      progress.parentElement.hidden = true;
      return;
    }
    if (!frozen.hidden) { frozen.hidden = true; frozen.width = frozen.height = 0; }
    resume.hidden = true;
    progress.parentElement.hidden = false;
    const left = state.bufferRemaining || state.pauseRemaining;
    status.hidden = state.phase === "running" && !state.blocked && !(left > .05);
    if (status.hidden) return;
    const text = state.blocked ? "请在下方点击播放" : state.notice ||
      (left > .05 ? `${state.pauseRemaining ? "增加延迟" : "音画缓冲"} · ${left.toFixed(1)} 秒` : "正在等待直播画面…");
    if (text !== label.textContent) label.textContent = text;
    progress.style.width = 100 * (1 - Math.min(1, (left || 0) / Math.max(.1, state.delay))) + "%";
  } };
}
