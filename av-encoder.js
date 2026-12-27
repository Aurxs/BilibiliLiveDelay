import { VIDEO_RATE, initSegment, mediaSegment } from "./fragmented-mp4.js";
import { errorText, rethrowAt, withTimeout } from "./shared.js";
import { measureAacPriming } from "./aac-priming.js";
import { cropPixels, outputSize, encoderConfig, videoMime } from "./video-options.js";

export const FRAGMENT_DURATION = VIDEO_RATE / 8;

// Audio samples are the master clock. Anchor each processor's possibly
// unrelated timestamp origin once. Map video capture times to the audio sample
// clock as it advances, including small differences in device clock rates.
export class CaptureClock {
  audioFrames = 0;
  observeAudio(timestamp, frames, rate, now) {
    // Chromium exposes audio capture time relative to this document in
    // recent versions. Older processors can expose a track-local epoch.
    this.audioStart ??= { timestamp, now: Math.abs(timestamp - now) < 500000 ? timestamp : now };
    const elapsed = timestamp - this.audioStart.timestamp;
    const sampleTime = Math.round(this.audioFrames * VIDEO_RATE / rate);
    const correction = sampleTime - elapsed;
    if (this.correction !== undefined && Math.abs(correction - this.correction) > 250000) {
      throw new Error("[ENC-001] 采集音频时间戳发生跳变，已停止以免音画失步。");
    }
    this.correction = correction;
    this.audioFrames += frames;
    return sampleTime;
  }
  videoTime(timestamp, now) {
    this.videoStart ??= { timestamp, now };
    if (!this.audioStart) return null;
    return Math.round(timestamp - this.videoStart.timestamp + this.videoStart.now - this.audioStart.now + this.correction);
  }
}

export class AVEncoder {
  constructor({ preset, geometry, maxBytes, onBytes, onFormat, onClock, onError, elementCapture = false }) {
    Object.assign(this, { preset, geometry, maxBytes, onBytes, onFormat, onClock, onError, elementCapture });
    this.clock = new CaptureClock();
    this.abort = new AbortController();
    this.samples = { video: [], audio: [] };
    this.descriptions = {};
    this.readers = [];
    this.tasks = [];
    this.bytes = 0;
    this.sequence = 0;
    this.audioSamples = 0;
    this.keyTime = -Infinity;
    this.videoTime = -1;
    this.needsVideoInit = true;
  }

  async start(videoTrack, audioTrack, rate, channels) {
    if (!globalThis.VideoEncoder || !globalThis.AudioEncoder || !globalThis.AudioDecoder || !globalThis.MediaStreamTrackProcessor) {
      throw new Error("[ENC-002] 音画模式需要 WebCodecs 视频和音频编码支持，请更新浏览器或使用纯音频模式。");
    }
    this.rate = rate;
    this.channels = channels;
    const audioConfig = { codec: "mp4a.40.2", sampleRate: rate, numberOfChannels: channels, bitrate: 128000 };
    if (!(await AudioEncoder.isConfigSupported(audioConfig)).supported) throw new Error("[ENC-003] 此浏览器不支持 WebCodecs AAC 编码，可使用纯音频模式。");
    if (this.closed) return;
    this.calibration = measureAacPriming(audioConfig, this.abort.signal);
    const priming = await this.calibration.catch(rethrowAt("[ENC-012] AAC 编解码校准失败。"));
    if (this.closed) return;
    this.videoLead = Math.round(priming * VIDEO_RATE / rate);
    const callbacks = type => ({ output: (chunk, meta) => {
      if (!this.closed) {
        try { this.output(type, chunk, meta); } catch (error) { this.onError(errorText(error, `[ENC-013] 无法处理编码输出（${type}）。`)); }
      }
    }, error: error => { if (!this.closed) this.onError(errorText(error, `[ENC-014] 浏览器编码器报错（${type}）。`)); } });
    this.videoCallbacks = callbacks("video");
    if (this.elementCapture && /Mac/.test(globalThis.navigator?.platform)) {
      await this.prepareVideo(videoTrack.getSettings(), this.videoCallbacks);
      if (this.closed) return;
    }
    this.audio = new AudioEncoder(callbacks("audio"));
    this.audio.configure(audioConfig);
    this.video ??= new VideoEncoder(this.videoCallbacks);
    this.read(audioTrack, frame => this.encodeAudio(frame), 64);
    this.read(videoTrack, frame => this.encodeVideo(frame), 1);
  }

  // On Mac the first VideoToolbox encode can briefly stall the live decoder.
  // Warm the actual encoder before starting either media clock. Never publish
  // the warm-up frame. The first live frame is still forced to be a keyframe.
  async prepareVideo(source, callbacks) {
    const preset = this.preset;
    const size = outputSize(source.width && source.height ? source : preset, preset);
    const config = { ...encoderConfig(preset, size), hardwareAcceleration: "prefer-hardware" };
    this.acceleration = "prefer-software";
    let encoder, ready = false;
    const start = performance.now();
    try {
      if (!(await VideoEncoder.isConfigSupported(config)).supported || this.closed) return;
      let fail, description;
      const failure = new Promise((_, reject) => { fail = reject; });
      encoder = this.warmup = new VideoEncoder({
        output(chunk, meta) {
          if (ready) callbacks.output(chunk, meta);
          else description = meta?.decoderConfig?.description;
        },
        error(error) { if (ready) callbacks.error(error); else fail(error); },
      });
      encoder.configure(config);
      const pixels = size.width * size.height;
      const black = new Uint8Array(pixels * 1.5).fill(16).fill(128, pixels);
      const frame = new VideoFrame(black, { format: "I420", codedWidth: size.width, codedHeight: size.height, timestamp: 0 });
      try { encoder.encode(frame, { keyFrame: true }); } finally { frame.close(); }
      await withTimeout(Promise.race([encoder.flush(), failure]), 7000, undefined, undefined, this.abort.signal);
      if (this.closed || !description) return;
      this.descriptions.video = new Uint8Array(description);
      this.video = encoder;
      this.encodingPreset = preset;
      this.size = size;
      this.acceleration = config.hardwareAcceleration;
      ready = true;
    } catch {
      // Some devices advertise support but have no free encoder sessions.
      // No source frames have been consumed, so fallback starts at time zero.
    } finally {
      this.warmupMs = Math.round(performance.now() - start);
      if (!ready && encoder && encoder.state !== "closed") encoder.close();
      this.warmup = null;
    }
  }

  read(track, encode, maxBufferSize) {
    const reader = new MediaStreamTrackProcessor({ track, maxBufferSize }).readable.getReader();
    this.readers.push(reader);
    const task = (async () => {
      while (!this.closed) {
        const { done, value } = await reader.read();
        if (done) { if (!this.closed) throw new Error("[ENC-004] 音画采集轨道已结束。"); break; }
        try { if (!this.closed) await encode(value); } finally { value.close(); }
      }
    })().catch(error => { if (!this.closed) this.onError(errorText(error, `[ENC-015] 读取或编码采集轨道失败（${track.kind}）。`)); });
    this.tasks.push(task);
  }

  encodeAudio(frame) {
    if (frame.sampleRate !== this.rate || frame.numberOfChannels !== this.channels) throw new Error("[ENC-005] 采集音频格式发生变化，请重新启动。");
    if (this.audio.encodeQueueSize > 100) throw new Error("[ENC-006] 音频编码持续积压，请重新启动。");
    const now = performance.now();
    const time = this.clock.observeAudio(frame.timestamp, frame.numberOfFrames, this.rate, now * 1000);
    if (this.lastClock === undefined || time - this.lastClock >= VIDEO_RATE) {
      const origin = performance.timeOrigin + (this.clock.audioStart.now - this.clock.correction - this.videoLead) / 1000;
      this.onClock(origin, this.lastClock === undefined);
      this.lastClock = time;
    }
    this.audio.encode(frame);
  }

  async videoConfig(preset, size) {
    const config = encoderConfig(preset, size);
    if (this.acceleration) {
      const preferred = { ...config, hardwareAcceleration: this.acceleration };
      if ((await VideoEncoder.isConfigSupported(preferred)).supported) return preferred;
    }
    if (!(await VideoEncoder.isConfigSupported(config)).supported) throw new Error("[ENC-007] 此浏览器不支持所选画质的 WebCodecs H.264 编码。");
    return config;
  }

  // The caller persists a choice only after a real frame of the new format
  // has encoded. Unsupported choices leave the running codec untouched.
  async switchPreset(preset) {
    if (this.closed || !this.video || this.pendingSwitch) throw new Error("[ENC-016] 编码器尚未就绪，请稍后重试。");
    if (this.preset === preset) return;
    if (!globalThis.MediaSource?.isTypeSupported(videoMime(preset))) throw new Error("[ENC-017] 播放器不支持所选画质。");
    const request = { preset, controller: new AbortController() };
    const done = new Promise((resolve, reject) => Object.assign(request, { resolve, reject }));
    this.pendingSwitch = request;
    try {
      await withTimeout(done, 6000, undefined, "[ENC-018] 等待新画质首帧超时，保留原画质。", this.abort.signal);
    } finally {
      request.controller.abort();
      this.pendingSwitch = null;
    }
  }

  async trySwitch(request, rect, input, aspect) {
    const { preset, controller: { signal } } = request;
    const size = outputSize(rect, preset, aspect);
    let candidate, committed = false;
    try {
      const config = await withTimeout(this.videoConfig(preset, size), 5000, undefined, undefined, signal);
      signal.throwIfAborted();
      let sample, fail;
      const failure = new Promise((_, reject) => { fail = reject; });
      candidate = new VideoEncoder({
        output: (chunk, meta) => {
          if (committed) this.videoCallbacks.output(chunk, meta);
          else sample = { chunk, meta };
        },
        error: error => { if (committed) this.videoCallbacks.error(error); else fail(error); },
      });
      candidate.configure(config);
      candidate.encode(input, { keyFrame: true });
      await withTimeout(Promise.race([candidate.flush(), failure]), 5000, undefined,
        "[ENC-019] 新画质首帧编码超时。", signal);
      if (sample?.chunk.type !== "key" || !sample.meta?.decoderConfig?.description) {
        throw new Error("[ENC-020] 新画质没有可解码的首帧，保留原画质。");
      }
      if (this.encodingPreset) await withTimeout(this.video.flush(), 5000, undefined, undefined, signal);
      signal.throwIfAborted();
      if (this.closed) return false;
      this.video.close();
      this.video = candidate;
      this.preset = this.encodingPreset = preset;
      this.size = size;
      this.formatKey = this.nextFrame = this.resize = null;
      this.needsVideoInit = true;
      committed = true;
      this.output("video", sample.chunk, sample.meta);
      request.resolve();
      return true;
    } catch (error) {
      if (committed) throw error;
      request.reject(error);
      return false;
    } finally {
      if (!committed && candidate && candidate.state !== "closed") candidate.close();
    }
  }

  async encodeVideo(frame) {
    const captureTime = this.clock.videoTime(frame.timestamp, performance.now() * 1000);
    if (captureTime === null || captureTime < 0 || this.video.encodeQueueSize > 4) return;
    const time = captureTime + this.videoLead;
    if (time <= this.videoTime) return;
    // Element capture has no adjustable frame rate on some Chromium versions.
    if (this.elementCapture) {
      const period = VIDEO_RATE / this.preset.fps;
      const next = this.nextFrame ?? time;
      if (time < next - period * .25) return;
      this.nextFrame = Math.max(next, time - period * .5) + period;
    }
    const rect = this.geometry ? cropPixels(frame, this.geometry) : frame.visibleRect;
    const aspect = this.geometry && this.geometry.sourceWidth / this.geometry.sourceHeight;
    let switched = false;
    if (this.pendingSwitch) {
      const input = new VideoFrame(frame, { visibleRect: rect, timestamp: time });
      try { switched = await this.trySwitch(this.pendingSwitch, rect, input, aspect); }
      finally { input.close(); }
      if (this.closed) return;
    }
    const preset = this.preset;
    const size = outputSize(rect, preset, aspect);
    const different = this.size?.width !== size.width || this.size?.height !== size.height;
    // Verify warm-up dimensions on the very first live frame. Later, wait
    // out transient sizes during interactive resizes before reconfiguring.
    if (!different) this.resize = null;
    else if (this.resize?.width !== size.width || this.resize.height !== size.height) {
      this.resize = { ...size, since: time };
    }
    if (this.encodingPreset !== preset || (different && (this.videoTime < 0 || time - this.resize.since >= 350000))) {
      const config = await this.videoConfig(preset, size);
      if (!this.closed && this.encodingPreset) await this.video.flush();
      if (this.closed) return;
      this.video.configure(config);
      this.encodingPreset = preset;
      this.size = size;
      this.keyTime = -Infinity;
      this.formatKey = null;
      this.needsVideoInit = true;
    }
    const formatKey = [rect.width, rect.height, frame.codedWidth, frame.codedHeight].join("/");
    if (this.formatKey !== formatKey) {
      this.formatKey = formatKey;
      this.onFormat({ ...this.size, cropWidth: rect.width, cropHeight: rect.height,
        captureWidth: frame.codedWidth, captureHeight: frame.codedHeight });
    }
    if (switched) { this.videoTime = this.keyTime = time; return; }
    const keyFrame = time - this.keyTime >= VIDEO_RATE;
    const input = new VideoFrame(frame, { visibleRect: rect, timestamp: time });
    try { this.video.encode(input, { keyFrame }); } finally { input.close(); }
    this.videoTime = time;
    if (keyFrame) this.keyTime = time;
  }

  output(type, chunk, metadata) {
    const video = type === "video";
    let format;
    const description = metadata?.decoderConfig?.description;
    if (description) {
      const data = new Uint8Array(description);
      const old = this.descriptions[type];
      if (old && (old.length !== data.length || old.some((v, i) => v !== data[i]))) {
        if (!video) throw new Error("[ENC-008] 音频编码格式已改变，请重新启动。");
        this.needsVideoInit = true;
      }
      this.descriptions[type] = data;
    }
    if (video && this.needsVideoInit) {
      if (chunk.type !== "key" || !this.descriptions.video) throw new Error("[ENC-009] 新画质缺少可解码的起始帧。");
      format = { ...this.size, description: this.descriptions.video, mime: videoMime(this.encodingPreset || this.preset) };
      this.needsVideoInit = false;
    }
    // AAC-LC access units contain 1024 samples. Rounding a duration in
    // microseconds once per packet would accumulate error over a race.
    const time = video ? chunk.timestamp : this.audioSamples;
    if (!video) this.audioSamples += 1024;
    const queue = this.samples[type];
    if (video && queue.length) {
      const last = queue.at(-1);
      last.duration = time - last.time;
      if (last.duration <= 0 || last.duration > VIDEO_RATE * 8) throw new Error("[ENC-010] 视频时间戳中断，请重新启动。");
    }
    this.bytes += chunk.byteLength;
    if (this.bytes > this.maxBytes || queue.length >= 800) throw new Error("[ENC-011] 等待音画编码数据超时或积压过多，请重新启动。");
    // Keep bounded immutable chunks until the muxer knows their final offsets.
    queue.push({ data: chunk, time, key: !video || chunk.type === "key", duration: video ? 0 : 1024, format });
    this.pump();
  }

  pump() {
    const { video, audio } = this.samples;
    if (!this.descriptions.audio) return;
    // Keep the first frame of the next fragment for the exact duration of the
    // last video frame. A fragment may start with a delta frame within a GOP.
    const split = video.findIndex((s, i) => i > 0 && (s.format || s.time - video[0].time >= FRAGMENT_DURATION));
    if (split < 1 || !audio.length) return;
    const boundary = video[split].time * this.rate / VIDEO_RATE;
    const cut = audio.findIndex(s => s.time >= boundary);
    if (cut < 0) return;
    // Very short intervals between switches may contain no AAC packet.
    const pictures = video.splice(0, split), sounds = audio.splice(0, cut);
    for (const s of pictures) this.bytes -= s.data.byteLength;
    for (const s of sounds) this.bytes -= s.data.byteLength;
    const format = pictures[0].format;
    if (format) this.onBytes(initSegment(format.width, format.height, format.description, this.descriptions.audio, this.rate, this.channels), format.mime);
    this.onBytes(mediaSegment(++this.sequence, pictures, sounds));
  }

  async close() {
    this.closed = true;
    this.abort.abort();
    for (const encoder of [this.audio, this.video, this.warmup]) {
      if (encoder && encoder.state !== "closed") encoder.close();
    }
    await Promise.allSettled(this.readers.map(reader => reader.cancel()));
    await Promise.allSettled([...this.tasks, this.calibration]);
    this.samples = { video: [], audio: [] };
  }
}
