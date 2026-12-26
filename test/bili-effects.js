import { delayGiftEffects } from "../bili-danmaku.js";

const result = document.querySelector("#result");
const host = document.querySelector("#gift-animation-cntr");
const stage = document.querySelector("#player-effect-vm");
const copy = "[data-live-sync-gift-copy]";
const original = "[data-live-sync-gift-source]";
const waitFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
let live = 30;
const playback = { started: true, liveTime: () => live };
const effects = delayGiftEffects(document, playback);

function check(condition, label) {
  const item = document.createElement("li");
  item.textContent = (condition ? "通过　" : "失败　") + label;
  document.querySelector("#checks").append(item);
  if (!condition) throw new Error(label);
}
try {
  const gift = document.createElement("div");
  gift.className = "gift-demo";
  gift.textContent = "星星 × 10";
  const canvas = document.createElement("canvas");
  canvas.width = 80;
  canvas.height = 48;
  const paint = color => {
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 80, 48);
  };
  paint("red");
  host.append(gift);
  stage.append(canvas);
  await waitFrame();
  effects.tick(0);
  check(getComputedStyle(gift).opacity === "0" && getComputedStyle(canvas).opacity === "0", "隐藏实时特效");
  check(!document.querySelector("#sc-animation-cntr " + original + ", #gift-menu-vm " + original + ", .gift-animation-mute" + original), "保留公告、菜单和静音开关");
  await new Promise(resolve => setTimeout(resolve, 150));
  live = 30.2;
  paint("blue");
  effects.tick(0.2);
  live = 32;
  gift.remove();
  canvas.remove();
  await waitFrame();
  effects.tick(29.99);
  check(!document.querySelector(copy), "播放到第 30 秒之前不显示");
  effects.tick(30);
  check(host.querySelector(copy)?.textContent === "星星 × 10" && effects.stats().shown === 2, "原节点移除后仍可回放两种特效");
  const rgba = () => stage.querySelector(copy).getContext("2d").getImageData(0, 0, 1, 1).data;
  check(rgba()[0] === 255, "画布从首帧开始");
  const animation = host.querySelector(copy).getAnimations()[0];
  live = 43;
  effects.tick(30);
  check(animation?.currentTime === 0 && rgba()[0] === 255, "暂停时特效也停住");
  effects.tick(30.25);
  check(Math.abs(animation.currentTime - 250) < 1 && rgba()[2] === 255, "恢复后动画和画布跟随播放时间");
  effects.tick(32.1);
  check(!document.querySelector(copy) && effects.stats().bytes === 0, "播放结束释放显示节点和画布");
  host.append(gift);
  await waitFrame();
  effects.tick(40);
  effects.close();
  check(!document.querySelector(original + "," + copy), "停止延迟时恢复网页");
  result.textContent = "全部通过";
  result.dataset.ok = "true";
} catch (error) {
  effects.close();
  result.textContent = "失败　" + error.message;
  result.dataset.ok = "false";
}
