import { CHANNEL, errorText, normalizeDelay, withTimeout } from "./shared.js";
import { AVEncoder } from "./av-encoder.js";
import { AVPlayback } from "./av-playback.js";
import { VIDEO_PRESETS, videoMime, queueBudget } from "./video-options.js";
import { isBiliRoom } from "./bili-room.js";
import { bindPause, createControls, createPicture } from "./bili-controls.js";
import { delayDanmaku } from "./bili-danmaku.js";

function findSource() {
  const docs = [document];
  for (const iframe of document.querySelectorAll("iframe")) {
    const doc = iframe.contentDocument;
    if (doc && isBiliRoom(doc.URL)) docs.push(doc);
  }
  return docs.flatMap(doc => [...doc.querySelectorAll("#live-player video")])
    .filter(v => v.isConnected && v.videoWidth && v.readyState >= 2 && !v.paused && !v.ended && v.clientWidth)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
}

// Chrome's element tracks can lack sampleRate and channelCount in getSettings.
// Inspect a single audio frame before configuring AAC, without retaining it.
export function captureSource(source) {
  // Chromium can share the native tracks with srcObject even when the JS
  // wrappers differ. Only stop tracks owned by this session.
  if (source.srcObject?.getTracks && source.srcObject?.clone) return source.srcObject.clone();
  return source.captureStream();
}

async function audioFormat(track, signal) {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  try {
    const { value } = await withTimeout(reader.read(), 4000, r => r.value?.close(), "[BILI-001] 等待原播放器音轨超时。", signal);
    if (!value) throw new Error("[BILI-002] 直播音轨已结束。");
    const { sampleRate, numberOfChannels } = value;
    value.close();
    if (![44100, 48000].includes(sampleRate) || ![1, 2].includes(numberOfChannels)) {
      throw new Error("[BILI-003] 当前音轨格式需要使用独立标签页。");
    }
    return [sampleRate, numberOfChannels];
  } finally { await reader.cancel().catch(() => {}); }
}

// Keep native mute toggles (including Bilibili's initial autoplay mute) intact.
// Element capture is pre-volume. Only the delayed element should be audible.
export function routeVolume(source, video) {
  // An exact zero would suppress the next native slider write of 0 (no
  // volumechange). This positive double rounds to exact zero in float PCM.
  const silent = Number.MIN_VALUE;
  let volume = source.volume;
  // Bilibili's slider reads the source volume on every hover. Project the
  // actual output level onto its existing track without replacing its handlers.
  const doc = source.ownerDocument;
  const meter = doc?.createElement("style");
  if (meter) doc.head.append(meter);
  const sync = () => {
    if (source.volume !== silent) {
      volume = source.volume;
      if (volume) source.volume = silent;
    }
    video.volume = volume;
    video.muted = source.muted;
    if (meter) {
      const level = Math.round(volume * 100);
      const control = "#live-player .web-player-controller-wrap .volume .vertical-slider-wrap";
      meter.textContent = video.muted ? "" : `
        ${control} .number { font-size: 0 !important }
        ${control} .number::after { content: "${level}"; font-size: 12px }
        ${control} .slider-track { height: ${level}% !important }
        ${control} .slider-handle { top: ${100 - level}% !important }
      `;
    }
  };
  source.addEventListener("volumechange", sync);
  sync();
  return () => {
    source.removeEventListener("volumechange", sync);
    meter?.remove();
    video.muted = true;
    if (source.volume === silent) source.volume = volume;
  };
}

let current;
export async function startBiliPlayer(initial) {
  if (!isBiliRoom(location.href) || window !== window.top || current) {
    return { error: "[BILI-004] 此网页无法启动新的原位播放。" };
  }
  const source = findSource();
  if (!source?.captureStream) return { error: "[BILI-005] 未找到正在播放的 B 站直播，请先播放或选择独立标签页。" };
  const state = { ...initial, bufferRemaining: initial.delay };
  let controls, active, timer, waitingSince, starting = true;
  let paused = false;
  const message = (type, data = {}) => chrome.runtime.sendMessage({
    channel: CHANNEL, target: "worker", sessionId: state.sessionId, type, ...data,
  });
  const update = changes => {
    const previous = state.phase;
    Object.assign(state, changes);
    controls?.update(state);
    active?.picture.update(state);
    if (!starting && state.active && previous !== state.phase) void message("INLINE_CHANGED").catch(() => {});
  };

  function release(replacing = false) {
    const media = active;
    if (!media) return;
    active = null;
    media.events.abort();
    media.danmaku?.close(replacing);
    media.playback?.close();
    media.restore?.();
    media.picture?.layer.remove();
    media.stream?.getTracks().forEach(track => track.stop());
    void media.encoder?.close();
  }
  function stop(error = "") {
    if (!state.active) return;
    state.active = false;
    state.phase = error ? "interrupted" : "idle";
    state.error = error;
    current = null;
    if (globalThis.__liveAudioSyncSession === state.sessionId) delete globalThis.__liveAudioSyncSession;
    clearInterval(timer);
    window.removeEventListener("pagehide", leave);
    if (chrome.runtime.id) chrome.runtime.onMessage.removeListener(receive);
    release();
    controls?.close();
    if (error && !starting && chrome.runtime.id) void message("INLINE_ENDED", { error }).catch(() => {});
  }
  const leave = () => stop("[BILI-006] 直播页面已离开，请重新开始延迟。");

  function applyQuality(media, key) {
    const preset = VIDEO_PRESETS[key], budget = queueBudget(preset.bitrate);
    media.encoder.maxBytes = Math.max(media.encoder.maxBytes, budget.pending);
    media.playback.maxQueuedBytes = Math.max(media.playback.maxQueuedBytes, budget.playback);
    update({ quality: key, videoBitrate: preset.bitrate, targetFps: preset.fps });
  }

  async function changeQuality(key) {
    const media = active;
    if (!media?.encoder || media.waiting || !Object.hasOwn(VIDEO_PRESETS, key)) throw new Error("[BILI-007] 暂时无法切换画质，请等待画面就绪。");
    await media.encoder.switchPreset(VIDEO_PRESETS[key]);
    if (active !== media || media.waiting) throw new Error("[BILI-014] 直播已切换，请重试。");
    applyQuality(media, key);
  }

  function receive(request, sender, respond) {
    if (sender.id !== chrome.runtime.id || request?.channel !== CHANNEL ||
        request.target !== "inline" || request.sessionId !== state.sessionId) return;
    try {
      switch (request.type) {
        case "STATE": break;
        case "STOP": stop(); break;
        case "QUALITY":
          changeQuality(request.quality).then(() => respond({ ok: true, state }),
            error => respond({ ok: false, error: error.message }));
          return true;
        case "DELAY":
          state.delay = normalizeDelay(request.delay);
          active?.playback?.setDelay(state.delay);
          update({});
          break;
        default: return;
      }
      respond({ ok: true, state });
    } catch (error) { respond({ ok: false, error: error.message }); }
  }
  async function command(type, data) {
    try {
      if (type === "STOP") {
        stop();
        await message("INLINE_STOPPED");
        return;
      }
      if (type === "PLAY") {
        if (active?.waiting) return;
        if (paused) { paused = false; return active?.playback?.setUserPaused(false); }
        return await active?.playback?.play(true);
      }
      const reply = await message(type, data);
      if (!reply?.ok) throw new Error(reply?.error || "[BILI-008] 延迟控制未响应。");
    } catch (error) {
      if (type === "STOP" || !chrome.runtime.id) stop();
      else update({ notice: error.message });
    }
  }

  // Every asynchronous stage belongs to exactly one connection. The
  // rejection path must obey the same ownership rule as the success path.
  function connect(input, replacing = false) {
    const media = active = { input, events: new AbortController(), lastFragment: performance.now(), opening: true };
    const toggle = () => {
      if (media !== active || media.waiting || !media.playback) return;
      paused = !paused;
      media.playback.setUserPaused(paused);
    };
    media.picture = createPicture(input, toggle);
    return openMedia(media, toggle).catch(error => {
      if (active !== media || media.events.signal.aborted) return;
      stop(errorText(error, replacing ? "[BILI-011] 无法重新连接直播。" : "[BILI-013] 当前直播无法原位播放，请选择独立标签页。"));
    });
  }

  async function openMedia(media, toggle) {
    const { input, picture } = media;
    const { video } = picture;
    const fail = error => {
      if (active !== media || media.waiting) return;
      if (input.paused || !input.isConnected || media.stream?.getTracks().some(t => t.readyState === "ended")) reconnect();
      else stop(errorText(error, "[BILI-009] 原位播放失败，请尝试独立标签页。"));
    };
    update({ phase: "capturing", notice: "等待直播画面…", userPaused: paused, blocked: false, pauseRemaining: 0, bufferRemaining: state.delay,
      outputFps: null, sourceWidth: input.videoWidth, sourceHeight: input.videoHeight });
    media.stream = captureSource(input);
    const [audio] = media.stream.getAudioTracks(), [track] = media.stream.getVideoTracks();
    if (!audio || !track) throw new Error("[BILI-010] 直播缺少可用的音轨或视频轨，请选择独立标签页。");
    media.restore = routeVolume(input, video);
    const showPaused = bindPause(input, toggle, media.events.signal);
    for (const t of [audio, track]) t.addEventListener("ended", reconnect, { signal: media.events.signal });
    input.addEventListener("pause", reconnect, { signal: media.events.signal });
    let sequence = 0, sampleTime = 0, frames = 0, bytes = 0, reportAt = 0;
    let beganAt = 0, waits = 0, lastFrameAt = 0, longestGap = 0;
    const signal = media.events.signal;
    const originalStream = input.srcObject;
    if (originalStream?.getTracks && originalStream?.clone) {
      for (const t of originalStream.getTracks()) t.addEventListener("ended", reconnect, { signal });
      for (const event of ["addtrack", "removetrack"]) originalStream.addEventListener(event, reconnect, { signal });
      media.originalStream = originalStream;
    }
    video.addEventListener("playing", () => { beganAt ||= performance.now(); }, { signal });
    video.addEventListener("waiting", () => {
      if (beganAt && !video.seeking && !video.paused) waits++;
    }, { signal });
    const presented = now => {
      if (signal.aborted) return;
      if (lastFrameAt && !video.seeking && !video.paused) longestGap = Math.max(longestGap, now - lastFrameAt);
      lastFrameAt = now;
      video.requestVideoFrameCallback(presented);
    };
    for (const event of ["pause", "seeking"]) video.addEventListener(event, () => { lastFrameAt = 0; }, { signal });
    video.requestVideoFrameCallback?.(presented);
    const playback = media.playback = new AVPlayback(video, {
      onError: fail,
      onStatus(status) {
        if (active !== media || signal.aborted) return;
        const now = performance.now();
        const stats = video.getVideoPlaybackQuality();
        const count = stats.totalVideoFrames - stats.droppedVideoFrames;
        if (video.paused || !sampleTime || now - sampleTime >= 2000) {
          state.outputFps = video.paused || !sampleTime ? null : (count - frames) * 1000 / (now - sampleTime);
          sampleTime = now;
          frames = count;
        }
        showPaused(status.userPaused);
        if (now - reportAt >= 1000) {
          reportAt = now;
          const overlay = media.danmaku?.stats();
          const mode = state.acceleration === "prefer-hardware" ? "优先硬编" : state.acceleration === "prefer-software" ? "优先软编" : "自动编码";
          const info = [mode, `预热 ${state.warmupMs ?? 0} ms`, `播放 ${beganAt ? ((now - beganAt) / 1000).toFixed(1) : 0} s`,
            `延迟 ${status.clockDelay?.toFixed(3) ?? "—"} s`, `缓存 ${status.bufferedSeconds.toFixed(2)} s`,
            `显示 ${count} 帧`, `丢弃 ${stats.droppedVideoFrames} 帧`, `等待 ${waits} 次`, `最长帧间隔 ${Math.round(longestGap)} ms`,
            `弹幕 ${overlay?.bullets || 0}`, `聊天 ${overlay?.messages || 0}`, `礼物特效 ${overlay?.gifts.shown || 0}`];
          controls.host.title = info.join(" · ");
        }
        update({ ...status, notice: status.userPaused ? "已暂停" : status.blocked ? "需要点击播放" : status.phase === "interrupted" ? "正在恢复画面…" : "",
          outputWidth: video.videoWidth, outputHeight: video.videoHeight });
      },
    });
    if (paused) playback.setUserPaused(true);
    media.danmaku = delayDanmaku(input, playback);
    const [rate, channels] = await audioFormat(audio, signal);
    if (active !== media || media.waiting) return;
    const preset = VIDEO_PRESETS[state.quality];
    await playback.configure(videoMime(preset), state.delay);
    if (active !== media || media.waiting) return;
    const start = media.lastFragment = performance.now();
    const encoder = media.encoder = new AVEncoder({
      preset, geometry: null, elementCapture: true, maxBytes: queueBudget(preset.bitrate).pending,
      onFormat: format => {
        if (active === media && !signal.aborted) Object.assign(state, format, {
          sourceWidth: input.videoWidth, sourceHeight: input.videoHeight,
          acceleration: encoder.acceleration, warmupMs: encoder.warmupMs,
        });
      },
      onClock: origin => { playback.origin = origin; },
      onBytes(chunk, mime) {
        if (active !== media || signal.aborted) return;
        media.lastFragment = performance.now();
        bytes += chunk.byteLength;
        state.encodedMbps = bytes * 8 / 1000 / Math.max(100, media.lastFragment - start);
        playback.append(chunk, sequence++, mime);
      },
      onError: fail,
    });
    applyQuality(media, state.quality);
    await encoder.start(track, audio, rate, channels);
    if (signal.aborted) return;
    media.lastFragment = performance.now();
    media.opening = false;
  }

  // A native pause, line switch or video replacement can end both captured
  // tracks. Discard the old timeline and wait for Bilibili's next live frame.
  function reconnect() {
    if (!active || !state.active || active.waiting) return;
    // Freeze the last delayed frame and keep hiding incoming chat until the
    // live player resumes. Exposing the live frame here would spoil the delay.
    active.waiting = true;
    active.events.abort();
    active.playback.hold();
    void active.encoder?.close();
    active.stream.getTracks().forEach(track => track.stop());
    waitingSince = performance.now();
    update({ phase: "interrupted", notice: "等待直播继续", userPaused: paused, blocked: false, bufferRemaining: 0, pauseRemaining: 0 });
  }
  function check() {
    if (!chrome.runtime.id || !controls.host.isConnected || !isBiliRoom(location.href)) return leave();
    const now = performance.now();
    if (active.input.ownerDocument !== document && !active.input.ownerDocument.defaultView?.frameElement?.isConnected) return leave();
    if (active.waiting) {
      const next = findSource();
      if (next) {
        release(true);
        try { void connect(next, true); }
        catch (error) { stop(errorText(error, "[BILI-015] 无法重建播放图层。")); }
      } else if (now - waitingSince > 20000 && (!active.input.isConnected || !active.input.paused)) leave();
      return;
    }
    if (!active.input.isConnected || !active.picture.layer.isConnected ||
        (active.originalStream && active.input.srcObject !== active.originalStream)) return reconnect();
    if (now - active.lastFragment > (active.opening ? 25000 : 15000)) stop("[BILI-012] 长时间没有收到直播音画，已恢复原播放。");
  }

  try {
    current = state;
    globalThis.__liveAudioSyncSession = state.sessionId;
    chrome.runtime.onMessage.addListener(receive);
    window.addEventListener("pagehide", leave);
    controls = createControls(source, command);
    timer = setInterval(check, 500);
    // Return control to the worker as soon as STOP is routable. Loading,
    // warm-up and buffering must never monopolize its mutation queue.
    void connect(source);
  } catch (error) { stop(errorText(error, "[BILI-016] 无法创建原位播放器。")); }
  starting = false;
  return state;
}
