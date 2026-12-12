/**
 * UI 自动化模拟测试 + 截图（无 Playwright 依赖，直接用 Chrome DevTools Protocol）。
 *
 * 在 412×915 @2x 的安卓视口下：
 *  - 校验顶部常驻条的高度、字号、任务名、暂停/继续、进度
 *  - 新增任务、详情弹层改时长/预计、开始计时
 *  - 2 秒倒计时真实归零 → 闹钟弹层 → 关闭
 *  - 铃声 / 仅震动 / 两者 / 静音四种提醒方式、本地自定义铃声
 *  - 超长任务名在顶部条 / 计时页 / 闹钟里完整显示并自动缩放
 *  - 字号滑杆、深色主题、设置刷新恢复、360px 窄屏
 *  - 模拟 AndroidBridge：后台通知同步、通知栏暂停/取消回传、到点补弹
 *  - 输出 13 张效果截图（含模拟手机外框）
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
    check("顶部条高度 70~130px（两行）", geo.height >= 70 && geo.height <= 130, `实际 ${geo.height.toFixed(1)}px`);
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
    await evalJs(`document.querySelector('#topNameRange').scrollIntoView({ block: 'center' })`);
    await sleep(350);
    await shot("03b-settings-display.png");
    await evalJs(`window.scrollTo(0, 0)`);
    await sleep(200);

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

    const addBox = await evalJs(`(() => {
      const box = document.querySelector('#addInput');
      const before = box.getBoundingClientRect().height;
      box.value = '长'.repeat(200);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      const after = box.getBoundingClientRect().height;
      return { tag: box.tagName, before, after };
    })()`);
    check("新建任务也是多行输入框", addBox.tag === "TEXTAREA", addBox.tag);
    check(
      "新建任务输入框按内容长高",
      addBox.after > addBox.before + 20,
      `${addBox.before.toFixed(0)} → ${addBox.after.toFixed(0)}`
    );
    await evalJs(`(() => {
      const box = document.querySelector('#addInput');
      box.value = '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(200);

    await evalJs(`document.querySelectorAll('.card-info')[0].click()`);
    await sleep(350);
    check("详情中名称正确", (await evalJs(`document.querySelector('#editName').value`)) === "测试任务");
    check(
      "详情主按钮保持蓝色主操作",
      (await evalJs(`getComputedStyle(document.querySelector('[data-act="toggle"]')).backgroundColor`)) ===
        "rgb(47, 107, 223)"
    );
    const beforeDur = await evalJs(`document.querySelector('#editDur').value`);
    await evalJs(`document.querySelector('[data-dur="60"]').click()`);
    await sleep(250);
    const afterDur = await evalJs(`document.querySelector('#editDur').value`);
    check("时长步进 +1 分钟", beforeDur === "10" && afterDur === "11", `${beforeDur} → ${afterDur}`);

    // 直接输入分钟数（不再只能一分钟一分钟地加减）
    await evalJs(`(() => {
      const input = document.querySelector('#editDur');
      input.value = '37';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    check(
      "时长可直接输入（37 分钟）",
      (await evalJs(`__clock.state.tasks[0].roundSeconds`)) === 2220,
      `${await evalJs(`__clock.state.tasks[0].roundSeconds`)}s`
    );
    check("输入后输入框显示 37", (await evalJs(`document.querySelector('#editDur').value`)) === "37");

    // 小数分钟也能用（1.5 分钟 = 90 秒）
    await evalJs(`(() => {
      const input = document.querySelector('#editDur');
      input.value = '1.5';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(250);
    check(
      "时长支持小数分钟（1.5 分 = 90 秒）",
      (await evalJs(`__clock.state.tasks[0].roundSeconds`)) === 90,
      `${await evalJs(`__clock.state.tasks[0].roundSeconds`)}s`
    );

    // 复位成 10 分钟，后面用例依赖默认值
    await evalJs(`(() => {
      const input = document.querySelector('#editDur');
      input.value = '10';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(250);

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

    console.log("\n— 提醒方式：铃声 / 仅震动 / 两者 / 静音 —");
    await evalJs(`document.querySelector('.tab[data-view="settings"]').click()`);
    await sleep(250);
    await evalJs(`document.querySelector('[data-mode="vibrate"]').click()`);
    await sleep(250);
    check("仅震动模式", await evalJs(`__clock.state.settings.alertMode === 'vibrate'`));
    check(
      "仅震动时隐藏铃声设置",
      await evalJs(`document.querySelector('#soundGroup').hidden === true && document.querySelector('#vibGroup').hidden === false`)
    );
    await evalJs(`__clock.previewAlarm('写周报')`);
    await sleep(350);
    const vibrateAlert = await evalJs(`__clock.state.lastAlert`);
    check("仅震动：不响铃只震动", vibrateAlert.ring === false && vibrateAlert.vibrate === true, JSON.stringify(vibrateAlert));
    check("仅震动：铃声未播放", (await evalJs(`__clock.getRinger().playing`)) === false);
    await evalJs(`__clock.dismissAlarm()`);
    await sleep(300);

    await evalJs(`document.querySelector('[data-mode="sound"]').click()`);
    await sleep(250);
    await evalJs(`__clock.previewAlarm('写周报')`);
    await sleep(350);
    const soundAlert = await evalJs(`__clock.state.lastAlert`);
    check("铃声模式：只响铃不震动", soundAlert.ring === true && soundAlert.vibrate === false, JSON.stringify(soundAlert));
    check("铃声模式：铃声正在播放", (await evalJs(`__clock.getRinger().playing`)) === true);
    await evalJs(`__clock.dismissAlarm()`);
    await sleep(300);

    await evalJs(`document.querySelector('[data-mode="both"]').click()`);
    await sleep(250);
    await evalJs(`__clock.previewAlarm('写周报')`);
    await sleep(350);
    const bothAlert = await evalJs(`__clock.state.lastAlert`);
    check("铃声+震动模式", bothAlert.ring === true && bothAlert.vibrate === true, JSON.stringify(bothAlert));
    await evalJs(`__clock.dismissAlarm()`);
    await sleep(300);

    await evalJs(`document.querySelector('[data-mode="silent"]').click()`);
    await sleep(250);
    await evalJs(`__clock.previewAlarm('写周报')`);
    await sleep(350);
    const silentAlert = await evalJs(`__clock.state.lastAlert`);
    check("静音模式：只弹提醒", silentAlert.ring === false && silentAlert.vibrate === false, JSON.stringify(silentAlert));
    await evalJs(`__clock.dismissAlarm()`);
    await sleep(300);
    await evalJs(`document.querySelector('[data-mode="both"]').click()`);
    await sleep(250);

    console.log("\n— 铃声 / 字号 / 主题设置 —");
    await evalJs(`document.querySelector('[data-sound="bright"]').click()`);
    await sleep(250);
    check("铃声切换为清脆", await evalJs(`__clock.state.settings.sound === 'bright'`));

    await evalJs(`__clock.setCustomSound('data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=', '测试铃声.wav')`);
    await sleep(500);
    check("本地音频已保存", await evalJs(`__clock.state.settings.sound === 'custom' && !!__clock.state.customSound`));
    check(
      "设置页显示音频文件名",
      (await evalJs(`document.querySelector('#customSoundName').textContent`)) === "测试铃声.wav"
    );
    await evalJs(`document.querySelector('#previewSound').click()`);
    await sleep(300);
    check("自定义铃声可试听", (await evalJs(`__clock.getRinger().hasAudio`)) === true);
    await evalJs(`__clock.clearCustomSound()`);
    await sleep(400);
    check("删除本地音频后回到内置铃声", await evalJs(`__clock.state.customSound === null && __clock.state.settings.sound === 'classic'`));
    await evalJs(`document.querySelector('[data-sound="bright"]').click()`);
    await sleep(200);

    function setRangeExpr(selector, value) {
      return `(() => {
        const input = document.querySelector('${selector}');
        input.value = '${value}';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`;
    }
    await evalJs(setRangeExpr("#topNameRange", 18));
    await sleep(400);
    check("顶部任务字号可调", (await evalJs(`__clock.state.settings.topNameSize`)) === 18);
    check(
      "顶部任务文字实际变大",
      (await evalJs(`parseFloat(getComputedStyle(document.querySelector('#barName')).fontSize)`)) === 18
    );
    await evalJs(setRangeExpr("#topTimeRange", 30));
    await sleep(400);
    check(
      "时间数字字号可调",
      (await evalJs(`parseFloat(getComputedStyle(document.querySelector('.bar-time')).fontSize)`)) === 30
    );
    await evalJs(setRangeExpr("#timerNameRange", 22));
    await sleep(300);
    check("计时页任务字号已保存", (await evalJs(`__clock.state.settings.timerNameSize`)) === 22);

    await evalJs(`document.querySelector('[data-theme-choice="dark"]').click()`);
    await sleep(300);
    check("深色主题可切换", (await evalJs(`document.documentElement.dataset.theme`)) === "dark");
    await evalJs(`document.querySelector('[data-theme-choice="system"]').click()`);
    await sleep(250);
    check("跟随系统主题", (await evalJs(`document.documentElement.dataset.theme`)) === undefined);

    console.log("\n— 显示开关 —");
    await evalJs(`document.querySelector('#showSubtitleToggle').click()`);
    await sleep(250);
    check("状态副标题可关闭", await evalJs(`document.querySelector('.topbar').classList.contains('no-subtitle')`));
    await evalJs(`document.querySelector('#showProgressToggle').click()`);
    await sleep(250);
    check("进度线可关闭", await evalJs(`document.querySelector('.topbar').classList.contains('no-progress')`));
    await evalJs(`document.querySelector('#showRingToggle').click()`);
    await sleep(300);
    check("计时圆环可关闭", await evalJs(`document.querySelector('#ring').classList.contains('no-ring')`));
    await evalJs(`document.querySelector('#showSubtitleToggle').click()`);
    await evalJs(`document.querySelector('#showProgressToggle').click()`);
    await evalJs(`document.querySelector('#showRingToggle').click()`);
    await sleep(300);
    check(
      "显示开关可恢复",
      await evalJs(
        `!document.querySelector('.topbar').classList.contains('no-subtitle') &&
         !document.querySelector('.topbar').classList.contains('no-progress') &&
         !document.querySelector('#ring').classList.contains('no-ring')`
      )
    );

    console.log("\n— 顶部条布局与按钮大小 —");
    check("默认两行布局", await evalJs(`__clock.state.settings.topLayout === 'stacked' && document.querySelector('.topbar').classList.contains('stacked')`));
    const stackedWidth = await evalJs(`document.querySelector('#barMeta').getBoundingClientRect().width`);
    check("两行布局任务名占满整行", stackedWidth > 360, `${stackedWidth.toFixed(0)}px`);
    await evalJs(`document.querySelector('[data-layout="inline"]').click()`);
    await sleep(350);
    check("可切换为单行紧凑", await evalJs(`__clock.state.settings.topLayout === 'inline' && document.querySelector('.topbar').classList.contains('inline')`));
    await evalJs(`document.querySelector('[data-layout="stacked"]').click()`);
    await sleep(350);
    check("可切回两行布局", await evalJs(`__clock.state.settings.topLayout === 'stacked'`));

    await evalJs(`(() => {
      const input = document.querySelector('#topButtonRange');
      input.value = '48';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(350);
    check("按钮/图标大小可调", Math.abs((await evalJs(`document.querySelector('#barToggle').getBoundingClientRect().width`)) - 48) < 1);
    await evalJs(`(() => {
      const input = document.querySelector('#topButtonRange');
      input.value = '34';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);

    await evalJs(`document.querySelector('#showResetToggle').click()`);
    await sleep(250);
    check("可隐藏重置按钮", await evalJs(`document.querySelector('#barReset').hidden === true`));
    await evalJs(`document.querySelector('#showResetToggle').click()`);
    await sleep(250);
    check("可恢复重置按钮", await evalJs(`document.querySelector('#barReset').hidden === false`));

    console.log("\n— 主题色与悬浮条透明度 —");
    await evalJs(`(() => {
      const input = document.querySelector('#accentColor');
      input.value = '#16a34a';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(300);
    check(
      "应用主题色可调",
      (await evalJs(`getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()`)) === "#16a34a"
    );
    check("主题色已保存", (await evalJs(`__clock.state.settings.accentColor`)) === "#16a34a");
    await evalJs(`(() => {
      const input = document.querySelector('#overlayBgColor');
      input.value = '#334455';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(250);
    check("悬浮条背景色可调", (await evalJs(`__clock.state.settings.overlayBgColor`)) === "#334455");
    await evalJs(`(() => {
      const input = document.querySelector('#overlayOpacityRange');
      input.value = '55';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    check("悬浮条不透明度可调", (await evalJs(`__clock.state.settings.overlayOpacity`)) === 55);
    await evalJs(`(() => {
      const accent = document.querySelector('#accentColor');
      accent.value = '#2f6bdf';
      accent.dispatchEvent(new Event('input', { bubbles: true }));
      const bg = document.querySelector('#overlayBgColor');
      bg.value = '#1b2430';
      bg.dispatchEvent(new Event('input', { bubbles: true }));
      const opacity = document.querySelector('#overlayOpacityRange');
      opacity.value = '82';
      opacity.dispatchEvent(new Event('input', { bubbles: true }));
      opacity.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(350);

    console.log("\n— 刷新恢复 —");
    await navigate(base + "/web/index.html");
    check("刷新后任务保留", (await evalJs(`__clock.state.tasks.length`)) === 5);
    check("刷新后名称保留", (await evalJs(`__clock.state.tasks[0].name`)) === "测试任务");
    check("刷新后运行状态继续", await evalJs(`__clock.state.tasks[0].running === true`));
    check("刷新后铃声设置保留", (await evalJs(`__clock.state.settings.sound`)) === "bright");
    check("刷新后提醒方式保留", (await evalJs(`__clock.state.settings.alertMode`)) === "both");
    check("刷新后字号设置保留", (await evalJs(`__clock.state.settings.topNameSize`)) === 18);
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

    console.log("\n— 超长任务名：完整显示 + 按比例缩小 —");
    await navigate(base + "/web/index.html?demo=1");
    const longName =
      "这是一个非常非常长的任务名称用来验证顶部条和计时页能够完整显示所有文字绝不省略";
    await evalJs(`__clock.addTask(${JSON.stringify(longName)})`);
    await sleep(350);
    await evalJs(`(() => {
      __clock.state.tasks.forEach((t) => {
        if (t.running) __clock.engine.pauseTask(t, Date.now());
      });
      const task = __clock.state.tasks[0];
      __clock.engine.startTask(task, Date.now());
      __clock.selectTask(task.id);
      document.querySelector('.tab[data-view="timer"]').click();
    })()`);
    await sleep(2300);
    const fit = await evalJs(`(() => {
      const bar = document.querySelector('#barName');
      const full = document.querySelector('#timerTaskFull');
      const barStyle = getComputedStyle(bar);
      const barRect = bar.getBoundingClientRect();
      const fullStyle = getComputedStyle(full);
      return {
        barText: bar.textContent,
        barFont: parseFloat(barStyle.fontSize),
        barScrollW: bar.scrollWidth,
        barClientW: bar.clientWidth,
        barScrollH: bar.scrollHeight,
        barClientH: bar.clientHeight,
        barOverflow: barStyle.textOverflow,
        barHeight: barRect.height,
        topbarHeight: document.querySelector('.topbar').getBoundingClientRect().height,
        timerText: full.textContent,
        timerFont: parseFloat(fullStyle.fontSize),
        timerScrollW: full.scrollWidth,
        timerClientW: full.clientWidth,
        timerScrollH: full.scrollHeight,
        timerClientH: full.clientHeight,
      };
    })()`);
    check("顶部条任务名完整显示", fit.barText === longName);
    check("顶部条任务名保持可读字号", fit.barFont <= 14 && fit.barFont >= 9.5, `${fit.barFont}px`);
    check("顶部条任务名没有横向裁切", fit.barScrollW <= fit.barClientW + 1, `${fit.barScrollW}/${fit.barClientW}`);
    check("顶部条任务名没有纵向裁切", fit.barScrollH <= fit.barClientH + 1, `${fit.barScrollH}/${fit.barClientH}`);
    check("顶部条不使用省略号", fit.barOverflow !== "ellipsis", fit.barOverflow);
    check("顶部条高度仍然可控", fit.topbarHeight <= 140, `${fit.topbarHeight.toFixed(1)}px`);
    check("计时页任务名完整显示", fit.timerText === longName);
    check("计时页任务名可缩小且清晰", fit.timerFont >= 9 && fit.timerFont <= 16, `${fit.timerFont}px`);
    check(
      "计时页任务名没有裁切",
      fit.timerScrollW <= fit.timerClientW + 1 && fit.timerScrollH <= fit.timerClientH + 1
    );
    const chipFit = await evalJs(`(() => {
      const chip = document.querySelector('#taskChips .chip.active .chip-name');
      const style = getComputedStyle(chip);
      return {
        text: chip.textContent,
        scrollW: chip.scrollWidth,
        clientW: chip.clientWidth,
        overflow: style.textOverflow,
      };
    })()`);
    check("计时页任务胶囊完整显示", chipFit.text === longName && chipFit.scrollW <= chipFit.clientW + 1, chipFit.overflow);
    check("计时页任务胶囊不使用省略号", chipFit.overflow !== "ellipsis", chipFit.overflow);
    await shot("10-long-name.png");

    // 把“最多行数”调到 1 行，应进一步缩小字号但仍完整显示
    await evalJs(`document.querySelector('.tab[data-view="settings"]').click()`);
    await sleep(250);
    await evalJs(`document.querySelector('[data-lines="1"]').click()`);
    await sleep(400);
    await evalJs(`document.querySelector('.tab[data-view="timer"]').click()`);
    await sleep(500);
    const shrunk = await evalJs(`(() => {
      const bar = document.querySelector('#barName');
      const style = getComputedStyle(bar);
      return {
        font: parseFloat(style.fontSize),
        text: bar.textContent,
        scrollW: bar.scrollWidth,
        clientW: bar.clientWidth,
        maxLines: __clock.state.settings.topMaxLines,
      };
    })()`);
    check("1 行模式下进一步自动缩小", shrunk.font < fit.barFont && shrunk.font >= 9.5, `${fit.barFont}px → ${shrunk.font}px`);
    check("1 行模式仍完整显示", shrunk.text === longName && shrunk.scrollW <= shrunk.clientW + 1);
    await evalJs(`document.querySelector('.tab[data-view="settings"]').click()`);
    await sleep(200);
    await evalJs(`document.querySelector('[data-lines="3"]').click()`);
    await sleep(250);

    await evalJs(`__clock.previewAlarm(${JSON.stringify(longName)})`);
    await sleep(500);
    const alarmFit = await evalJs(`(() => {
      const node = document.querySelector('#alarmTask');
      const style = getComputedStyle(node);
      return {
        text: node.textContent,
        font: parseFloat(style.fontSize),
        scrollW: node.scrollWidth,
        clientW: node.clientWidth,
        scrollH: node.scrollHeight,
        clientH: node.clientHeight,
        overflow: style.textOverflow,
      };
    })()`);
    check("闹钟里任务名完整显示", alarmFit.text === longName && alarmFit.overflow !== "ellipsis");
    check(
      "闹钟里任务名没有裁切",
      alarmFit.scrollW <= alarmFit.clientW + 1 && alarmFit.scrollH <= alarmFit.clientH + 1
    );
    check("闹钟任务名在合理字号范围", alarmFit.font >= 11 && alarmFit.font <= 19, `${alarmFit.font}px`);
    await shot("11-alarm-long.png");
    await evalJs(`__clock.dismissAlarm()`);
    await sleep(350);

    console.log("\n— 80 字极限任务名 —");
    await navigate(base + "/web/index.html?demo=1");
    const name80 = ("这是一个需要完整显示的任务名称".repeat(8)).slice(0, 80);
    check("任务名输入上限 ≥ 80 字", (await evalJs(`document.querySelector('#addInput').maxLength`)) >= 80);
    await evalJs(`__clock.addTask(${JSON.stringify(name80)})`);
    await sleep(300);
    check("80 字任务名完整保存", (await evalJs(`__clock.state.tasks[0].name.length`)) === 80);
    await evalJs(`(() => {
      __clock.state.tasks.forEach((t) => {
        if (t.running) __clock.engine.pauseTask(t, Date.now());
      });
      const task = __clock.state.tasks[0];
      __clock.engine.startTask(task, Date.now());
      __clock.selectTask(task.id);
      document.querySelector('.tab[data-view="timer"]').click();
    })()`);
    await sleep(2300);
    const fit80 = await evalJs(`(() => {
      const bar = document.querySelector('#barName');
      const full = document.querySelector('#timerTaskFull');
      const chip = document.querySelector('#taskChips .chip.active .chip-name');
      const barStyle = getComputedStyle(bar);
      const fullStyle = getComputedStyle(full);
      const chipStyle = getComputedStyle(chip);
      return {
        barText: bar.textContent,
        barFont: parseFloat(barStyle.fontSize),
        barScrollW: bar.scrollWidth,
        barClientW: bar.clientWidth,
        barScrollH: bar.scrollHeight,
        barClientH: bar.clientHeight,
        barOverflow: barStyle.textOverflow,
        topbarH: document.querySelector('.topbar').getBoundingClientRect().height,
        timerText: full.textContent,
        timerFont: parseFloat(fullStyle.fontSize),
        timerScrollW: full.scrollWidth,
        timerClientW: full.clientWidth,
        timerScrollH: full.scrollHeight,
        timerClientH: full.clientHeight,
        chipText: chip.textContent,
        chipScrollW: chip.scrollWidth,
        chipClientW: chip.clientWidth,
        chipOverflow: chipStyle.textOverflow,
      };
    })()`);
    check("80 字任务名顶部条完整显示", fit80.barText === name80);
    check("80 字任务名顶部条无横/纵裁切", fit80.barScrollW <= fit80.barClientW + 1 && fit80.barScrollH <= fit80.barClientH + 1);
    check("80 字任务名顶部条不省略", fit80.barOverflow !== "ellipsis", fit80.barOverflow);
    check("80 字任务名字号仍可读", fit80.barFont >= 9.5, `${fit80.barFont}px`);
    check("80 字任务名顶部条高度可控", fit80.topbarH <= 220, `${fit80.topbarH.toFixed(1)}px`);
    check("80 字任务名计时页完整显示", fit80.timerText === name80);
    check(
      "80 字任务名计时页无裁切",
      fit80.timerScrollW <= fit80.timerClientW + 1 && fit80.timerScrollH <= fit80.timerClientH + 1
    );
    check("80 字任务名胶囊完整显示", fit80.chipText === name80 && fit80.chipScrollW <= fit80.chipClientW + 1);
    await shot("12-name-80.png");

    await evalJs(`__clock.openTaskSheet(__clock.state.tasks[0].id)`);
    await sleep(350);
    check("详情改名输入上限 ≥ 80 字", (await evalJs(`document.querySelector('#editName').maxLength`)) >= 80);
    await evalJs(`document.querySelector('[data-close]').click()`);
    await sleep(300);

    await evalJs(`__clock.previewAlarm(${JSON.stringify(name80)})`);
    await sleep(700);
    const alarm80 = await evalJs(`(() => {
      const node = document.querySelector('#alarmTask');
      const style = getComputedStyle(node);
      return {
        text: node.textContent,
        font: parseFloat(style.fontSize),
        scrollW: node.scrollWidth,
        clientW: node.clientWidth,
        scrollH: node.scrollHeight,
        clientH: node.clientHeight,
        overflow: style.textOverflow,
      };
    })()`);
    check("80 字任务名闹钟完整显示", alarm80.text === name80 && alarm80.overflow !== "ellipsis");
    check(
      "80 字任务名闹钟无裁切",
      alarm80.scrollW <= alarm80.clientW + 1 && alarm80.scrollH <= alarm80.clientH + 1
    );
    check("80 字任务名闹钟字号可读", alarm80.font >= 11 && alarm80.font <= 19, `${alarm80.font}px`);
    await shot("13-name-80-alarm.png");
    await evalJs(`__clock.dismissAlarm()`);
    await sleep(350);

    console.log("\n— 200 字任务名 —");
    check("任务名输入上限 ≥ 200 字", (await evalJs(`document.querySelector('#addInput').maxLength`)) >= 200);
    const name200 = ("这是一个需要完整显示的任务名称".repeat(20)).slice(0, 200);
    // 直接把刚建的 80 字任务改名成 200 字，避免影响后续窄屏用例的列表顺序
    await evalJs(`(() => {
      const task = __clock.state.tasks[0];
      task.name = ${JSON.stringify(name200)};
      __clock.selectTask(task.id);
      __clock.refit();
    })()`);
    await sleep(300);
    check("200 字任务名完整保存", (await evalJs(`__clock.state.tasks[0].name.length`)) === 200);
    // 200 字需要更宽的名字区域：把顶部条行数调到 6 行再验
    await evalJs(`document.querySelector('#topLinesSeg button[data-lines="6"]').click()`);
    await sleep(300);
    await evalJs(`(() => {
      __clock.state.tasks.forEach((t) => {
        if (t.running) __clock.engine.pauseTask(t, Date.now());
      });
      const task = __clock.state.tasks[0];
      __clock.engine.startTask(task, Date.now());
      __clock.selectTask(task.id);
      document.querySelector('.tab[data-view="timer"]').click();
    })()`);
    await sleep(2300);
    const fit200 = await evalJs(`(() => {
      const bar = document.querySelector('#barName');
      const full = document.querySelector('#timerTaskFull');
      const barStyle = getComputedStyle(bar);
      const fullStyle = getComputedStyle(full);
      return {
        barText: bar.textContent,
        barFont: parseFloat(barStyle.fontSize),
        barScrollW: bar.scrollWidth,
        barClientW: bar.clientWidth,
        topbarH: document.querySelector('.topbar').getBoundingClientRect().height,
        timerText: full.textContent,
        timerFont: parseFloat(fullStyle.fontSize),
        timerScrollW: full.scrollWidth,
        timerClientW: full.clientWidth,
        overflow: barStyle.textOverflow,
      };
    })()`);
    check("200 字任务名顶部条完整显示", fit200.barText === name200);
    check(
      "200 字任务名顶部条不横向溢出",
      fit200.barScrollW <= fit200.barClientW + 1,
      `${fit200.barScrollW}/${fit200.barClientW}`
    );
    check("200 字任务名顶部条不省略", fit200.overflow !== "ellipsis", fit200.overflow);
    check("200 字任务名字号仍可读", fit200.barFont >= 9.5, `${fit200.barFont}px`);
    check("200 字任务名顶部条高度可控", fit200.topbarH <= 300, `${fit200.topbarH.toFixed(1)}px`);
    check("200 字任务名计时页完整显示", fit200.timerText === name200);
    check(
      "200 字任务名计时页不横向溢出",
      fit200.timerScrollW <= fit200.timerClientW + 1,
      `${fit200.timerScrollW}/${fit200.timerClientW}`
    );
    await shot("15-name-200.png");

    await evalJs(`__clock.previewAlarm(${JSON.stringify(name200)})`);
    await sleep(700);
    const alarm200 = await evalJs(`(() => {
      const node = document.querySelector('#alarmTask');
      const style = getComputedStyle(node);
      return {
        text: node.textContent,
        font: parseFloat(style.fontSize),
        scrollW: node.scrollWidth,
        clientW: node.clientWidth,
        scrollH: node.scrollHeight,
        clientH: node.clientHeight,
        overflow: style.textOverflow,
      };
    })()`);
    check("200 字任务名闹钟完整显示", alarm200.text === name200 && alarm200.overflow !== "ellipsis");
    check(
      "200 字任务名闹钟无裁切",
      alarm200.scrollW <= alarm200.clientW + 1 && alarm200.scrollH <= alarm200.clientH + 1,
      `${alarm200.scrollW}/${alarm200.clientW} · ${alarm200.scrollH}/${alarm200.clientH}`
    );
    // 不再设“舒适下限”：200 字这种极端情况优先保证不裁断，字可以缩到更小
    check("200 字任务名闹钟不靠放大容器硬塞", alarm200.font >= 8, `${alarm200.font}px`);
    await shot("16-name-200-alarm.png");
    await evalJs(`__clock.dismissAlarm()`);
    await sleep(350);
    // 改名输入框：多行自适应，200 字不用拖光标
    await evalJs(`__clock.openTaskSheet(__clock.state.tasks[0].id)`);
    await sleep(400);
    const nameBox = await evalJs(`(() => {
      const box = document.querySelector('#editName');
      const st = getComputedStyle(box);
      return {
        tag: box.tagName,
        h: box.getBoundingClientRect().height,
        scrollH: box.scrollHeight,
        value: box.value.length,
        overflow: st.overflowY,
        whiteSpace: st.whiteSpace,
      };
    })()`);
    check("任务名是多行输入框", nameBox.tag === "TEXTAREA", nameBox.tag);
    check("任务名框自动换行", nameBox.whiteSpace !== "nowrap", nameBox.whiteSpace);
    check("任务名框按内容长高", nameBox.h > 100, `${nameBox.h.toFixed(0)}px`);
    check(
      "200 字在框里完整可见（无内部滚动）",
      nameBox.scrollH <= nameBox.h + 1,
      `${nameBox.scrollH}/${nameBox.h.toFixed(0)}`
    );
    check("框里拿到的是完整任务名", nameBox.value === 200, `${nameBox.value}`);
    await shot("17-name-200-sheet.png");
    // 换行会被折成空格，不能带进任务名
    await evalJs(`(() => {
      const box = document.querySelector('#editName');
      box.value = '第一行\\n第二行';
      box.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    check(
      "任务名里的换行被折成空格",
      (await evalJs(`__clock.state.tasks[0].name`)) === "第一行 第二行",
      await evalJs(`__clock.state.tasks[0].name`)
    );
    // 复位：通过详情框改回 80 字（走正规改名路径，任务胶囊/清单会一起刷新）
    await evalJs(`(() => {
      const box = document.querySelector('#editName');
      box.value = ${JSON.stringify(name80)};
      box.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(400);
    await evalJs(`document.querySelector('[data-close]').click()`);
    await sleep(350);
    await evalJs(`document.querySelector('#topLinesSeg button[data-lines="3"]').click()`);
    await sleep(300);

    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 800,
      deviceScaleFactor: 2,
      mobile: true,
      screenWidth: 320,
      screenHeight: 800,
    });
    await sleep(700);
    const tiny80 = await evalJs(`(() => {
      const bar = document.querySelector('#barName');
      const chip = document.querySelector('#taskChips .chip.active .chip-name');
      const style = getComputedStyle(bar);
      return {
        text: bar.textContent,
        scrollW: bar.scrollWidth,
        clientW: bar.clientWidth,
        scrollH: bar.scrollHeight,
        clientH: bar.clientHeight,
        font: parseFloat(style.fontSize),
        topbarH: document.querySelector('.topbar').getBoundingClientRect().height,
        chipText: chip.textContent,
        chipScrollW: chip.scrollWidth,
        chipClientW: chip.clientWidth,
      };
    })()`);
    check("320px 80 字任务名完整显示", tiny80.text === name80 && tiny80.scrollW <= tiny80.clientW + 1);
    check(
      "320px 80 字任务名无纵向裁切",
      tiny80.scrollH <= tiny80.clientH + 1 && tiny80.topbarH <= 240,
      `${tiny80.topbarH.toFixed(1)}px`
    );
    check("320px 80 字任务名字号可读", tiny80.font >= 9.5, `${tiny80.font}px`);
    check("320px 80 字任务胶囊完整显示", tiny80.chipText === name80 && tiny80.chipScrollW <= tiny80.chipClientW + 1);
    await shot("14-name-80-320.png");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: VIEWPORT.dpr,
      mobile: true,
      screenWidth: VIEWPORT.width,
      screenHeight: VIEWPORT.height,
    });
    await sleep(500);

    console.log("\n— 原生后台倒计时桥（模拟 AndroidBridge） —");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__nativeSyncs = [];
        window.__nativePerm = false;
        window.__nativeStop = 0;
        window.__nativeStateJson = "";
        window.__nativePending = "";
        window.__overlayPermission = true;
        window.__overlayRequested = false;
        window.AndroidBridge = {
          vibrate: function () {},
          syncTimer: function (json) { window.__nativeSyncs.push(json); },
          getTimerState: function () { return window.__nativeStateJson; },
          consumePendingAlarm: function () {
            var value = window.__nativePending;
            window.__nativePending = "";
            return value;
          },
          stopAlarm: function () { window.__nativeStop++; },
          requestNotificationPermission: function () { window.__nativePerm = true; },
          hasOverlayPermission: function () { return window.__overlayPermission; },
          requestOverlayPermission: function () { window.__overlayRequested = true; }
        };
      `,
    });
    await navigate(base + "/web/index.html?demo=1");
    const firstSync = await evalJs(`(() => {
      const list = window.__nativeSyncs || [];
      const last = list.length ? JSON.parse(list[list.length - 1]) : null;
      return { count: list.length, last: last };
    })()`);
    check("启动时同步倒计时给原生", firstSync.count > 0 && !!firstSync.last, `syncs=${firstSync.count}`);
    check(
      "同步内容包含任务名/结束时间/提醒方式",
      firstSync.last.id ===
        (await evalJs(`__clock.state.tasks.find((t) => t.running).id`)) &&
        firstSync.last.running === true &&
        firstSync.last.endAt > Date.now() &&
        firstSync.last.name === "写周报" &&
        firstSync.last.alertMode === "both"
    );
    check("同步内容包含悬浮条开关", firstSync.last.overlayEnabled === true);
    check(
      "同步内容包含主题色/透明度",
      firstSync.last.accentColor === "#2f6bdf" &&
        firstSync.last.overlayBgColor === "#1b2430" &&
        firstSync.last.overlayOpacity === 82
    );
    check("启动时已有倒计时会请求通知权限", (await evalJs(`window.__nativePerm`)) === true);

    await evalJs(`window.__overlayPermission = false; window.__overlayRequested = false`);
    await evalJs(`(() => {
      const task = __clock.state.tasks.find((t) => t.name === '预订机票');
      __clock.toggleTask(task);
    })()`);
    await sleep(350);
    check("开启悬浮条会请求悬浮窗权限", (await evalJs(`window.__overlayRequested`)) === true);
    await evalJs(`(() => {
      const task = __clock.state.tasks.find((t) => t.name === '预订机票');
      if (task.running) __clock.toggleTask(task);
    })()`);
    await sleep(350);

    await evalJs(`document.querySelector('#barToggle').click()`);
    await sleep(350);
    const pausedSync = await evalJs(`(() => {
      const list = window.__nativeSyncs || [];
      return list.length ? JSON.parse(list[list.length - 1]) : null;
    })()`);
    check("暂停后同步“已暂停”状态", pausedSync && pausedSync.running === false && pausedSync.remainingMs > 0);

    const taskId = firstSync.last.id;
    const now = Date.now();
    await evalJs(`window.__nativeStateJson = JSON.stringify({ id: ${JSON.stringify(taskId)}, running: true, endAt: ${now + 60000}, remainingMs: 60000, alertMode: 'both' })`);
    await evalJs(`window.__onAndroidResume()`);
    await sleep(400);
    check("回到 App 时恢复原生运行状态", await evalJs(`__clock.state.tasks.find((t) => t.id === ${JSON.stringify(taskId)}).running === true`));

    await evalJs(`window.__nativeStateJson = JSON.stringify({ id: ${JSON.stringify(taskId)}, running: false, endAt: 0, remainingMs: 42000 })`);
    await evalJs(`window.__onAndroidResume()`);
    await sleep(400);
    const restoredPaused = await evalJs(`__clock.state.tasks.find((t) => t.id === ${JSON.stringify(taskId)}).remainingMs`);
    check("回到 App 时恢复原生暂停状态", restoredPaused === 42000, `${restoredPaused}ms`);

    const pendingTask = await evalJs(`(() => {
      const task = __clock.state.tasks.find((t) => t.name === '整理会议纪要');
      window.__nativePending = JSON.stringify({ id: task.id, name: task.name });
      window.__onAndroidResume();
      return task.name;
    })()`);
    await sleep(500);
    check("后台到点提醒回到 App 后补弹", await evalJs(`document.querySelector('#alarm').hidden === false`));
    check("补弹闹钟显示任务名", (await evalJs(`document.querySelector('#alarmTask').textContent`)) === pendingTask);
    check("补弹时取消系统通知", (await evalJs(`window.__nativeStop`)) > 0);
    await evalJs(`document.querySelector('#alarmOk').click()`);
    await sleep(300);

    await evalJs(`window.__nativeStateJson = JSON.stringify({ id: "", cancelledId: ${JSON.stringify(taskId)} })`);
    await evalJs(`window.__onAndroidResume()`);
    await sleep(400);
    check(
      "通知栏取消后任务结束",
      await evalJs(`(() => {
        const t = __clock.state.tasks.find((x) => x.id === ${JSON.stringify(taskId)});
        return t.running === false && t.remainingMs === 0;
      })()`)
    );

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
    check("窄屏顶部条仍不超过 130px", narrow.barH <= 130, `${narrow.barH.toFixed(1)}px`);
    check("窄屏倒计时清晰", /^\d{2}:\d{2}$/.test(narrow.time), narrow.time);
    await shot("08-narrow.png");

    await evalJs(`__clock.addTask(${JSON.stringify(longName)})`);
    await sleep(300);
    await evalJs(`(() => {
      __clock.state.tasks.forEach((t) => {
        if (t.running) __clock.engine.pauseTask(t, Date.now());
      });
      const task = __clock.state.tasks[0];
      __clock.engine.startTask(task, Date.now());
      __clock.selectTask(task.id);
    })()`);
    await sleep(900);
    const narrowLong = await evalJs(`(() => {
      const bar = document.querySelector('#barName');
      const style = getComputedStyle(bar);
      return {
        text: bar.textContent,
        font: parseFloat(style.fontSize),
        scrollW: bar.scrollWidth,
        clientW: bar.clientWidth,
        scrollH: bar.scrollHeight,
        clientH: bar.clientHeight,
        topbarH: document.querySelector('.topbar').getBoundingClientRect().height,
      };
    })()`);
    check("360px 超长任务名完整显示", narrowLong.text === longName && narrowLong.scrollW <= narrowLong.clientW + 1);
    check(
      "360px 超长任务名没有纵向裁切",
      narrowLong.scrollH <= narrowLong.clientH + 1 && narrowLong.topbarH <= 140,
      `${narrowLong.scrollH}/${narrowLong.clientH}, bar=${narrowLong.topbarH.toFixed(1)}px`
    );
    check("360px 超长任务名字号可读", narrowLong.font >= 9.5 && narrowLong.font <= 14, `${narrowLong.font}px`);
    await shot("08b-narrow-long.png");

    console.log("\n— 320px 极窄屏 —");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 800,
      deviceScaleFactor: 2,
      mobile: true,
      screenWidth: 320,
      screenHeight: 800,
    });
    await sleep(600);
    const tiny = await evalJs(`(() => {
      const bar = document.querySelector('#barName');
      const chip = document.querySelector('#taskChips .chip.active .chip-name');
      const barStyle = getComputedStyle(bar);
      return {
        text: bar.textContent,
        scrollW: bar.scrollWidth,
        clientW: bar.clientWidth,
        scrollH: bar.scrollHeight,
        clientH: bar.clientHeight,
        font: parseFloat(barStyle.fontSize),
        topbarH: document.querySelector('.topbar').getBoundingClientRect().height,
        chipText: chip.textContent,
        chipScrollW: chip.scrollWidth,
        chipClientW: chip.clientWidth,
      };
    })()`);
    check("320px 顶部条任务名完整显示", tiny.text === longName && tiny.scrollW <= tiny.clientW + 1);
    check("320px 顶部条任务名没有纵向裁切", tiny.scrollH <= tiny.clientH + 1 && tiny.topbarH <= 140, `${tiny.topbarH.toFixed(1)}px`);
    check("320px 顶部条任务名字号可读", tiny.font >= 9 && tiny.font <= 14, `${tiny.font}px`);
    check(
      "320px 计时页任务胶囊完整显示",
      tiny.chipText === longName && tiny.chipScrollW <= tiny.chipClientW + 1
    );
    await shot("08c-320-long.png");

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
    console.log("\n— 字体排版与恢复默认 —");
    await evalJs(`document.querySelector('.tab[data-view="settings"]').click()`);
    await sleep(300);

    await evalJs(`(() => {
      const lh = document.querySelector('#topLineHeightRange');
      lh.value = '2';
      lh.dispatchEvent(new Event('input', { bubbles: true }));
      lh.dispatchEvent(new Event('change', { bubbles: true }));
      const ls = document.querySelector('#topLetterRange');
      ls.value = '0.2';
      ls.dispatchEvent(new Event('input', { bubbles: true }));
      ls.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    const typo = await evalJs(`(() => {
      const bar = document.querySelector('#barName');
      const st = getComputedStyle(bar);
      return {
        lineHeightRatio: parseFloat(st.lineHeight) / parseFloat(st.fontSize),
        letterSpacing: parseFloat(st.letterSpacing),
        fontSize: parseFloat(st.fontSize),
      };
    })()`);
    check("行距设置生效", Math.abs(typo.lineHeightRatio - 2) < 0.08, `×${typo.lineHeightRatio.toFixed(2)}`);
    check("字距设置生效", typo.letterSpacing >= typo.fontSize * 0.18, `${typo.letterSpacing}px`);

    await evalJs(`document.querySelector('#topFontSeg button[data-font="mono"]').click()`);
    await evalJs(`document.querySelector('#topWeightSeg button[data-weight="normal"]').click()`);
    await evalJs(`document.querySelector('#topAlignSeg button[data-align="center"]').click()`);
    await sleep(300);
    const typo2 = await evalJs(`(() => {
      const st = getComputedStyle(document.querySelector('#barName'));
      return { family: st.fontFamily, weight: st.fontWeight, align: st.textAlign };
    })()`);
    check("字体切换生效（等宽）", /mono|Menlo|Consolas/i.test(typo2.family), typo2.family.slice(0, 40));
    check("字重切换生效（常规）", typo2.weight === "400", typo2.weight);
    check("对齐切换生效（居中）", typo2.align === "center", typo2.align);

    await evalJs(`(() => {
      const toggle = document.querySelector('#topNameColorToggle');
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(200);
    check("自定义文字颜色开关显示颜色行", (await evalJs(`!document.querySelector('#topNameColorRow').hidden`)) === true);
    await evalJs(`(() => {
      const input = document.querySelector('#topNameColor');
      input.value = '#ff0000';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(250);
    check(
      "任务名颜色生效",
      (await evalJs(`getComputedStyle(document.querySelector('#barName')).color`)) === "rgb(255, 0, 0)"
    );

    // 每个滑杆都有可直接输入的数值框；四个边距也要真的能调
    check(
      "滑杆数量与数值框数量一致",
      (await evalJs(`document.querySelectorAll('.slider-row input[type="range"]').length`)) ===
        (await evalJs(`document.querySelectorAll('.slider-row input.num-box').length`))
    );
    await evalJs(`(() => {
      const box = document.querySelector('#overlayPadTopRange').parentNode.querySelector('.num-box');
      box.value = '44';
      box.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    check("数值框能精确设置（文字距顶边=44）", (await evalJs(`__clock.state.settings.overlayPadTop`)) === 44);
    await evalJs(`(() => {
      const box = document.querySelector('#overlayRowGapRange').parentNode.querySelector('.num-box');
      box.value = '-12';
      box.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    check("数值框支持负数（行间距=-12）", (await evalJs(`__clock.state.settings.overlayRowGap`)) === -12);

    // 先把悬浮条那组改一个值，用来验证分组恢复不影响对方
    await evalJs(`(() => {
      const input = document.querySelector('#overlayNameRange');
      input.value = '30';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(250);

    await evalJs(`document.querySelector('#topResetRow').click()`);
    await sleep(120);
    await evalJs(`document.querySelector('#topResetRow').click()`);
    await sleep(350);
    const afterTopReset = await evalJs(`(() => {
      const s = __clock.state.settings;
      const st = getComputedStyle(document.querySelector('#barName'));
      return {
        lineHeight: s.topLineHeight,
        letterSpacing: s.topLetterSpacing,
        font: s.topFont,
        align: s.topAlign,
        nameColorOn: s.topNameColorOn,
        color: st.color,
        overlayNameSize: s.overlayNameSize,
      };
    })()`);
    check("恢复本组默认：顶部条回到默认", afterTopReset.lineHeight === 1.3 && afterTopReset.font === "system" && afterTopReset.align === "left");
    check("恢复本组默认：自定义颜色已关闭", afterTopReset.nameColorOn === false);
    check("恢复本组默认：不影响悬浮条那组", afterTopReset.overlayNameSize === 30, `${afterTopReset.overlayNameSize}`);

    await evalJs(`document.querySelector('#settingsResetRow').click()`);
    await sleep(120);
    await evalJs(`document.querySelector('#settingsResetRow').click()`);
    await sleep(400);
    const afterAll = await evalJs(`(() => {
      const s = __clock.state.settings;
      return { overlayNameSize: s.overlayNameSize, topLineHeight: s.topLineHeight, tasks: __clock.state.tasks.length };
    })()`);
    check("恢复默认设置：悬浮条也回到默认", afterAll.overlayNameSize === 14, `${afterAll.overlayNameSize}`);
    check("恢复默认设置：任务数据保留", afterAll.tasks > 0, `${afterAll.tasks}`);

    await evalJs(`(() => {
      const box = document.querySelector('#addInput');
      box.value = '回车新增';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await sleep(350);
    check(
      "输入框里回车直接新增（不插换行）",
      (await evalJs(`__clock.state.tasks[0].name`)) === "回车新增",
      await evalJs(`__clock.state.tasks[0].name`)
    );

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
