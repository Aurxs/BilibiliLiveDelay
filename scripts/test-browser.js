// Run the same local checks as test/index.html, without an npm browser driver.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const browser = process.env.CHROME_PATH || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  : process.platform === "win32" ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" : "google-chrome");
const profile = await mkdtemp(join(tmpdir(), "live-audio-sync-test-"));
const key = randomUUID();
let finish, fail;
const report = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
const types = { js: "text/javascript", html: "text/html", css: "text/css" };
const server = createServer(async (req, res) => {
  try {
    const path = req.url.split("?")[0];
    if (path === "/report/" + key && req.method === "POST") {
      let body = "";
      for await (const part of req) body += part;
      finish(JSON.parse(body));
      res.end("ok");
      return;
    }
    if (path === "/favicon.ico") { res.writeHead(204).end(); return; }
    const match = /^\/(?:test\/)?[a-z0-9-]+\.(html|css|js)$/.exec(path);
    if (!match || req.method !== "GET") { res.writeHead(404).end(); return; }
    const content = await readFile(new URL(".." + path, import.meta.url));
    res.writeHead(200, { "Content-Type": types[match[1]] + "; charset=utf-8" }).end(content);
  } catch { res.writeHead(404).end(); }
});

let child, timer;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/test/index.html?autorun&report=" + key;
  child = spawn(browser, ["--headless=new", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--autoplay-policy=no-user-gesture-required",
    "--user-data-dir=" + profile, url], { stdio: "ignore" });
  child.once("error", fail);
  child.once("exit", code => fail(new Error("Browser exited before reporting (" + code + ")")));
  timer = setTimeout(() => fail(new Error("No browser result within 75 seconds")), 75000);
  const { results, passed } = await report;
  console.log(results.join("\n"));
  if (!results.length || passed !== results.length) process.exitCode = 1;
} finally {
  clearTimeout(timer);
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill();
    await exit;
  }
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
