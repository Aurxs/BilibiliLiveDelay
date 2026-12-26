// Only normal live rooms and Bilibili's embedded/event room layouts.
export function isBiliRoom(url) {
  try {
    const { origin, pathname } = new URL(url);
    return origin === "https://live.bilibili.com" &&
      /^\/(?:(?:blanc\/)?\d+\/?|blackboard\/era\/[^/]+\.html)$/.test(pathname);
  } catch { return false; }
}

export const biliPlacement = value => value === "tab" ? "tab" : "inline";
