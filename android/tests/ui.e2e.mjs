/**
 * UI 自动化模拟测试 + 截图（无 Playwright 依赖，直接用 Chrome DevTools Protocol）。
 *
 * 在 412×915 @2x 的安卓视口下：
 *  - 校验顶部常驻条的高度、字号、任务名、暂停/继续、进度
 *  - 新增任务、详情弹层改时长/预计、开始计时
 *  - 2 秒倒计时真实归零 → 闹钟弹层 → 关闭
 *  - 设置页切换提醒音 / 震动
 *  - 刷新页面后数据与运行状态恢复
 *  - 输出 7 张效果截图（含模拟手机外框）
 *
 * 用法：node android/tests/ui.e2e.mjs
 * 需要本机有 Chromium（Playwright 缓存的 chromium 或 Edge/Chrome），
 * 并且允许浏览器创建命名管道（DSH 沙箱下需 danger-full-access）。
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SHOTS = path.join(ROOT, "screenshots");
const VIEWPORT = { width: 412, height: 915, dpr: 2 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* 静态服务器                                                          */
/* ------------------------------------------------------------------ */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function startServer() {
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      let rel = decodeURIComponent(url.pathname);
      if (rel === "/") rel = "/web/index.html";
      const file = path.normalize(path.join(ROOT, rel));
      if (!file.startsWith(ROOT)) {
        res.writeHead(403).end("forbidden");
        return;
      }
      if (!existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(readFileSync(file));
    } catch (err) {
      res.writeHead(500).end(String(err));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

/* ------------------------------------------------------------------ */
/* 找 Chromium / 启动                                                   */
/* ------------------------------------------------------------------ */
function findChromium() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const base = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
  if (existsSync(base)) {
    const dirs = readdirSync(base).sort().reverse();
    for (const dir of dirs.filter((d) => d.startsWith("chromium-"))) {
      for (const sub of ["chrome-win64", "chrome-win", "chrome-linux", "chrome-mac"]) {
        const exe = path.join(base, dir, sub, "chrome.exe");
        if (existsSync(exe)) return exe;
      }
    }
    for (const dir of dirs.filter((d) => d.startsWith("chromium_headless_shell-"))) {
      const exe = path.join(base, dir, "chrome-headless-shell-win64", "chrome-headless-shell.exe");
      if (existsSync(exe)) return exe;
    }
  }
  for (const exe of [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ]) {
    if (existsSync(exe)) return exe;
  }
  throw new Error("找不到 Chromium / Chrome / Edge，请设置 CHROME_PATH");
}

async function waitForJson(url, timeout = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (err) {
      /* 还没起来 */
    }
    await sleep(200);
  }
  throw new Error("等待浏览器 DevTools 端口超时：" + url);
}

async function launchChromium() {
  const exe = findChromium();
  const profile = mkdtempSync(path.join(tmpdir(), "myclock-e2e-"));
  const port = 9337;
  const args = [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-crash-reporter",
    "--disable-breakpad",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--mute-audio",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ];
  if (exe.includes("chrome-headless-shell")) {
    args.splice(0, 1); // headless-shell 本身就是 headless
  }
  console.log("浏览器:", exe);
  const child = spawn(exe, args, { stdio: "ignore", windowsHide: true });
  const version = await waitForJson(`http://127.0.0.1:${port}/json/version`);
  return { child, port, profile, version };
}

/* ------------------------------------------------------------------ */
/* 极简 CDP 客户端                                                      */
/* ------------------------------------------------------------------ */
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = [];
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)));
        else waiter.resolve(msg.result);
      } else {
        for (const handler of this.handlers) handler(msg);
      }
    });
  }

  on(handler) {
    this.handlers.push(handler);
  }

  send(method, params = {}, timeout = 20000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时: ${method}`));
      }, timeout);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws));
    ws.addEventListener("error", () => reject(new Error("WebSocket 连接失败")));
  });
}

/* ------------------------------------------------------------------ */
/* 测试记录                                                             */
/* ------------------------------------------------------------------ */
const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  const mark = ok ? "PASS" : "FAIL";
  console.log(`  [${mark}] ${name}${detail ? "  " + detail : ""}`);
  if (!ok) throw new Error(`检查失败：${name} ${detail}`);
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log("预览地址:", base);

  const { child, port, profile } = await launchChromium();
  const wsUrl = (await waitForJson(`http://127.0.0.1:${port}/json/list`)).find(
    (t) => t.type === "page"
  ).webSocketDebuggerUrl;
  const cdp = new CDP(await connect(wsUrl));
  const errors = [];
  cdp.on((msg) => {
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails.text + " " + (msg.params.exceptionDetails.exception?.description || ""));
    }
  });

  const evalJs = async (expression) => {
    const result = await cdp.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error("页面 JS 异常: " + JSON.stringify(result.exceptionDetails));
    }
    return result.result.value;
  };

  const waitFor = async (expression, timeout = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        if (await evalJs(expression)) return true;
      } catch (err) {
        /* 导航中，重试 */
      }
      await sleep(120);
    }
    throw new Error("等待条件超时：" + expression);
  };

  const navigate = async (url) => {
    await cdp.send("Page.navigate", { url });
    await waitFor("document.readyState === 'complete' && !!window.__clock");
    await evalJs("document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true");
    await sleep(350);
  };

  const shot = async (name) => {
    await sleep(320);
    const { data } = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    });
    writeFileSync(path.join(SHOTS, name), Buffer.from(data, "base64"));
    console.log("  [SHOT]", name);
  };

  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: VIEWPORT.dpr,
      mobile: true,
      screenWidth: VIEWPORT.width,
      screenHeight: VIEWPORT.height,
    });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await cdp.send("Emulation.setUserAgentOverride", {
      userAgent:
        "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
      platform: "Android",
    });

    await navigate(base + "/web/index.html?demo=1");
    console.log("\n— 顶部常驻倒计时条 —");
    const geo = await evalJs(`(() => {
      const bar = document.querySelector('.topbar').getBoundingClientRect();
      const time = getComputedStyle(document.querySelector('.bar-time'));
      return {
        height: bar.height,
        fontSize: parseFloat(time.fontSize),
        name: document.querySelector('#barName').textContent,
        text: document.querySelector('#barTime').textContent,
        cls: document.querySelector('.topbar').className,
        progress: parseFloat(document.querySelector('#barProgress').style.width),
        viewportW: innerWidth,
        viewportH: innerHeight,
      };
    })()`);
    check("412×915 安卓视口", geo.viewportW === 412 && geo.viewportH === 915, `实际 ${geo.viewportW}×${geo.viewportH}`);
    check("顶部条高度 52~70px", geo.height >= 52 && geo.height <= 70, `实际 ${geo.height.toFixed(1)}px`);
    check("倒计时字号 ≥ 20px", geo.fontSize >= 20, `实际 ${geo.fontSize}px`);
    check("顶部条显示进行中任务", geo.name === "写周报", geo.name);
    check("倒计时格式 MM:SS", /^\d{2}:\d{2}$/.test(geo.text), geo.text);
    check("进度条随计时推进", geo.progress > 0 && geo.progress < 100, `${geo.progress.toFixed(2)}%`);
    check("进行中状态样式", geo.cls.includes("running"), geo.cls);
    check(
      "有任务时不显示空状态",
      await evalJs(
        `document.querySelector('#emptyState').hidden === true && getComputedStyle(document.querySelector('#emptyState')).display === 'none'`
      )
    );

    console.log("\n— 截图：主要界面 —");
    await shot("01-list.png");

    await evalJs(`document.querySelector('.tab[data-view="timer"]').click()`);
    await sleep(300);
    const ring = await evalJs(`(() => {
      const r = document.querySelector('#ring').getBoundingClientRect();
      return { w: r.width, digits: getComputedStyle(document.querySelector('#timerDigits')).fontSize };
    })()`);
    check("大字计时盘尺寸合理", ring.w > 250 && ring.w < 320, `${ring.w.toFixed(0)}px`);
    await shot("02-timer.png");

    await evalJs(`document.querySelector('#timerRoundLabel').click()`);
    await sleep(350);
    check("计时页时长胶囊可打开详情", await evalJs(`document.querySelector('#sheet').classList.contains('open')`));
    await evalJs(`document.querySelector('[data-close]').click()`);
    await sleep(320);

    await evalJs(`document.querySelector('.tab[data-view="settings"]').click()`);
    await sleep(300);
    await shot("03-settings.png");

    await evalJs(`document.querySelector('.tab[data-view="list"]').click()`);
    await sleep(250);
    await evalJs(`document.querySelectorAll('.card-info')[0].click()`);
    await sleep(400);
    check("任务详情弹层打开", await evalJs(`document.querySelector('#sheet').classList.contains('open')`));
    await shot("04-task-sheet.png");

    await evalJs(`document.querySelector('[data-close]').click()`);
    await sleep(350);
    await evalJs(`__clock.previewAlarm('写周报')`);
    await sleep(450);
    check("闹钟弹层显示任务", (await evalJs(`document.querySelector('#alarmTask').textContent`)) === "写周报");
    await shot("05-alarm.png");
    await evalJs(`__clock.dismissAlarm()`);
    await sleep(350);

    await evalJs(`__clock.openDoneSheet(__clock.state.tasks[2])`);
    await sleep(400);
    check("完成统计弹层", await evalJs(`document.querySelector('#sheet').textContent.includes('完成！')`));
    await shot("06-completed.png");
    await evalJs(`document.querySelector('[data-close]').click()`);
    await sleep(350);

    console.log("\n— 交互：暂停 / 继续 —");
    await evalJs(`document.querySelector('#barToggle').click()`);
    await sleep(300);
    const paused = await evalJs(`(() => ({
      cls: document.querySelector('.topbar').className,
      sub: document.querySelector('#barSub').textContent,
      time: document.querySelector('#barTime').textContent,
    }))()`);
    check("暂停后为已暂停样式", paused.cls.includes("paused") && paused.sub.includes("已暂停"), paused.sub);
    await sleep(1100);
    check("暂停后时间冻结", (await evalJs(`document.querySelector('#barTime').textContent`)) === paused.time);
    await evalJs(`document.querySelector('#barToggle').click()`);
    await sleep(300);
    check("继续后恢复运行", (await evalJs(`document.querySelector('.topbar').className`)).includes("running"));

    console.log("\n— 交互：新增任务 + 详情设置 —");
    await evalJs(`(() => {
      const input = document.querySelector('#addInput');
      input.value = '测试任务';
      document.querySelector('#addForm').requestSubmit();
    })()`);
    await sleep(450);
    check("新增任务出现在最上方", await evalJs(`__clock.state.tasks[0].name === '测试任务'`));
    check("清单数量 +1", (await evalJs(`document.querySelectorAll('.task-card').length`)) === 5);

    await evalJs(`document.querySelectorAll('.card-info')[0].click()`);
    await sleep(350);
    check("详情中名称正确", (await evalJs(`document.querySelector('#editName').value`)) === "测试任务");
    check(
      "详情主按钮保持蓝色主操作",
      (await evalJs(`getComputedStyle(document.querySelector('[data-act="toggle"]')).backgroundColor`)) ===
        "rgb(47, 107, 223)"
    );
    const beforeDur = await evalJs(`document.querySelector('#editDur').textContent`);
    await evalJs(`document.querySelector('[data-dur="60"]').click()`);
    await sleep(250);
    const afterDur = await evalJs(`document.querySelector('#editDur').textContent`);
    check("时长步进 +1 分钟", beforeDur === "10:00" && afterDur === "11:00", `${beforeDur} → ${afterDur}`);

    await evalJs(`(() => {
      const input = document.querySelector('#editExpected');
      input.value = '30';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(250);
    check("预计完成改为 30 分", (await evalJs(`__clock.state.tasks[0].expectedSeconds`)) === 1800);

    await evalJs(`document.querySelector('[data-act="toggle"]').click()`);
    await sleep(350);
    check("从详情页开始计时", await evalJs(`__clock.state.tasks[0].running === true`));
    check(
      "计时中详情主按钮仍为主色",
      (await evalJs(`getComputedStyle(document.querySelector('[data-act="toggle"]')).backgroundColor`)) ===
        "rgb(47, 107, 223)"
    );
    await evalJs(`document.querySelector('[data-close]').click()`);
    await sleep(350);

    console.log("\n— 真实倒计时归零 → 闹钟 —");
    await evalJs(`(() => {
      const task = __clock.state.tasks.find((t) => t.name === '整理会议纪要');
      __clock.engine.setRoundSeconds(task, 2);
      __clock.engine.startTask(task, Date.now());
      __clock.selectTask(task.id);
    })()`);
    await waitFor(`!document.querySelector('#alarm').hidden`, 6000);
    check("2 秒倒计时结束弹出闹钟", true);
    check("闹钟显示任务名", (await evalJs(`document.querySelector('#alarmTask').textContent`)) === "整理会议纪要");
    await evalJs(`document.querySelector('#alarmOk').click()`);
    await sleep(500);
    check("知道了后关闭闹钟", await evalJs(`document.querySelector('#alarm').hidden === true`));
    check("结束后切到计时页", (await evalJs(`__clock.state.view`)) === "timer");

    console.log("\n— 完成任务流程 —");
    await evalJs(`(() => {
      const task = __clock.state.tasks.find((t) => t.name === '预订机票');
      __clock.openTaskSheet(task.id);
    })()`);
    await sleep(400);
    await evalJs(`document.querySelector('[data-act="complete"]').click()`);
    await sleep(600);
    check("点击完成后弹出统计", await evalJs(`document.querySelector('#sheet').textContent.includes('完成！')`));
    check(
      "任务标记为完成",
      await evalJs(`__clock.state.tasks.find((t) => t.name === '预订机票').completed === true`)
    );
    await evalJs(`document.querySelector('[data-close]').click()`);
    await sleep(350);

    console.log("\n— 设置持久化 —");
    await evalJs(`document.querySelector('.tab[data-view="settings"]').click()`);
    await sleep(250);
    await evalJs(`document.querySelector('[data-sound="bright"]').click()`);
    await sleep(250);
    check("提醒音切换为清脆", await evalJs(`__clock.state.settings.sound === 'bright'`));
    await evalJs(`document.querySelector('#vibrateToggle').click()`);
    await sleep(200);
    check("震动开关可切换", await evalJs(`__clock.state.settings.vibrate === false`));

    console.log("\n— 刷新恢复 —");
    await navigate(base + "/web/index.html");
    check("刷新后任务保留", (await evalJs(`__clock.state.tasks.length`)) === 5);
    check("刷新后名称保留", (await evalJs(`__clock.state.tasks[0].name`)) === "测试任务");
    check("刷新后运行状态继续", await evalJs(`__clock.state.tasks[0].running === true`));
    check("刷新后设置保留", (await evalJs(`__clock.state.settings.sound`)) === "bright");
    check("刷新后顶部条仍有倒计时", /^\d{2}:\d{2}$/.test(await evalJs(`document.querySelector('#barTime').textContent`)));

    console.log("\n— 滚动吸顶 —");
    await evalJs(`(() => {
      for (let i = 0; i < 10; i++) __clock.addTask('滚动测试 ' + (i + 1));
      window.scrollTo(0, 700);
    })()`);
    await sleep(500);
    const sticky = await evalJs(`(() => ({
      top: document.querySelector('.topbar').getBoundingClientRect().top,
      y: window.scrollY,
      time: document.querySelector('#barTime').textContent,
    }))()`);
    check("页面滚动后顶部条吸顶", Math.abs(sticky.top) < 0.6 && sticky.y > 200, `top=${sticky.top}, scrollY=${sticky.y}`);
    check("滚动后仍显示倒计时", /^\d{2}:\d{2}$/.test(sticky.time), sticky.time);

    console.log("\n— 360px 窄屏适配 —");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 800,
      deviceScaleFactor: 2,
      mobile: true,
      screenWidth: 360,
      screenHeight: 800,
    });
    await navigate(base + "/web/index.html?demo=1");
    const narrow = await evalJs(`(() => {
      const bar = document.querySelector('.topbar').getBoundingClientRect();
      const inner = document.querySelector('.topbar-inner');
      return {
        w: innerWidth,
        scrollW: document.documentElement.scrollWidth,
        barH: bar.height,
        innerScroll: inner.scrollWidth,
        innerClient: inner.clientWidth,
        time: document.querySelector('#barTime').textContent,
      };
    })()`);
    check("360px 窄屏无横向溢出", narrow.scrollW <= 360 && narrow.innerScroll <= narrow.innerClient + 1,
      `scrollW=${narrow.scrollW}, barScroll=${narrow.innerScroll}/${narrow.innerClient}`);
    check("窄屏顶部条仍不超过 70px", narrow.barH <= 70, `${narrow.barH.toFixed(1)}px`);
    check("窄屏倒计时清晰", /^\d{2}:\d{2}$/.test(narrow.time), narrow.time);
    await shot("08-narrow.png");

    console.log("\n— 深色模式 —");
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "dark" }],
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: VIEWPORT.dpr,
      mobile: true,
      screenWidth: VIEWPORT.width,
      screenHeight: VIEWPORT.height,
    });
    await navigate(base + "/web/index.html?demo=1");
    await shot("09-dark.png");

    console.log("\n— 模拟手机外框截图 —");
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 820,
      height: 1000,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: base + "/tests/phone.html" });
    await waitFor(`!!(document.querySelector('iframe') && document.querySelector('iframe').contentWindow.__clock)`);
    await sleep(900);
    await shot("07-phone-frame.png");

    check("页面无未捕获异常", errors.length === 0, errors.join(" | ").slice(0, 300));

    writeFileSync(
      path.join(SHOTS, "test-report.json"),
      JSON.stringify({ when: new Date().toISOString(), viewport: VIEWPORT, checks }, null, 2)
    );
    console.log(`\n全部 ${checks.length} 项检查通过 ✅`);
  } finally {
    try {
      await cdp.send("Browser.close", {}, 2000).catch(() => {});
    } catch (err) {
      /* ignore */
    }
    try {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch (err) {
      /* ignore */
    }
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch (err) {
      /* ignore */
    }
  }
}

main().catch((err) => {
  console.error("\n❌ 测试失败：", err.message);
  process.exit(1);
});
