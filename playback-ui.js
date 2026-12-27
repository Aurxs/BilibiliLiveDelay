import { MAX_DELAY, STANDARD_MAX_DELAY, normalizeDelay } from "./shared.js";
import { VIDEO_PRESETS, videoMime } from "./video-options.js";
import { createPicker } from "./picker.js";

// All extension documents and isolated player roots use the same stylesheet.
// An embedded room can be dark even when the browser is in light mode.
export function installControls(root) {
  if (root) {
    const link = root.ownerDocument.createElement("link");
    link.rel = "stylesheet";
    link.href = new URL("./design.css", import.meta.url).href;
    root.prepend(link);
    return;
  }
  const theme = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => document.documentElement.toggleAttribute("data-dark", theme.matches);
  theme.addEventListener("change", apply);
  apply();
}

export function bufferLabel(remaining, increasing) {
  return (increasing ? "增加延迟" : "音画缓冲") + " · " + remaining.toFixed(1) + " 秒";
}

export function updateProgress(bar, remaining, delay) {
  const width = (100 * (1 - Math.min(1, remaining / Math.max(.1, delay)))).toFixed(1);
  if (bar.dataset.value !== width) {
    bar.dataset.value = width;
    bar.style.width = width + "%";
  }
}

export const clockIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.225 10A9 9 0 1 1 4.206 16.5M3 5.5V10h4.5M12 7.5V12l3 2"/></svg>`;

// One control strip for the inline player and the standalone viewer.
// Its parent supplies transport and session actions and owns persisted settings.
export function createDelayStrip(container, command, panel = null) {
  const inlineTools = `
    <label class="delay-title" for="delay-slider">
      ${clockIcon}
      <strong>音画延迟</strong>
    </label>
    <span class="delay-stats"></span>
    <input id="delay-slider" type="range" min="0" max="60" step=".1" aria-label="目标延迟秒数">`;
  const toggle = `<button type="button" id="delay-toggle" aria-expanded="false" aria-controls="quick-settings" title="延迟与画质">
    <strong id="delay-value"></strong> 秒
    <svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 5l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
  </button>`;
  const input = '<label class="seconds"><input id="delay-value" type="text" inputmode="decimal" aria-label="延迟秒数">秒</label>';
  container.innerHTML = `${panel ? "" : inlineTools}
    <div class="delay-steps" role="group" aria-label="微调延迟">
      <button data-step="-0.5" aria-label="减少 0.5 秒">−0.5</button>
      <button data-step="-0.1" aria-label="减少 0.1 秒">−0.1</button>
      ${panel ? toggle : input}
      <button data-step="0.1" aria-label="增加 0.1 秒">+0.1</button>
      <button data-step="0.5" aria-label="增加 0.5 秒">+0.5</button>
    </div>
    ${panel ? "" : '<div class="picker"><button type="button" id="quality" aria-label="目标画质"></button></div>'}`;
  const tools = panel ?? container;
  const slider = tools.querySelector("#delay-slider");
  const field = container.querySelector("#delay-value");
  const trigger = container.querySelector("#delay-toggle");
  const buttons = container.querySelectorAll("[data-step]");
  const presets = Object.fromEntries(Object.entries(VIDEO_PRESETS).map(([key, preset]) =>
    [key, { label: preset.label, disabled: !globalThis.MediaSource?.isTypeSupported(videoMime(preset)) }]));
  let delay = 0, currentQuality, switching = false, dragging = false, editing = false, pending = 0;
  const quality = createPicker(tools.querySelector("#quality"), presets, "720p30", async next => {
    switching = true;
    quality.setDisabled(true);
    try { await command("QUALITY", { quality: next }); }
    finally {
      // The committed quality can change via a worker event during the request.
      switching = false;
      quality.setValue(currentQuality);
      quality.setDisabled(false);
    }
  });
  let max = STANDARD_MAX_DELAY, step = .1;
  function preview(value) {
    const text = value.toFixed(1);
    if (trigger) {
      field.textContent = text;
      trigger.setAttribute("aria-label", "目标延迟 " + text + " 秒，延迟与画质设置");
    } else field.value = text;
    slider.style.setProperty("--progress", 100 * value / Number(slider.max) + "%");
    slider.setAttribute("aria-valuetext", text + " 秒");
  }
  function display(value) {
    const limit = value > STANDARD_MAX_DELAY ? MAX_DELAY : max;
    slider.max = String(limit);
    slider.step = String(step);
    slider.value = value;
    preview(value);
    for (const button of buttons) button.disabled = Number(button.dataset.step) < 0 ? value <= 0 : value >= (panel ? limit : MAX_DELAY);
  }
  async function commit(value) {
    const next = normalizeDelay(value);
    display(next);
    if (next === delay && !pending) return;
    pending++;
    try { await command("DELAY", { delay: next }); }
    finally {
      pending--;
      if (!pending && !editing && !dragging) display(delay);
    }
  }
  for (const button of buttons) button.onclick = () => command("DELAY", { step: Number(button.dataset.step) });
  slider.oninput = () => {
    dragging = true;
    preview(slider.valueAsNumber);
  };
  slider.onchange = () => { dragging = false; void commit(Number(slider.value)); };
  slider.onpointercancel = slider.onblur = () => {
    if (dragging) { dragging = false; display(delay); }
  };
  if (!trigger) {
    field.onfocus = () => { editing = true; field.select(); };
    field.onkeydown = event => {
      if (event.key === "Escape") field.value = delay.toFixed(1);
      if (event.key === "Enter" || event.key === "Escape") field.blur();
    };
    field.onblur = () => {
      editing = false;
      const raw = field.value.trim();
      void commit(raw && Number.isFinite(Number(raw)) ? Number(raw) : delay);
    };
  }
  return {
    trigger, slider, quality, stats: container.querySelector(".delay-stats"),
    setRange(limit, increment) {
      max = limit;
      step = increment;
      if (!editing && !dragging && !pending) display(delay);
    },
    update(value, key) {
      const changed = delay !== value || currentQuality === undefined;
      delay = value;
      currentQuality = key;
      if (!editing && !dragging && !pending && changed) display(value);
      if (!switching) quality.setValue(key);
    },
  };
}
