import { reconnectTest } from "./inline-regression.js";
import { installControls } from "../playback-ui.js";
import { AVPlayback } from "../av-playback.js";
import { AVEncoder } from "../av-encoder.js";
import { VIDEO_PRESETS, videoMime, queueBudget } from "../video-options.js";
import { delayDanmaku } from "../bili-danmaku.js";
import { routeVolume, captureSource } from "../bili-inline.js";
import { AV_CHANNEL } from "../shared.js";

installControls();
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const query = new URLSearchParams(location.search);
function check(condition, message) { if (!condition) throw new Error(message); }
async function until(predicate, description, ms = 3000) {
  const end = performance.now() + ms;
  while (!predicate()) {
    if (performance.now() > end) throw new Error(description + " 超时");
    await sleep(25);
  }
}

async function inFrame(url, run) {
  const frame = document.createElement("iframe");
  frame.src = url;
  const loaded = new Promise(resolve => frame.onload = resolve);
  $("fixtures").append(frame);
  try { await loaded; return await run(frame.contentDocument); }
  finally { frame.remove(); }
}

async function overlayTest() {
  const root = $("fixtures");
  root.innerHTML = '<div id="live-player"><video></video><div class="web-player-danmaku" style="position:relative"><div class="danmaku-item-container" style="height:120px"></div></div></div><div style="height:80px;overflow:auto"><div id="chat-items"></div></div>';
  const playback = { started: false, origin: undefined, liveTime: () => 20, video: { currentTime: 0, paused: true } };
  const overlay = delayDanmaku(root.querySelector("video"), playback);
  const chat = $("chat-items"), bullets = root.querySelector(".danmaku-item-container");
  function add(count, container, className) {
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const item = document.createElement("div");
      item.className = className;
      item.textContent = String(i);
      fragment.append(item);
    }
    container.append(fragment);
  }
  try {
    add(1, chat, "chat-item");
    add(1, bullets, "bili-danmaku-x-dm bili-danmaku-x-show");
    await sleep(80);
    check(!overlay.stats().bullets && !overlay.stats().messages, "预热期间提前显示");
    playback.started = true;
    playback.origin = 0;
    await until(() => overlay.stats().bullets === 1 && overlay.stats().messages === 1, "预热后显示");
    add(3001, chat, "chat-item");
    add(40, bullets, "bili-danmaku-x-dm bili-danmaku-x-show");
    await sleep(100);
    check(chat.querySelectorAll("[data-live-sync-pending]").length === 3001, "聊天提前泄露");
    playback.video.currentTime = 20;
    await until(() => overlay.stats().messages === 3002 && overlay.stats().bullets === 41, "队列溢出后恢复全部消息");
    check(!chat.querySelector("[data-live-sync-pending]"), "到期后仍有隐藏消息");
    const copies = root.querySelector("[data-live-sync=danmaku]").children;
    check(copies.length === 40 && [...copies].every((el, i) => el.textContent === String(i)), "批量弹幕顺序");
    playback.video.currentTime = 30;
    await until(() => !copies.length, "过期回收");
  } finally {
    overlay.close();
    root.replaceChildren();
  }
}

function press(button, key) {
  button.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true }));
}

async function controlTest() {
  const frame = document.createElement("iframe");
  const html = await (await fetch("../control.html")).text();
  const state = { mode: "av", quality: "720p30", region: "player", inlineRegion: "player", delay: 3, phase: "idle" };
  const saves = [];
  let finish;
  window.popupRequest = async msg => {
    if (msg.type === "VIDEO_OPTIONS") {
      saves.push(msg.options);
      return new Promise(resolve => {
        finish = ok => {
          if (ok) Object.assign(state, msg.options);
          resolve({ ok, state: { ...state } });
        };
      });
    }
    return { ok: true, state: { ...state } };
  };
  const setup = `<script>
    window.chrome ??= {};
    chrome.tabs = {query:async()=>[{id:3,title:"直播间",url:"https://live.bilibili.com/82568"}]};
    chrome.storage = {local:{get:async()=>({releaseCheck:{nextCheck:Date.now()+60000}})},onChanged:{addListener(){}}};
    chrome.runtime = {getManifest:()=>({version:"2.0.0",web_accessible_resources:[{resources:["bili-inline.js"]}]}),
      sendMessage:window.parent.popupRequest,onMessage:{addListener(){}}};
  </script>`;
  frame.srcdoc = html.replace("<head>", '<head><base href="../">' + setup);
  frame.style.cssText = "width:380px;height:560px";
  $("preview").append(frame);
  try {
    const el = id => frame.contentDocument.getElementById(id);
    await until(() => el("quality")?.offsetWidth && !el("quality").disabled, "插件面板加载");
    const quality = el("quality"), region = el("region");
    region.click();
    const list = el("region-options");
    check(list.matches(":popover-open") && list.children.length === 4, "采集范围菜单");
    press(region, "End");
    check(!saves.length && list.firstElementChild.getAttribute("aria-selected") === "true", "浏览选项时不应提前保存");
    press(region, "Enter");
    await until(() => saves.length === 1, "提交范围");
    check(saves[0].region === "tab" && saves[0].quality === "720p30" && quality.disabled && region.disabled, "保存中锁定两组设置");
    finish(true);
    await until(() => !quality.disabled && el("bili-field").hidden, "切换整个标签页");
    quality.click();
    el("quality-options").lastElementChild.click();
    check(saves[1]?.region === "tab" && saves[1]?.quality === "1080p60", "切换画质丢失范围");
    finish(false);
    await until(() => !quality.disabled, "保存失败后恢复可操作");
    check(quality.textContent === "720p / 30fps" && !el("error").hidden, "保存失败未恢复画质");
    quality.click();
    region.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    check(!el("quality-options").matches(":popover-open"), "点击其他控件未关闭菜单");
  } finally {
    frame.remove();
    delete window.popupRequest;
  }
}

async function viewerTest() {
  // Render the shipping viewer unchanged except for the two extension APIs.
  const frame = document.createElement("iframe");
  const html = await (await fetch("../viewer.html")).text();
  const bridge = new BroadcastChannel(AV_CHANNEL(""));
  const messages = [];
  window.viewerRequest = async msg => {
    messages.push(msg);
    if (msg.type === "DELAY") bridge.postMessage({ type: "DELAY", delay: msg.delay });
    if (msg.type === "QUALITY") return msg.quality === "1080p60" ? { ok: false } : { ok: true, state: { quality: msg.quality } };
    return { ok: true };
  };
  const setup = '<script>window.chrome ??= {}; chrome.storage={local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener(){}}};chrome.runtime={sendMessage:window.parent.viewerRequest};</script>';
  frame.srcdoc = html.replace(/(src|href)="(?:\.\/)?/g, '$1="../').replace("<head>", "<head>" + setup);
  $("preview").append(frame);
  let ready = false;
  bridge.onmessage = ({ data }) => {
    if (data.type === "HELLO") bridge.postMessage({ type: "CONFIG", tabTitle: "本地测试", delay: 3, alignAudio: true,
      quality: "720p30", mime: videoMime(VIDEO_PRESETS["720p30"]) });
    if (data.type === "READY") ready = true;
  };
  try {
    await until(() => ready, "独立播放页 READY", 8000);
    const doc = frame.contentDocument;
    const el = id => doc.getElementById(id);
    check(doc.title === "本地测试" && el("title").textContent === doc.title && el("title").title === doc.title &&
      frame.contentWindow.getComputedStyle(el("title")).fontWeight === "500", "上栏标题");
    const slider = el("delay-slider"), trigger = el("delay-toggle"), panel = el("quick-settings");
    check(panel.hidden && !slider.clientWidth && !el("quality").clientWidth && el("volume").clientWidth, "下栏应只常驻音量滑条");
    for (const width of [320, 380, 720, 800, 1024, 1440]) {
      frame.style.width = width + "px";
      check(doc.documentElement.scrollWidth <= width, width + "px 下播放器溢出");
      trigger.click();
      check(panel.offsetLeft >= 0 && panel.offsetLeft + panel.offsetWidth <= width, width + "px 设置越界");
      trigger.click();
    }
    frame.style.width = "100%";
    trigger.click();
    check(slider.clientWidth > 60 && el("quality").clientWidth > 0 && doc.activeElement === slider, "点秒数展开量程和画质");
    const sliderStyle = frame.contentWindow.getComputedStyle(slider);
    check(sliderStyle.getPropertyValue("--rail").trim() === "#00aeec", "滑条与原位播放颜色不一致");
    slider.value = "24.3";
    slider.dispatchEvent(new Event("input"));
    check(!messages.length && el("delay-value").textContent === "24.3", "拖动时只显示预览");
    slider.dispatchEvent(new Event("change"));
    check(messages.at(-1)?.delay === 24.3 && el("delay-value").textContent === "24.3", "滑条预览与提交");
    await until(() => slider.value === "24.3", "同步拖动结果");
    const quality = el("quality"), list = el("quality-options");
    quality.click();
    press(quality, "ArrowDown");
    press(quality, "Escape");
    check(!panel.hidden && !list.matches(":popover-open") && messages.length === 1, "Esc 应取消预选并保留设置面板");
    quality.click();
    list.children[1].click();
    await until(() => !quality.disabled && quality.textContent === "720p / 60fps", "切换画质");
    quality.click();
    list.lastElementChild.click();
    await until(() => !quality.disabled && !el("control-error").hidden, "显示切档失败");
    check(quality.textContent === "720p / 60fps", "切档失败后恢复上一次成功的画质");
    trigger.click();
    el("pause").click();
    check(el("phase").textContent === "已暂停", "缓冲时暂停");
    el("play").click();
    el("mute").click();
    check(el("video").muted, "静音");
    // The unattended test frame cannot request browser fullscreen without a
    // gesture. Exercise the real visibility timer and control reparenting.
    const stage = el("stage"), controls = el("quick-controls");
    Object.defineProperty(doc, "fullscreenElement", { configurable: true, value: stage });
    doc.dispatchEvent(new Event("fullscreenchange"));
    check(stage.contains(controls) && stage.hasAttribute("data-awake"), "全屏首次显示下栏");
    await until(() => !stage.hasAttribute("data-awake"), "全屏静置自动隐藏", 3500);
    stage.dispatchEvent(new PointerEvent("pointermove"));
    check(stage.hasAttribute("data-awake"), "移动鼠标唤回下栏");
    delete doc.fullscreenElement;
    doc.dispatchEvent(new Event("fullscreenchange"));
    check(el("viewer-footer").contains(controls), "退出全屏恢复下栏");
    el("switch-audio").click();
    check(messages.at(-1)?.type === "SWITCH_TO_AUDIO", "切回纯音频");
    bridge.postMessage({ type: "STOP" });
    await until(() => el("quick-controls").hidden && el("phase").textContent === "已停止", "关闭播放页");
  } finally {
    bridge.close();
    frame.remove();
    delete window.viewerRequest;
  }
}

async function mediaTest() {
  const preset = VIDEO_PRESETS["720p30"];
  const canvas = document.createElement("canvas"), video = document.createElement("video");
  canvas.width = 640;
  canvas.height = 360;
  video.muted = true;
  $("preview").append(video);
  const paint = canvas.getContext("2d");
  const timer = setInterval(() => {
    paint.fillStyle = "#162233";
    paint.fillRect(0, 0, canvas.width, canvas.height);
    paint.fillStyle = "white";
    paint.font = "24px system-ui";
    paint.fillText(performance.now().toFixed(1) + " ms", 32, 72);
  }, 33);
  const context = new AudioContext({ sampleRate: 48000 });
  const audio = context.createMediaStreamDestination();
  const osc = context.createOscillator();
  osc.connect(audio);
  osc.start();
  const stream = new MediaStream([...canvas.captureStream(30).getTracks(), ...audio.stream.getTracks()]);
  const source = document.createElement("video");
  source.srcObject = stream;
  const owned = captureSource(source);
  let seq = 0, status, failure;
  const onError = error => { failure = error; };
  const player = new AVPlayback(video, { onStatus: value => { status = value; }, onError });
  const encoder = new AVEncoder({ preset, elementCapture: true, maxBytes: queueBudget(preset.bitrate).pending,
    onBytes: (bytes, mime) => player.append(bytes, seq++, mime), onClock: origin => { player.origin = origin; },
    onFormat() {}, onError });
  const wait = (fn, label, ms) => until(() => { if (failure) throw new Error(failure); return fn(); }, label, ms);
  try {
    await context.resume();
    await player.configure(videoMime(preset), 1);
    await encoder.start(owned.getVideoTracks()[0], owned.getAudioTracks()[0], 48000, 2);
    await wait(() => video.currentTime > .4, "真实音画首帧", 10000);
    player.setDelay(6);
    const held = video.currentTime;
    await sleep(200);
    player.setDelay(2);
    check(video.paused && Math.abs(video.currentTime - held) < .05, "连续调节引起回跳");
    await wait(() => !video.paused && video.currentTime > held + .4, "实际延迟到达目标");
    const delay = status.clockDelay;
    check(Math.abs(delay - 2) < .18, "时钟延迟偏差 " + delay);
    await encoder.switchPreset(VIDEO_PRESETS["720p60"]);
    canvas.width = 320;
    canvas.height = 240;
    await wait(() => video.videoWidth === 320 && video.videoHeight === 240, "切档后尺寸变化", 6500);
    player.setUserPaused(true);
    await sleep(400);
    player.setUserPaused(false);
    await wait(() => !video.paused && !video.seeking, "暂停后恢复");
    return "目标 2 秒，时钟延迟 " + delay.toFixed(3) + " 秒";
  } finally {
    clearInterval(timer);
    player.close();
    await encoder.close();
    owned.getTracks().forEach(track => track.stop());
    const alive = stream.getTracks().every(track => track.readyState === "live");
    stream.getTracks().forEach(track => track.stop());
    osc.stop();
    await context.close();
    video.remove();
    check(alive, "关闭采集时意外结束原轨");
  }
}

const cases = [
  ["离线音频", () => inFrame("offline-audio.html?autorun", async doc => {
    await until(() => doc.body.dataset.result, "离线音频");
    check(doc.body.dataset.result === "passed", doc.querySelector("#summary").textContent);
  })],
  ["礼物特效", () => inFrame("bili-effects.html", async doc => {
    const result = doc.querySelector("#result");
    await until(() => result.dataset.ok, "礼物回放");
    check(result.dataset.ok === "true", result.textContent);
  })],
  ["弹幕批处理与聊天积压", overlayTest],
  ["原位音量归零", async () => {
    const source = document.createElement("video"), output = document.createElement("video");
    source.volume = .6;
    const restore = routeVolume(source, output);
    try {
      await sleep(40);
      check(output.volume === .6 && Math.fround(source.volume) === 0, "路由音量");
      source.volume = 0;
      await until(() => output.volume === 0, "原生滑条归零");
    } finally { restore(); }
    check(source.volume === 0, "停止时覆盖了用户音量");
  }],
  ["换源时旧连接晚到", () => reconnectTest($("fixtures"), check, until)],
  ["插件面板选择、保存与回退", controlTest],
  ["独立播放页交互和窄窗口", viewerTest],
  ["真实编解码、连续调节、切档与原轨保护", mediaTest],
];

async function run() {
  $("run").disabled = true;
  $("results").replaceChildren();
  $("summary").textContent = "正在验证…";
  const results = [];
  for (const [name, execute] of cases) {
    const item = document.createElement("li");
    item.textContent = name + "…";
    $("results").append(item);
    try {
      const detail = await execute();
      item.textContent = "通过　" + name + (detail ? " · " + detail : "");
    } catch (error) {
      item.dataset.result = "failed";
      item.textContent = "失败　" + name + " · " + error.message;
    }
    results.push(item.textContent);
  }
  const passed = results.filter(s => s.startsWith("通过")).length;
  $("summary").textContent = passed + " / " + results.length + " 组通过";
  document.body.dataset.result = passed === results.length ? "passed" : "failed";
  $("run").disabled = false;
  if (query.has("report")) await fetch("/report/" + query.get("report"), { method: "POST", body: JSON.stringify({ results, passed }) });
}
$("run").onclick = run;
if (query.has("autorun")) void run();
