import { MAX_DELAY, errorText, normalizeDelay } from "./shared.js";

export const SAFETY_BUFFER = 0;
export const RETAIN_SECONDS = MAX_DELAY + 15;

// MSE can evict the paused frame while live capture continues. Freeze only
// the displayed frame, and release its pixels on resume or teardown.
export function freezeFrame(video, canvas, paused) {
  if (!paused && !canvas.hidden) {
    canvas.hidden = true;
    canvas.width = canvas.height = 0;
  } else if (paused && canvas.hidden && video.readyState >= 2 && video.videoWidth) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    canvas.hidden = false;
  }
}

// Every src/currentTime operation here belongs to the delayed output element.
export class AVPlayback {
  constructor(video, { onStatus = () => {}, onError = () => {} } = {}) {
    this.video = video;
    this.onStatus = onStatus;
    this.onError = onError;
    this.queue = [];
    this.queuedBytes = 0;
    this.maxQueuedBytes = 16 * 1024 * 1024;
    this.sequence = 0;
    this.delay = 30;
    this.started = false;
    this.held = false;
    this.userPaused = false;
    this.adjusting = false;
    this.blocked = false;
    this.closed = false;
    this.removedThrough = 0;
    this.wantPlay = false;
    this.errorHandler = () => this.fail(errorText(video.error?.message,
      `[PLAY-001] 延迟视频解码失败（MediaError ${video.error?.code || "未知"}）。`));
    video.addEventListener("error", this.errorHandler);
  }
  async configure(mime, delay) {
    if (!globalThis.MediaSource?.isTypeSupported(mime)) throw new Error(`[PLAY-002] 此浏览器不支持延迟播放格式，可使用纯音频模式。\n格式 ${mime}`);
    this.delay = normalizeDelay(delay);
    this.mediaSource = new MediaSource();
    this.url = URL.createObjectURL(this.mediaSource);
    const page = this.video.ownerDocument;
    const initialVisibility = page?.visibilityState ?? "unknown";
    let wasVisible = initialVisibility === "visible";
    const listeners = this.opening = new AbortController();
    page?.addEventListener("visibilitychange", () => { wasVisible ||= page.visibilityState === "visible"; }, { signal: listeners.signal });
    let timer;
    await new Promise((resolve, reject) => {
      // A disconnected output is intentionally abandoned, never a late PLAY-003.
      listeners.signal.addEventListener("abort", () => resolve(), { once: true });
      timer = setTimeout(() => {
        const details = [
          "等待事件 sourceopen（上限 6 秒）",
          `页面可见性 ${initialVisibility} → ${page?.visibilityState ?? "unknown"}，期间可见过：${wasVisible ? "是" : "否"}`,
          `MediaSource ${this.mediaSource.readyState}，video.readyState ${this.video.readyState}，networkState ${this.video.networkState}`,
          `格式 ${mime}`,
        ];
        reject(new Error("[PLAY-003] 延迟播放页初始化超时。\n" + details.join("\n")));
      }, 6000);
      this.mediaSource.addEventListener("sourceopen", () => {
        if (this.closed) { resolve(); return; }
        try {
          this.buffer = this.mediaSource.addSourceBuffer(mime);
          this.mime = mime;
          this.buffer.addEventListener("updateend", () => { this.pump(); this.tick(); });
          this.buffer.addEventListener("error", () => this.fail("[PLAY-004] 媒体缓冲解析失败，请重新启动。"));
          this.timer = setInterval(() => this.tick(), 250);
          resolve();
        } catch (error) { reject(new Error(errorText(error, "[PLAY-010] 无法创建音画播放缓冲。"))); }
      }, { once: true, signal: listeners.signal });
      // Register sourceopen before resource selection and explicitly start the
      // extension player's load. The source site's media is never touched.
      this.video.src = this.url;
      this.video.load();
    }).finally(() => { clearTimeout(timer); listeners.abort(); this.opening = null; });
  }
  append(bytes, sequence, mime) {
    if (this.closed) return;
    if (sequence !== this.sequence) {
      this.fail(`[PLAY-005] 音画数据不连续，请重新启动。\n预期分片 ${this.sequence}，收到 ${sequence}`);
      return;
    }
    this.sequence++;
    this.queue.push({ bytes, mime });
    this.queuedBytes += bytes.byteLength;
    if (this.queuedBytes > this.maxQueuedBytes) { this.fail(`[PLAY-006] 播放缓冲积压过多，请重新启动或选择较低画质。\n待处理 ${this.queuedBytes} 字节，上限 ${this.maxQueuedBytes} 字节`); return; }
    this.pump();
  }
  range() {
    const ranges = this.buffer?.buffered;
    return ranges?.length ? { start: ranges.start(ranges.length - 1), end: ranges.end(ranges.length - 1) } : { start: 0, end: 0 };
  }
  liveTime() {
    return this.origin === undefined ? this.range().end : Math.max(0, (performance.timeOrigin + performance.now() - this.origin) / 1000);
  }
  seekMargin() {
    return this.delay >= 0.5 ? 0.15 : 0.04 + (0.15 - 0.04) * (this.delay / 0.5);
  }
  resumeMargin() {
    return this.delay >= 0.5 ? 0.25 : 0.05 + (0.25 - 0.05) * (this.delay / 0.5);
  }
  seekTarget(start, end) {
    return Math.max(start + 0.01, Math.min(end - this.seekMargin(), this.liveTime() - this.delay));
  }
  pump() {
    if (this.closed || !this.buffer || this.buffer.updating || this.mediaSource.readyState !== "open") return;
    const { end } = this.range();
    const retention = Math.min(RETAIN_SECONDS, this.delay + 6);
    const removeBefore = this.userPaused ? end - retention : Math.min(end - retention, this.video.currentTime - 3);
    try {
      if (removeBefore > this.removedThrough + 1) {
        this.removedThrough = removeBefore;
        this.buffer.remove(0, removeBefore);
      } else if (this.queue.length) {
        const { bytes, mime } = this.queue[0];
        // Switch parsers at the corresponding init segment, after all older
        // appends finish. Already buffered frames stay on the same timeline.
        if (mime && mime !== this.mime) {
          this.buffer.changeType(mime);
          this.mime = mime;
        }
        try {
          this.buffer.appendBuffer(bytes);
          this.queue.shift();
          this.queuedBytes -= bytes.byteLength;
        } catch (error) {
          // Chrome's media quota can be reached before the time-based trim at
          // high bitrate. Reclaim already-played history, retaining the current
          // decode neighborhood. Keep this exact chunk for the updateend retry.
          const through = this.video.currentTime - 1.5;
          if (error.name !== "QuotaExceededError" || through <= this.removedThrough + 0.5) throw error;
          this.removedThrough = through;
          this.buffer.remove(0, through);
        }
      }
    } catch (error) {
      this.fail(errorText(error, error.name === "QuotaExceededError"
        ? "[PLAY-007] 浏览器音画缓存已达到内存上限，已安全停止。请选择较低画质或较短延迟后重新启动。"
        : "[PLAY-008] 媒体缓冲无法继续，请重新启动。"));
    }
  }
  setDelay(value) {
    const next = normalizeDelay(value);
    if (next === this.delay) return;
    clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    this.delay = next;
    if (this.held || this.userPaused) return;
    if (this.started) {
      this.video.pause();
      // The previous target may still be filling. Never rewind played content
      // when reducing a pending wait to a target that still needs more time.
      this.adjusting = next > this.liveTime() - this.video.currentTime;
      if (!this.adjusting) {
        const { start, end } = this.range();
        this.video.currentTime = Math.max(this.video.currentTime, this.seekTarget(start, end));
      }
    }
    this.tick();
  }
  // Keep capture, encoding and the MSE queue running during a user pause.
  // Resume at the selected live delay, even after a long pause.
  setUserPaused(paused) {
    if (this.closed || this.held || paused === this.userPaused) return;
    this.userPaused = paused;
    clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    this.adjusting = false;
    if (paused) this.video.pause();
    else if (this.started) {
      const { start, end } = this.range();
      if (end - start >= Math.max(this.delay, this.resumeMargin())) {
        this.video.currentTime = this.seekTarget(start, end);
      } else {
        this.started = false;
      }
    }
    this.tick();
  }
  async play(userGesture = false) {
    if (this.closed || this.held || this.userPaused || this.adjusting || !this.started || this.wantPlay || (this.blocked && !userGesture)) return;
    this.wantPlay = true;
    try { await this.video.play(); this.blocked = false; }
    catch (error) {
      if (error.name === "NotAllowedError") this.blocked = true;
      else if (error.name !== "AbortError") this.fail(errorText(error, "[PLAY-009] 无法播放延迟音画。"));
    } finally { this.wantPlay = false; }
  }
  tick() {
    if (this.closed || this.held) return;
    const { start, end } = this.range();
    const desired = this.delay;
    const resumeMargin = this.resumeMargin();
    const minStart = Math.max(desired, resumeMargin);
    let remaining = Math.max(0, desired - (this.liveTime() - this.video.currentTime));
    if (!this.userPaused && !this.started && end - start >= minStart) {
      this.video.currentTime = this.seekTarget(start, end);
      this.started = true;
    }
    if (this.started && !this.userPaused) {
      if (this.adjusting && remaining <= 0.005) {
        this.adjusting = false;
        clearTimeout(this.resumeTimer);
        this.resumeTimer = null;
        // A background timer can wake late. Advance once, without changing speed.
        if (this.liveTime() - this.video.currentTime > desired + 0.1) {
          this.video.currentTime = Math.max(this.video.currentTime, this.seekTarget(start, end));
        }
      }
      // Sub-second steps need a deadline between the regular 250 ms ticks.
      if (this.adjusting && !this.resumeTimer && this.origin !== undefined) {
        this.resumeTimer = setTimeout(() => {
          this.resumeTimer = null;
          this.tick();
        }, Math.ceil(remaining * 1000));
      }
      if (!this.adjusting) {
        // No speed changes. Recover from stalls/background suspension by one
        // bounded seek in our player, keeping audio and video on the same clock.
        if (this.liveTime() - this.video.currentTime > desired + 1.5 || this.video.currentTime < start) {
          this.video.pause();
          this.video.currentTime = this.seekTarget(start, end);
        }
        if (this.video.paused && end - this.video.currentTime > resumeMargin) void this.play();
      }
    }
    remaining = Math.max(0, desired - (this.liveTime() - this.video.currentTime));
    if (!this.started) remaining = Math.max(remaining, minStart - (end - start));
    this.onStatus({ phase: !this.started ? "capturing" : !this.userPaused && this.video.readyState < 3 ? "interrupted" : "running",
      userPaused: this.userPaused,
      bufferRemaining: !this.started ? remaining : 0, pauseRemaining: this.adjusting ? remaining : 0,
      actualDelay: this.started ? Math.max(0, end - this.video.currentTime) : null,
      clockDelay: this.started ? Math.max(0, this.liveTime() - this.video.currentTime) : null,
      bufferedSeconds: end - start, blocked: this.blocked,
      notice: this.blocked ? "等待播放"
        : this.started && this.video.readyState < 3 ? "等待直播恢复" : "" });
    this.pump();
  }
  hold() {
    this.held = true;
    this.opening?.abort();
    clearTimeout(this.resumeTimer);
    clearInterval(this.timer);
    this.video.pause();
  }
  fail(error) { if (!this.closed) { this.close(); this.onError(error); } }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.hold();
    this.video.removeEventListener("error", this.errorHandler);
    this.video.removeAttribute("src");
    this.video.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.queue = [];
    this.queuedBytes = 0;
  }
}
