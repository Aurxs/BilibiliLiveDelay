// Map DOM arrivals onto the same media timeline as the AAC / H.264 fragments.
// The source player recycles bullet nodes, so a reference to the original
// would often point at a different comment by the time it should be displayed.
const SHOW = ".bili-danmaku-x-dm.bili-danmaku-x-show";
const LIMIT = 3000;
const hiddenRow = "data-live-sync-pending";

export class TimedComments {
  queue = [];
  add(time, value) {
    this.queue.push({ time, value });
    if (this.queue.length > LIMIT) this.queue.splice(0, 100);
  }
  drain(position, show) {
    let count = 0;
    for (const item of this.queue) {
      if (item.time > position) break;
      show(item.value, position - item.time);
      count++;
    }
    this.queue.splice(0, count);
  }
}

function copyBullet(node) {
  const copy = node.ownerDocument.createElement("div");
  copy.className = node.className;
  for (const prop of node.style) {
    if (prop.startsWith("--")) copy.style.setProperty(prop, node.style.getPropertyValue(prop));
  }
  // Keep site typography and animation classes, never replay interactive HTML.
  copy.textContent = node.textContent;
  for (const image of node.querySelectorAll("img")) {
    if (!image.complete || !image.naturalWidth) continue;
    const canvas = node.ownerDocument.createElement("canvas");
    canvas.width = image.clientWidth || image.naturalWidth;
    canvas.height = image.clientHeight || image.naturalHeight;
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    copy.append(canvas);
  }
  return { copy, width: node.parentElement.clientWidth, height: node.parentElement.clientHeight };
}

export function delayDanmaku(source, playback) {
  const doc = source.ownerDocument, player = source.closest("#live-player");
  const gifts = delayGiftEffects(doc, playback);
  const stats = { bullets: 0, messages: 0 };
  const queue = new TimedComments(), visible = new Map(), shown = new WeakSet();
  const style = doc.createElement("style");
  style.textContent = `[data-live-sync-original]{opacity:0!important;pointer-events:none!important}
    [${hiddenRow}]{display:none!important}`;
  doc.head.append(style);
  const layer = doc.createElement("div");
  layer.dataset.liveSync = "danmaku";
  layer.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none;contain:paint";
  let original, chat, rows = [];
  const bullets = new MutationObserver(records => {
    const changed = new Set();
    for (const record of records) {
      if (record.type === "attributes") {
        if (!record.oldValue?.includes("bili-danmaku-x-show")) shown.delete(record.target);
        changed.add(record.target);
      }
      for (const node of record.addedNodes) if (node.nodeType === 1) {
        shown.delete(node);
        changed.add(node);
      }
    }
    for (const node of changed) {
      if (!node.matches(SHOW) || !original.contains(node)) { shown.delete(node); continue; }
      if (shown.has(node)) continue;
      shown.add(node);
      if (!playback.held && playback.origin !== undefined) queue.add(playback.liveTime(), copyBullet(node));
    }
  });
  const messages = new MutationObserver(records => {
    for (const record of records) for (const row of record.addedNodes) {
      if (row.nodeType !== 1 || !row.matches(".chat-item")) continue;
      row.setAttribute(hiddenRow, "");
      rows.push({ time: playback.liveTime(), row });
      if (rows.length > LIMIT) rows = rows.filter(item => item.row.isConnected).slice(-LIMIT);
    }
  });
  function restoreChat(replacing = false) {
    messages.disconnect();
    if (!replacing) chat?.querySelectorAll("[" + hiddenRow + "]").forEach(row => row.removeAttribute(hiddenRow));
    rows = [];
  }
  function bind() {
    const next = player.querySelector(".web-player-danmaku .danmaku-item-container");
    if (original !== next) {
      bullets.disconnect();
      original?.removeAttribute("data-live-sync-original");
      original = next;
      if (original) {
        original.setAttribute("data-live-sync-original", "");
        original.after(layer);
        bullets.observe(original, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["class"] });
      }
    }
    const nextChat = doc.querySelector("#chat-items");
    if (chat !== nextChat) {
      restoreChat();
      chat = nextChat;
      if (chat) {
        rows = [...chat.querySelectorAll("[" + hiddenRow + "]")].map(row => ({ time: 0, row }));
        messages.observe(chat, { childList: true });
      }
    }
  }
  function revealChat(position) {
    if (!rows.length) return;
    const scroll = chat.closest("#chat-history-list") || chat.parentElement;
    const pinned = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 32;
    let changed = false;
    rows = rows.filter(({ time, row }) => {
      if (!row.isConnected) return false;
      if (time > position) return true;
      row.removeAttribute(hiddenRow);
      stats.messages++;
      changed = true;
      return false;
    });
    if (changed && pinned) scroll.scrollTop = scroll.scrollHeight;
  }
  function place(item) {
    const { copy, width, height } = item;
    const css = copy.style;
    if (!item.original) item.original = ["--offset", "--top", "--translateX"].map(p => parseFloat(css.getPropertyValue(p)));
    const [x, y, distance] = item.original;
    if (width && Number.isFinite(x)) css.setProperty("--offset", x + layer.clientWidth - width + "px");
    if (height && Number.isFinite(y)) css.setProperty("--top", y * layer.clientHeight / height + "px");
    if (width && Number.isFinite(distance)) css.setProperty("--translateX", distance + width - layer.clientWidth + "px");
  }
  const resize = new ResizeObserver(() => visible.forEach(place));
  resize.observe(layer);
  function tick() {
    if (!original?.isConnected || !chat?.isConnected) bind();
    gifts.tick(playback.video.currentTime);
    if (!playback.started || playback.closed) return;
    const video = playback.video, position = video.currentTime;
    revealChat(position);
    queue.drain(position, (item, age) => {
      const { copy } = item;
      if (!original || !original.clientWidth || !original.clientHeight || age > 0.75) return;
      place(item);
      layer.append(copy);
      stats.bullets++;
      const animation = copy.getAnimations()[0];
      const duration = animation?.effect.getComputedTiming().duration || 5000;
      visible.set(copy, { ...item, start: position - age, animation, duration });
    });
    visible.forEach(({ start, duration, animation }, copy) => {
      const age = (position - start) * 1000;
      if (age < 0 || age >= duration || !original?.clientWidth) {
        copy.remove();
        visible.delete(copy);
      } else if (animation) {
        if (video.paused && animation.playState === "running") animation.pause();
        if (!video.paused && animation.playState === "paused") animation.play();
        if (Math.abs(animation.currentTime - age) > 100) animation.currentTime = age;
      }
    });
  }
  bind();
  const timer = setInterval(tick, 50);
  return { stats: () => ({ ...stats, gifts: gifts.stats() }), close(replacing = false) {
    clearInterval(timer);
    gifts.close();
    bullets.disconnect();
    resize.disconnect();
    original?.removeAttribute("data-live-sync-original");
    restoreChat(replacing);
    layer.remove();
    style.remove();
    queue.queue.length = 0;
    visible.clear();
  } };
}

// Gift animations live both in the video stack and in the chat sidebar.
// Do not intercept the send menu, purchase UI, pinned announcements or SC.
const GIFT_HOSTS = [
  '#gift-screen-animation-vm [id="gift-animation-cntr"]',
  "#gift-screen-animation-vm #gift-animation-cntr2",
  "#player-effect-vm",
  "#gift-menu-vm .gift-animation",
  "#live-player .gift-combo-animation",
].join(",");
const FRAME_BUDGET = 36 * 1024 * 1024;
const MAX_EFFECTS = 96;

// A replay is a non-interactive rendering. Never clone event handlers, form
// controls, media URLs or IDs. Sample existing decoded surfaces into bounded
// canvases instead of starting a second player or fetching any assets.
function giftVisual(node, item, budget) {
  if (++item.nodes > 100) return null;
  const doc = node.ownerDocument;
  if (node.nodeType === 3) return doc.createTextNode(node.textContent.slice(0, 256));
  if (node.nodeType !== 1) return null;
  const surface = ["CANVAS", "VIDEO", "IMG"].includes(node.tagName);
  if (!surface && !["DIV", "SPAN", "P", "I", "B", "STRONG", "EM", "SECTION"].includes(node.tagName)) return null;
  const copy = doc.createElement(surface ? "canvas" : node.localName);
  copy.className = node.className;
  for (const attr of node.attributes) {
    if (/^data-v-[a-z0-9]+$/i.test(attr.name)) copy.setAttribute(attr.name, "");
  }
  for (const key of node.style) {
    const value = node.style.getPropertyValue(key);
    if (!/url\s*\(/i.test(value)) copy.style.setProperty(key, value);
  }
  if (surface) {
    const width = node.clientWidth || node.videoWidth || node.naturalWidth || node.width;
    const height = node.clientHeight || node.videoHeight || node.naturalHeight || node.height;
    if (!width || !height || !budget.reserve(width * height * 4, item)) return null;
    copy.width = width;
    copy.height = height;
    try { copy.getContext("2d").drawImage(node, 0, 0, width, height); }
    catch { return null; }
    if (node.tagName !== "IMG") item.surfaces.push({ node, copy, frames: [] });
  } else {
    for (const child of node.childNodes) {
      const part = giftVisual(child, item, budget);
      if (part) copy.append(part);
    }
  }
  return copy;
}

export function delayGiftEffects(doc, playback) {
  const budget = {
    bytes: 0,
    reserve(bytes, item) {
      if (!Number.isFinite(bytes) || this.bytes + bytes > FRAME_BUDGET) return false;
      item.bytes += bytes;
      this.bytes += bytes;
      return true;
    },
  };
  const effects = new Set(), tracking = new Map(), observers = new Map();
  const css = doc.createElement("style");
  css.textContent = "[data-live-sync-gift-source]{opacity:0!important;pointer-events:none!important}" +
    "[data-live-sync-gift-copy],[data-live-sync-gift-copy] *{pointer-events:none!important}";
  doc.head.append(css);
  let shown = 0, dropped = 0;
  function remove(item) {
    item.copy?.remove();
    budget.bytes -= item.bytes;
    item.bytes = 0;
    item.copy = null;
    item.surfaces.length = 0;
    effects.delete(item);
  }
  function finish(node) {
    const item = tracking.get(node);
    if (!item) return;
    tracking.delete(node);
    node.removeAttribute("data-live-sync-gift-source");
    item.end = playback.liveTime();
    for (const surface of item.surfaces) surface.node = null;
    if (!item.copy) remove(item);
  }
  function start(node, host) {
    if (node.nodeType !== 1 || node.parentElement !== host || tracking.has(node) ||
        node.matches("[data-live-sync-gift-copy],.gift-animation-mute,button,a,input,style,script") ||
        node.querySelector("button,input,select,form,[role=button]")) return;
    if (host.id === "player-effect-vm" && !node.matches('canvas,video,[class*="gift"],[id*="gift"]') &&
        !node.querySelector('canvas,video,[class*="gift"]')) return;
    const item = { host, at: playback.liveTime(), end: Infinity, surfaces: [], bytes: 0, nodes: 0 };
    node.setAttribute("data-live-sync-gift-source", "");
    tracking.set(node, item);
    effects.add(item);
    if (effects.size > MAX_EFFECTS) {
      const oldest = effects.values().next().value;
      remove(oldest);
      dropped++;
    }
  }
  function bind() {
    for (const [host, observer] of observers) if (!host.isConnected) {
      observer.disconnect();
      observers.delete(host);
    }
    for (const host of doc.querySelectorAll(GIFT_HOSTS)) {
      if (observers.has(host) || host.closest("[data-live-sync-gift-copy]")) continue;
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const n of record.removedNodes) finish(n);
          for (const n of record.addedNodes) start(n, host);
        }
      });
      observer.observe(host, { childList: true });
      observers.set(host, observer);
      for (const node of host.children) start(node, host);
    }
  }
  function sample(surface, item, time) {
    const node = surface.node;
    if (!node || !node.isConnected) return;
    const scale = Math.min(1, 320 / surface.copy.width, 200 / surface.copy.height);
    const width = Math.max(1, Math.round(surface.copy.width * scale));
    const height = Math.max(1, Math.round(surface.copy.height * scale));
    const bytes = width * height * 4;
    if (!budget.reserve(bytes, item)) return;
    const frame = doc.createElement("canvas");
    frame.width = width;
    frame.height = height;
    try { frame.getContext("2d").drawImage(node, 0, 0, width, height); }
    catch { budget.bytes -= bytes; item.bytes -= bytes; return; }
    surface.frames.push({ time, frame, bytes });
  }
  let lastCheck = -Infinity, lastSample = -Infinity;
  function tick(position) {
    const now = performance.now();
    if (now - lastCheck > 500) { bind(); lastCheck = now; }
    const capture = now - lastSample >= 85;
    if (capture) lastSample = now;
    if (effects.size || tracking.size) {
      const live = playback.liveTime();
      for (const [node, item] of tracking) {
        if (!node.isConnected || node.parentElement !== item.host) { finish(node); continue; }
        if (!effects.has(item)) continue;
        if (!item.copy && (node.childNodes.length || node.clientWidth || node.clientHeight)) {
          item.copy = giftVisual(node, item, budget);
          if (!item.copy) { remove(item); dropped++; continue; }
          item.copy.setAttribute("data-live-sync-gift-copy", "");
          item.copy.setAttribute("aria-hidden", "true");
          item.copy.inert = true;
        }
        if (capture) for (const surface of item.surfaces) sample(surface, item, live);
      }
    }
    if (!playback.started || playback.closed) return;
    for (const item of effects) {
      if (position >= item.end || !item.host.isConnected) { remove(item); continue; }
      if (!item.copy || position < item.at) continue;
      if (!item.displayed) {
        item.displayed = true;
        item.host.append(item.copy);
        shown++;
      }
      for (const animation of item.copy.getAnimations({ subtree: true })) {
        if (animation.playState !== "paused") animation.pause();
        animation.currentTime = Math.max(0, (position - item.at) * 1000);
      }
      for (const { frames, copy } of item.surfaces) {
        let next;
        while (frames.length && frames[0].time <= position) {
          next = frames.shift();
          item.bytes -= next.bytes;
          budget.bytes -= next.bytes;
        }
        if (next) {
          const ctx = copy.getContext("2d");
          ctx.clearRect(0, 0, copy.width, copy.height);
          ctx.drawImage(next.frame, 0, 0, copy.width, copy.height);
        }
      }
    }
  }
  bind();
  return {
    tick,
    stats: () => ({ shown, dropped, bytes: budget.bytes }),
    close() {
      for (const observer of observers.values()) observer.disconnect();
      for (const node of tracking.keys()) finish(node);
      for (const item of effects) remove(item);
      css.remove();
    },
  };
}
