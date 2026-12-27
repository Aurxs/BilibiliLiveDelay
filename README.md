<div align="center">

<img src="docs/assets/hero.svg" alt="BilibiliLiveDelay：让解说，跟上画面。纯矢量控制面板示意，支持音频或音画延迟。" width="100%">

# BilibiliLiveDelay

**让直播解说，跟上你正在看的画面。**

把浏览器里任意一个标签页的声音（或画面 + 声音）往后延几秒到两分半，专为 F1 双流看赛打造，也适用于其他网页直播。

[![最新正式版](https://img.shields.io/github/v/release/Aurxs/BilibiliLiveDelay?label=version&color=2769d3)](https://github.com/Aurxs/BilibiliLiveDelay/releases/latest)
[![Chrome](https://img.shields.io/badge/Chrome-116%2B-f0b429)](#安装方法)
[![Manifest](https://img.shields.io/badge/Manifest-V3-6b5bd2)](manifest.json)
[![License](https://img.shields.io/badge/license-MIT-27a46a)](LICENSE)

**[Edge 扩展商店安装](https://microsoftedge.microsoft.com/addons/detail/ijgpaikhpfjjmiimfocfnjbamigokgih)** · **[下载最新整合包](https://download.aurxs.dev/BilibiliLiveDelay.zip)** · [GitHub Releases](https://github.com/Aurxs/BilibiliLiveDelay/releases) · [浏览器兼容性自测](https://aurxs.github.io/BilibiliLiveDelay/)

[安装方法](#安装方法) · [使用指南](#使用指南) · [常见问题](#常见问题) · [架构说明](docs/ARCHITECTURE.md) · [测试指南](TESTING.md)

<sub>原生 JavaScript · 零第三方运行时依赖 · 音视频全程在本地处理</sub>

</div>

---

## 为什么做这个工具？

看 F1 时经常遇到双流不同步：一边用 Safari 看官方纯净流，另一边在 Chrome 听 B 站中文解说，结果解说比画面快了二三十秒——还没看到超车，剧透先到了。

**BilibiliLiveDelay 负责把快的那一路延后。** B 站直播间可以直接在原播放器位置看延迟画面。其他网页使用 Chrome/Edge 标签页采集。音视频都在本地缓冲，不拦截网络请求。

## 核心功能

- **纯音频延迟**：原网页画面照常播放，只把声音延后，适合双浏览器对齐解说。
- **音画一起延迟**：B 站直播间默认原位播放，同时延迟画面上的弹幕、聊天区新消息和支持的礼物特效。也可以选独立标签页。
- **看画面对齐后切回纯音频**：纯音频模式下可临时切到音画播放页看着画面对表，调准后一键切回纯音频，无缝接着播。
- **灵活的采集范围**：独立标签页模式支持自动识别播放器、点选网页组件、手动框选、采集整个标签页。
- **最长 150 秒延迟**：默认 0～60 秒（0.1 秒步进），开启「长延迟」可调到 150 秒，点击秒数可直接输入。
- **调延迟不变调**：加延迟时暂停倒计时，减延迟时直接跳过缓冲，不会出现加速/减速变声。
- **本地离线处理**：无服务器、无账号、无遥测，音视频数据只在内存里流转，不落盘。

## 安装方法

> 不确定当前浏览器是否支持？先打开 [浏览器兼容性自测](https://aurxs.github.io/BilibiliLiveDelay/) 看一眼检测结果。支持 **Chrome 116+** 与桌面版 **Edge**，推荐使用最新版桌面 [Google Chrome](https://www.google.cn/chrome/) 或 Edge。

### Edge（推荐：商店一键安装）

用桌面版 Edge 打开 [Live Audio Sync 商店页面](https://microsoftedge.microsoft.com/addons/detail/ijgpaikhpfjjmiimfocfnjbamigokgih)，点击「获取」即可，无需开启开发者模式。

### Chrome（手动加载解压版）

1. 下载扩展包：前往 [GitHub 最新 Release](https://github.com/Aurxs/BilibiliLiveDelay/releases/latest) 下载扩展 ZIP，或直接[下载最新整合包](https://download.aurxs.dev/BilibiliLiveDelay.zip)（整合包需先解压一次，再解压里面的扩展 ZIP）。
2. 将扩展 ZIP 解压到一个**准备长期保留的文件夹**（删除该文件夹会导致扩展失效）。
3. 在 Chrome 地址栏打开 `chrome://extensions`（Edge 为 `edge://extensions`），打开右上角**开发者模式**。
4. 点击**加载已解压的扩展程序**，选中能直接看到 `manifest.json` 的那一层文件夹。
5. 在浏览器工具栏扩展菜单里固定 **Live Audio Sync · 直播音画延迟**，安装完成。

<details>
<summary><strong>关于 CRX 安装包（个人 Windows / Mac 用户可略过）</strong></summary>

CRX 是已签名的扩展安装包，仅适用于：
- **Linux 版 Chrome**（支持手动安装商店外 CRX）；
- **企业策略管理的 Windows / macOS Chrome**；
- 其他明确允许本地安装 CRX 的 Chromium 浏览器。

在普通个人 Windows 或 Mac 上，即使 CRX 有签名，拖进 Chrome 也会被禁用并提示“该扩展程序未列在 Chrome 应用商店中”。请直接使用上面的 ZIP 方式安装。详见 [Chrome 官方分发说明](https://developer.chrome.com/docs/extensions/how-to/distribute)。

</details>

## 使用指南

### 场景一：只延迟解说（F1 双流同步）

```text
Safari：F1 官方画面 ──────────────────→ 你看到的比赛
Chrome：B 站中文解说 → 缓冲 30 秒 ────→ 你听到的解说
```

1. 在 Safari 打开比赛画面，在 Chrome 打开正常播放的中文解说直播间。
2. **切到 B 站直播标签页**，点击工具栏插件图标，选择「纯音频」。
3. 设好延迟（默认 **30.0 秒**），点击「开始延迟」。初次启动需等待对应秒数的缓冲填满。
4. 听到延迟后的解说时，用 `−0.5s` / `+0.5s` 或拖动滑条微调对齐。
5. 观看结束点击「停止延迟」，立即释放采集并恢复网页实时声音。

> **小技巧：看着画面对表更准**
> 纯音频运行期间，可以在源标签页的插件面板点击「打开音画对齐页」。在播放页看着延迟画面把秒数调准后，点击底栏的「切回纯音频」，就能保留调好的延迟和已有缓冲继续纯音频播放。

### 场景二：声音与画面一起延迟

1. 在直播标签页打开插件面板，选择「音画一起」。
2. 在「采集范围」和「目标画质」中选好设置。**B 站直播间**选择「自动识别播放器」时，下方会出现「播放位置」切换条，默认选中「原播放器位置」。也可以切到「独立标签页」。其他采集范围和其他网站都使用独立标签页，切回自动识别后会记住上次选的位置。设好延迟后点击「开始延迟」。
3. **原位播放**时，使用 B 站原有的音量、弹幕和全屏按钮。播放器下方可拖动滑条、输入秒数、微调延迟或切换画质。全屏时点击时钟浮球，控制栏会从原位展开，保留秒数输入、微调、画质和停止按钮。拖动浮球可贴靠左右两侧。移开鼠标后控制栏会自动收起，也可以点击空白处或按 Esc 收起。若浏览器阻止自动播放，点击调节条上的「点击播放」。
4. **独立标签页**上栏显示来源、缓冲位置差、画布尺寸与帧率、近期码率。底栏左侧控制播放与音量，右侧微调延迟或切换全屏。点击秒数展开延迟滑条、量程和画质。按空格暂停或继续，按 F 或双击画面切换全屏。全屏下静置 2.5 秒后底栏自动隐藏，移动鼠标即可唤回。操作控件或展开设置时底栏保持显示。
5. 点击「停止延迟」恢复直播。切换位置前需先停止。关闭插件面板不会中断延迟，刷新或关闭原位直播页、独立播放页会结束相应会话。

**原位播放的操作与限制**

- 用原生暂停键或空格暂停。暂停时原直播继续缓存，恢复时回到设定的延迟位置，会跳过暂停期间的内容。断线、切换线路、原播放器重建或增大延迟超出现有缓冲时，仍可能需要等待。
- 普通弹幕、聊天区新消息和可识别的礼物特效按延迟画面的播放进度显示。保留 B 站的弹幕开关。置顶公告、礼物菜单以及发送操作保持实时。部分特殊动画可能简化或不显示。
- macOS 上优先尝试硬件 H.264 编码。首次启动可能多等几秒做预热，预热画面不会进入直播回放。鼠标停在调节条上可以查看编码偏好、播放时长、缓冲和帧数统计。
- 如果视频或音轨无法直接采集，选择独立标签页。纯音频模式中的临时对齐仍使用独立播放页。

<a id="capture-region"></a>

### 选择采集范围（音画一起）

| 模式 | 适合什么时候用 | 说明 |
| --- | --- | --- |
| **自动识别播放器**（默认） | 大多数直播站 | 自动定位 B 站、央视频、企鹅体育、腾讯体育的主视频；其他网站默认选最大可见视频 |
| **点选网页组件** | 只要播放器、比分板等局部区域 | 点击「在网页中点选组件」，鼠标悬停预览，`↑` / `↓` 切换父子层级，点击保存；按 `Esc` 取消 |
| **手动框选** | 自动识别失败，或播放器在跨域 iframe 里 | 截取当前页静态预览，拖出矩形保存；网页滚动或缩放窗口后需重新框选 |
| **整个标签页** | 想保留完整网页（含聊天栏等） | 直接捕获整个视口 |

- 独立标签页的自动模式要求播放器完整露在视口内；央视频、企鹅体育和腾讯体育会自动裁掉播放器四周留白，并在窗口缩放或网页全屏时跟随更新。
- 独立标签页的区域采集录的是浏览器实际渲染的画面，叠在视频上的弹幕和控件会一并保留；音频始终取自整个源标签页。

### 调节延迟时会发生什么？

| 操作 | 实际效果 |
| --- | --- |
| **增加延迟**（如 30s → 35s） | 暂停输出约 5 秒并显示倒计时，同时后台继续缓存，倒计时结束自动恢复 |
| **减少延迟**（如 35s → 30s） | 直接跳过约 5 秒已有缓冲，以正常语速继续播放 |
| **等待中再次调节** | 根据已经积累的延迟重算等待时间。例如由 3 秒改成 30 秒，1 秒后再选 20 秒，仍需等待约 16 秒 |
| **拖动滑块** | 拖动时只预览数字，松手后才生效 |
| **停止后重启** | 清空旧缓冲，重新等待所选延迟 |

### 画质档位与资源占用

| 目标档位 | 视频目标码率 | 说明 |
| --- | ---: | --- |
| **720p / 30fps**（默认） | 4 Mbps | 占用最低，建议先从这档开始 |
| **720p / 60fps** | 6 Mbps | 画面更流畅，适合高速运动赛事 |
| **1080p / 30fps** | 8 Mbps | 更高分辨率 |
| **1080p / 60fps** | 10 Mbps | 画质最高，CPU/GPU 与内存缓冲占用也最高 |

音频固定为 128 kbps AAC，视频使用可变码率。输出会保持选区原始宽高比，不会把小尺寸选区强行放大。面板里可以直接查看源尺寸、实际输出尺寸、短时帧率和平均码率。

## 隐私与权限

插件只申请完成功能所需的 5 项最小权限：

| 权限 | 用途 |
| --- | --- |
| `activeTab` | 点击插件图标后，临时获取当前标签页的授权 |
| `tabCapture` | 捕获当前标签页的音频或音画流 |
| `offscreen` | 在后台独立文档中处理采集与编码，关闭弹窗后不断流 |
| `storage` | 保存用户设置、更新检查缓存与临时会话信息 |
| `scripting` | 定位、点选播放器，按需在 B 站直播间加载原位播放和弹幕调节功能 |

- **没有全站持久权限、网络拦截或请求代理**，不读取直播流地址。只有 B 站原位模式会暂时静音源视频的直接输出、显示延迟画面并在内存里暂存弹幕及礼物特效。停止时移除这些组件，恢复原声和原生消息显示。
- **不上传、不落盘**：音视频数据仅在运行时内存中缓冲；手动框选用的截图暂存在本地 `session` 存储中，保存或关闭选区页后立即清除。
- **更新检查**：打开面板时会请求一次 GitHub Releases 公开接口检查新版本（结果缓存 6 小时），有新版时右上角会提示「更新插件」。

## 常见问题

<details>
<summary><strong>会不会导致 B 站转圈、反复切线路？</strong></summary>

扩展不控制 B 站的选线或直播地址。原位模式直接采集视频元素，独立播放页使用 Chrome 的标签页捕获接口。如果遇到卡顿，可以先点「停止延迟」对比是不是直播源本身的问题，再尝试降低画质档位或缩短延迟。

</details>

<details>
<summary><strong>点完「开始延迟」为什么暂时没声音？</strong></summary>

初次启动时手里还没有历史缓存，必须等所选延迟填满（比如设 30 秒，就得先等大约 30 秒；音画模式还会多等首个可播放分片）。另外请确认原网页播放器本身没有被静音。

</details>

<details>
<summary><strong>1080p 为什么看起来比原网页略糊？</strong></summary>

两种音画模式都会在本地重新编码。原位模式取决于直播源清晰度和输出档位。独立标签页还受网页显示尺寸影响，可尝试拉大原播放器或网页全屏。你可以在面板里对比「源尺寸」「采样区域」和「实际输出尺寸」。

</details>

<details>
<summary><strong>提示缓存「配额」不足是什么意思？</strong></summary>

这是 Chrome 给媒体缓冲设置的内存上限，和账号额度或流量无关。高画质 + 长延迟更容易触顶。插件会自动回收已播过的缓冲；如果回收后仍不够用，会安全停止并提示你降低画质或缩短延迟。

</details>

<details>
<summary><strong>音画播放页没有声音怎么办？</strong></summary>

如果启动时你用 Chrome 自身的「将网站/标签页静音」把源标签页静音了，播放页会继承这个静音状态。想听声音时，先取消源标签页的浏览器静音，再停止并重新启动延迟。

</details>

<details>
<summary><strong>设成 0 秒为什么还是有一点延迟？</strong></summary>

0.0 秒是目标设置值（按 0.1 秒步进调节）。实际听到的时间还会包含浏览器采集、编码、缓冲以及蓝牙耳机等输出设备本身的固有延迟。

</details>

## 开发与发布

本项目使用原生 JavaScript / HTML / CSS，**无需安装依赖，无需构建步骤**。本地检查与测试需要 Node.js 18+：

```bash
npm run check   # 静态语法、MV3 权限、错误码唯一性及只读定位约束检查
npm test        # 运行单元测试
npm run verify  # 以上两项及本地 Chrome 浏览器回归测试
```

### 目录结构

```text
BilibiliLiveDelay/
├── manifest.json                   # MV3 清单与权限声明
├── service-worker.js               # 会话协调、授权与生命周期管理
├── offscreen.html / offscreen.js   # 后台采集与音视频处理入口
├── audio-engine.js / audio-graph.js# 纯音频采集引擎与 Web Audio 延迟图
├── av-engine.js / av-playback.js   # 音画采集引擎与播放页 MSE 缓冲控制
├── av-encoder.js / aac-priming.js / fragmented-mp4.js
│                                   # WebCodecs 编码、时钟校准与 fMP4 封装
├── player-locator.js / element-picker.js / video-options.js
│                                   # 播放器只读定位、组件点选与画质/裁剪计算
├── bili-*.js                       # B 站直播间原位播放、调节条及弹幕同步
├── design.css / playback-ui.js / picker.js  # 共用样式、播放器控件和下拉选择框
├── control.* / viewer.* / crop.*   # 工具栏面板、音画播放页、手动框选页
├── error-display.* / release-update.js / shared.js
│                                   # 错误码展示、版本更新检查与公共工具
├── compatibility/                  # 浏览器兼容性自测页（GitHub Pages）
├── download/                       # Cloudflare Pages 整合包分发服务
├── scripts/                        # 静态检查、本地打包与发布说明脚本
├── test/                           # 浏览器回归与手动音视频测量页面
├── tests/                          # Node.js 自动化单元测试
└── docs/                           # 架构说明、发布说明与资源文件
```

### 打包与发版

- **本地打包**（需要 Node.js 18+ 和 Chrome）：
  ```bash
  npm run package -- --key /path/to/private-key.pem
  ```
  产物输出到 `dist/`（含 `.crx`、`.zip` 和 `SHA256SUMS`），仅打包根目录下的扩展运行时文件，不含文档和测试。其他 Chrome 路径可通过 `CHROME_PATH` 环境变量指定。
- **自动发布**：推送 `vX.Y.Z` 标签（须与 `manifest.json`、`package.json` 版本号一致）会触发 GitHub Actions 自动打包并发布 Release；如存在 `docs/releases/vX.Y.Z.md` 将自动用作发布说明。Release 发布后会通过 webhook 触发 Cloudflare Pages 校验并同步最新整合包。
- **签名密钥**：GitHub Actions 通过 `CRX_PRIVATE_KEY`（RSA PEM 私钥）签名，确保每个版本的扩展 ID 保持一致。

更多实现细节见 [架构说明](docs/ARCHITECTURE.md)，测试方法与实测数据见 [测试指南](TESTING.md)。

## 参与贡献

欢迎提交 [Issue](https://github.com/Aurxs/BilibiliLiveDelay/issues) 或 Pull Request。反馈问题时，建议附上：浏览器与版本号、操作系统、使用模式、画质档位、目标延迟，以及面板里显示的**错误码**或截图。

提交改动请保持以下底线：
- 保持通用页面定位逻辑**完全只读**，B 站专用交互仅限用户启动的原位会话，不拦截直播请求；
- 提交前确保 `npm run check` 和 `npm test` 通过。

## License

[MIT](LICENSE) © Aurxs
