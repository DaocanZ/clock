/* 我的时钟 · Android 移动版 UI 逻辑（无框架，离线可用） */
(function () {
  "use strict";

  var E = window.ClockEngine;
  var STORAGE_KEY = "myclock.android.v1";
  var DEFAULT_SETTINGS = {
    sound: "classic",
    vibrate: true,
    keepAwake: true,
    notify: false,
  };
  var SOUND_LABEL = { classic: "经典", bright: "清脆", low: "低沉", silent: "静音" };
  var params = new URLSearchParams(location.search);
  var DEMO = params.get("demo") === "1";
  var RING_R = 88;
  var RING_C = 2 * Math.PI * RING_R;

  var state = {
    tasks: [],
    selectedId: null,
    settings: Object.assign({}, DEFAULT_SETTINGS),
    view: "list",
    sheetTaskId: null,
    alarmTaskId: null,
    alarmQueue: [],
    installed: false,
  };

  var el = {};
  var cardRefs = new Map();
  var tickTimer = null;
  var saveTimer = null;
  var toastTimer = null;
  var vibTimer = null;
  var wakeLock = null;
  var wakeLocking = false;
  var deferredPrompt = null;
  var deleteConfirm = null;

  /* ------------------------------------------------------------
     工具
     ------------------------------------------------------------ */
  function $(sel) {
    return document.querySelector(sel);
  }

  function esc(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function icon(name, cls) {
    return '<svg class="icon' + (cls ? " " + cls : "") + '"><use href="#i-' + name + '"></use></svg>';
  }

  function findTask(id) {
    for (var i = 0; i < state.tasks.length; i++) {
      if (state.tasks[i].id === id) return state.tasks[i];
    }
    return null;
  }

  function selectedTask() {
    var t = state.selectedId ? findTask(state.selectedId) : null;
    if (t) return t;
    return E.activeTask(state.tasks, null);
  }

  function toast(message) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.hidden = true;
    }, 1900);
  }

  function haptic(ms) {
    if (state.settings.vibrate && navigator.vibrate) {
      try {
        navigator.vibrate(ms || 10);
      } catch (err) {
        /* ignore */
      }
    }
  }

  /* ------------------------------------------------------------
     持久化
     ------------------------------------------------------------ */
  function save() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          version: 1,
          savedAt: Date.now(),
          tasks: E.serializeTasks(state.tasks),
          settings: state.settings,
          selectedId: state.selectedId,
        })
      );
    } catch (err) {
      /* 存储已满或被禁用时忽略 */
    }
  }

  function saveSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      save();
    }, 900);
  }

  function load() {
    var raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      return false;
    }
    if (!raw) return false;
    try {
      var data = JSON.parse(raw);
      state.tasks = E.deserializeTasks(data.tasks || [], Date.now());
      state.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
      if (!SOUND_LABEL[state.settings.sound]) state.settings.sound = DEFAULT_SETTINGS.sound;
      state.selectedId = data.selectedId || null;
      // 上次退出时若还在倒计时，按真实时间补齐；过期则静默结束，不半夜响铃
      E.resumeTasks(state.tasks, Date.now());
      if (!state.selectedId || !findTask(state.selectedId)) {
        state.selectedId = state.tasks.length ? state.tasks[0].id : null;
      }
      return true;
    } catch (err) {
      return false;
    }
  }

  /* ------------------------------------------------------------
     演示数据（?demo=1，用于截图与模拟测试）
     ------------------------------------------------------------ */
  function seedDemo() {
    var now = Date.now();
    var a = E.createTask("写周报", { roundSeconds: 600, expectedSeconds: 1200, workedMs: 192000 });
    a.remainingMs = 4 * 60 * 1000 + 58000;
    E.startTask(a, now);
    var b = E.createTask("整理会议纪要", { roundSeconds: 900, expectedSeconds: 1500, workedMs: 120000 });
    b.remainingMs = 8 * 60 * 1000 + 20000;
    var c = E.createTask("学习英语单词", {
      roundSeconds: 1500,
      expectedSeconds: 1200,
      workedMs: 1320000,
      completed: true,
    });
    var d = E.createTask("预订机票", { roundSeconds: 300, expectedSeconds: 600 });
    state.tasks = [a, b, c, d];
    state.selectedId = a.id;
  }

  /* ------------------------------------------------------------
     铃声
     ------------------------------------------------------------ */
  function Ringer() {
    this.ctx = null;
    this.playing = false;
    this.loop = null;
    this.pattern = "classic";
  }

  Ringer.prototype.ensure = function () {
    try {
      if (!this.ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        this.ctx = new AC();
      }
      if (this.ctx.state === "suspended") this.ctx.resume().catch(function () {});
      return this.ctx;
    } catch (err) {
      return null;
    }
  };

  Ringer.prototype.tone = function (freq, offset, duration, type, volume) {
    var ctx = this.ensure();
    if (!ctx) return;
    try {
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      var start = ctx.currentTime + offset;
      osc.type = type || "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(volume || 0.26, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.05);
    } catch (err) {
      /* ignore */
    }
  };

  Ringer.prototype.schedule = function (pattern) {
    if (pattern === "bright") {
      this.tone(1046.5, 0, 0.11, "sine", 0.24);
      this.tone(1318.5, 0.14, 0.11, "sine", 0.24);
      this.tone(1568, 0.28, 0.16, "sine", 0.24);
    } else if (pattern === "low") {
      this.tone(392, 0, 0.32, "triangle", 0.3);
      this.tone(311, 0.38, 0.42, "triangle", 0.28);
    } else {
      this.tone(880, 0, 0.14, "sine", 0.28);
      this.tone(880, 0.24, 0.14, "sine", 0.28);
    }
  };

  Ringer.prototype.start = function (pattern) {
    this.stop();
    if (pattern === "silent") return;
    this.pattern = pattern;
    this.playing = true;
    this.ensure();
    var self = this;
    this.schedule(pattern);
    this.loop = setInterval(function () {
      if (self.playing) self.schedule(self.pattern);
    }, 2100);
  };

  Ringer.prototype.preview = function (pattern) {
    this.stop();
    if (pattern === "silent") return;
    this.pattern = pattern;
    this.ensure();
    this.schedule(pattern);
  };

  Ringer.prototype.stop = function () {
    this.playing = false;
    if (this.loop) {
      clearInterval(this.loop);
      this.loop = null;
    }
  };

  var ringer = new Ringer();

  /* ------------------------------------------------------------
     震动
     ------------------------------------------------------------ */
  function startVibration() {
    if (!state.settings.vibrate || !navigator.vibrate) return;
    var pattern = [0, 420, 200, 420, 200, 640];
    try {
      navigator.vibrate(pattern);
    } catch (err) {
      return;
    }
    stopVibrationTimer();
    vibTimer = setInterval(function () {
      try {
        navigator.vibrate(pattern);
      } catch (err) {
        /* ignore */
      }
    }, 2400);
  }

  function stopVibrationTimer() {
    if (vibTimer) {
      clearInterval(vibTimer);
      vibTimer = null;
    }
  }

  function stopVibration() {
    stopVibrationTimer();
    if (navigator.vibrate) {
      try {
        navigator.vibrate(0);
      } catch (err) {
        /* ignore */
      }
    }
  }

  /* ------------------------------------------------------------
     屏幕常亮
     ------------------------------------------------------------ */
  function syncWakeLock() {
    var need =
      state.settings.keepAwake &&
      document.visibilityState === "visible" &&
      state.tasks.some(function (t) {
        return t.running;
      });
    if (need && !wakeLock && !wakeLocking && "wakeLock" in navigator) {
      wakeLocking = true;
      navigator.wakeLock
        .request("screen")
        .then(function (lock) {
          wakeLock = lock;
          lock.addEventListener("release", function () {
            wakeLock = null;
          });
        })
        .catch(function () {})
        .then(function () {
          wakeLocking = false;
        });
    } else if (!need && wakeLock) {
      try {
        wakeLock.release();
      } catch (err) {
        /* ignore */
      }
      wakeLock = null;
    }
  }

  /* ------------------------------------------------------------
     通知
     ------------------------------------------------------------ */
  function notificationSupported() {
    return typeof Notification !== "undefined" && typeof navigator.serviceWorker !== "undefined";
  }

  function notifyFinished(task) {
    if (!state.settings.notify || !notificationSupported() || Notification.permission !== "granted") return;
    var options = {
      body: "倒计时结束，现在请完成任务：" + task.name,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: "myclock-" + task.id,
      renotify: true,
    };
    try {
      navigator.serviceWorker.ready
        .then(function (reg) {
          return reg.showNotification("⏰ 时间到！", options);
        })
        .catch(function () {});
    } catch (err) {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------
     顶部常驻条
     ------------------------------------------------------------ */
  function barState(task) {
    if (!task) return "";
    if (task.running) return "running";
    if (E.isEnded(task)) return "ended";
    if (task.remainingMs < task.roundSeconds * 1000) return "paused";
    return "";
  }

  function barSubText(task) {
    if (!task) return "添加任务开始计时";
    if (task.completed) return "已完成 · 实际 " + E.formatMs(task.workedMs);
    if (task.running) return "进行中 · 实际 " + E.formatMs(task.workedMs);
    if (E.isEnded(task)) return "本轮已结束 · 实际 " + E.formatMs(task.workedMs);
    if (task.remainingMs < task.roundSeconds * 1000) return "已暂停 · 点按继续";
    return "待开始 · 每轮 " + E.formatDuration(task.roundSeconds);
  }

  function renderBar() {
    var active = E.activeTask(state.tasks, state.selectedId);
    var timeText = active ? E.formatMs(active.remainingMs) : "00:00";
    var classes = ["topbar"];
    var cls = barState(active);
    if (cls) classes.push(cls);
    if (timeText.length > 5) classes.push("long");
    el.topbar.className = classes.join(" ");

    if (!active) {
      var anyTask = state.tasks.length > 0;
      el.barName.textContent = anyTask ? "全部完成 🎉" : "暂无任务";
      el.barSub.textContent = anyTask ? "添加新任务开始下一轮" : "添加任务开始计时";
      el.barTime.textContent = "00:00";
      el.barToggle.disabled = true;
      el.barReset.disabled = true;
      el.barProgress.style.width = "0%";
    } else {
      el.barName.textContent = active.name;
      el.barSub.textContent = barSubText(active);
      el.barTime.textContent = timeText;
      el.barToggle.disabled = false;
      el.barReset.disabled = false;
      el.barProgress.style.width = (E.elapsedRatio(active) * 100).toFixed(2) + "%";
      el.barToggle.setAttribute("aria-label", active.running ? "暂停" : "开始");
      el.barToggle.querySelector("use").setAttribute("href", active.running ? "#i-pause" : "#i-play");
    }
    document.title = active && active.running ? timeText + " · " + active.name : "我的时钟";
  }

  /* ------------------------------------------------------------
     任务卡片
     ------------------------------------------------------------ */
  function cardStatusText(t) {
    if (t.completed) return "已完成 · 实际 " + E.formatMs(t.workedMs);
    if (t.running) {
      return (
        "进行中 · 实际 " +
        E.formatMs(t.workedMs) +
        " · 预计 " +
        E.formatMs(t.expectedSeconds * 1000)
      );
    }
    if (E.isEnded(t)) return "本轮已结束 · 实际 " + E.formatMs(t.workedMs);
    if (t.remainingMs < t.roundSeconds * 1000) return "已暂停 · 实际 " + E.formatMs(t.workedMs);
    return "每轮 " + E.formatDuration(t.roundSeconds) + " · 预计 " + E.formatDuration(t.expectedSeconds);
  }

  function buildCard(task) {
    var card = document.createElement("article");
    card.className = "task-card";
    card.dataset.id = task.id;
    card.innerHTML =
      '<button class="card-info" type="button" aria-label="编辑任务">' +
      '<span class="card-top"><span class="card-name"></span><span class="card-time"></span></span>' +
      '<span class="card-status"></span>' +
      '<span class="card-progress"><i></i></span>' +
      "</button>" +
      '<div class="card-actions">' +
      '<button class="icon-btn ghost" type="button" data-act="reset" aria-label="重置本轮">' +
      icon("reset") +
      "</button>" +
      '<button class="icon-btn primary" type="button" data-act="toggle" aria-label="开始">' +
      icon("play") +
      "</button>" +
      "</div>";

    var refs = {
      card: card,
      name: card.querySelector(".card-name"),
      time: card.querySelector(".card-time"),
      status: card.querySelector(".card-status"),
      bar: card.querySelector(".card-progress i"),
      toggle: card.querySelector('[data-act="toggle"]'),
      reset: card.querySelector('[data-act="reset"]'),
    };
    cardRefs.set(task.id, refs);

    refs.toggle.addEventListener("click", function (event) {
      event.stopPropagation();
      var current = findTask(task.id);
      if (current) toggleTask(current);
    });
    refs.reset.addEventListener("click", function (event) {
      event.stopPropagation();
      var current = findTask(task.id);
      if (!current) return;
      E.resetTask(current);
      haptic(8);
      save();
      updateAll();
    });
    card.querySelector(".card-info").addEventListener("click", function () {
      openTaskSheet(task.id);
    });

    updateCard(task);
    return card;
  }

  function updateCard(task) {
    var refs = cardRefs.get(task.id);
    if (!refs) return;
    var ref = refs;
    var isEnded = E.isEnded(task);
    var isPaused =
      !task.running && !isEnded && task.remainingMs > 0 && task.remainingMs < task.roundSeconds * 1000;
    ref.card.classList.toggle("running", task.running);
    ref.card.classList.toggle("paused", isPaused);
    ref.card.classList.toggle("ended", isEnded);
    ref.card.classList.toggle("done", task.completed);
    ref.name.textContent = task.name;
    ref.name.title = task.name;
    var timeText = E.formatMs(task.remainingMs);
    ref.time.textContent = timeText;
    ref.time.classList.toggle("long", timeText.length > 5);
    ref.status.textContent = cardStatusText(task);
    ref.bar.style.width = (E.elapsedRatio(task) * 100).toFixed(2) + "%";
    ref.toggle.setAttribute("aria-label", task.running ? "暂停" : "开始");
    ref.toggle.querySelector("use").setAttribute("href", task.running ? "#i-pause" : "#i-play");
    ref.toggle.disabled = task.completed;
    ref.reset.disabled = task.completed;
  }

  function renderTasks() {
    el.taskList.innerHTML = "";
    cardRefs.clear();
    state.tasks.forEach(function (task) {
      el.taskList.appendChild(buildCard(task));
    });
    el.emptyState.hidden = state.tasks.length > 0;
    el.taskCount.textContent = state.tasks.length + " 项";
  }

  /* ------------------------------------------------------------
     计时页
     ------------------------------------------------------------ */
  function renderChips() {
    el.taskChips.innerHTML = "";
    if (!state.tasks.length) {
      var empty = document.createElement("span");
      empty.className = "chip-empty";
      empty.textContent = "还没有任务，先去清单添加";
      el.taskChips.appendChild(empty);
      return;
    }
    state.tasks.forEach(function (task) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip" + (task.id === state.selectedId ? " active" : "");
      chip.dataset.id = task.id;
      chip.setAttribute("role", "tab");
      chip.innerHTML = '<span class="chip-name">' + esc(task.name) + "</span>";
      chip.addEventListener("click", function () {
        selectTask(task.id);
      });
      el.taskChips.appendChild(chip);
    });
  }

  function updateTimerView() {
    var task = selectedTask();
    var ring = el.ring;
    if (!task) {
      el.timerDigits.textContent = "00:00";
      el.timerDigits.classList.remove("long");
      el.timerTask.textContent = "选择任务";
      el.timerStats.textContent = "预计 — · 实际 —";
      el.timerToggle.textContent = "开始";
      el.timerToggle.disabled = true;
      el.timerReset.disabled = true;
      el.ringFill.style.strokeDashoffset = String(RING_C);
      ring.className = "ring";
      el.timerRoundLabel.textContent = "每轮 10 分";
      return;
    }

    el.timerToggle.disabled = false;
    el.timerReset.disabled = false;
    el.timerDigits.textContent = E.formatMs(task.remainingMs);
    el.timerDigits.classList.toggle("long", el.timerDigits.textContent.length > 5);
    el.timerTask.textContent = task.name;
    el.timerStats.textContent =
      "预计 " + E.formatMs(task.expectedSeconds * 1000) + " · 实际 " + E.formatMs(task.workedMs);
    el.timerToggle.textContent = task.running
      ? "暂停"
      : task.remainingMs > 0 && task.remainingMs < task.roundSeconds * 1000
      ? "继续"
      : "开始";
    el.timerRoundLabel.textContent = "每轮 " + E.formatDuration(task.roundSeconds);

    var ringClass = "ring";
    if (task.completed) ringClass += " done";
    else if (task.running) ringClass += " running";
    else if (E.isEnded(task)) ringClass += " ended";
    else if (task.remainingMs < task.roundSeconds * 1000) ringClass += " paused";
    ring.className = ringClass;

    var ratio = E.remainingRatio(task);
    el.ringFill.style.strokeDasharray = String(RING_C);
    el.ringFill.style.strokeDashoffset = String(RING_C * (1 - ratio));

    var chips = el.taskChips.querySelectorAll(".chip");
    for (var i = 0; i < chips.length; i++) {
      chips[i].classList.toggle("active", chips[i].dataset.id === state.selectedId);
    }

    var quick = el.quickDurations.querySelectorAll("button[data-min]");
    for (var j = 0; j < quick.length; j++) {
      var mins = quick[j].dataset.min;
      quick[j].classList.toggle("active", Number(mins) * 60 === task.roundSeconds);
    }
  }

  /* ------------------------------------------------------------
     动作
     ------------------------------------------------------------ */
  function toggleTask(task) {
    if (!task) return;
    if (task.running) {
      E.pauseTask(task, Date.now());
      haptic(8);
      toast("已暂停");
    } else {
      if (task.roundSeconds <= 0) {
        toast("请先设置每轮时长");
        return;
      }
      E.startTask(task, Date.now());
      haptic(12);
      if (task.remainingMs === task.roundSeconds * 1000) toast("开始倒计时");
    }
    save();
    updateAll();
    syncWakeLock();
  }

  function addTask(name) {
    var clean = String(name || "").trim();
    if (!clean) return;
    var task = E.createTask(clean);
    state.tasks.unshift(task);
    state.selectedId = task.id;
    save();
    renderTasks();
    renderChips();
    updateAll();
    el.addInput.value = "";
    el.addInput.focus();
    toast("已添加任务");
    haptic(10);
  }

  function removeTask(id) {
    var idx = -1;
    for (var i = 0; i < state.tasks.length; i++) {
      if (state.tasks[i].id === id) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return;
    var removed = state.tasks.splice(idx, 1)[0];
    state.alarmQueue = state.alarmQueue.filter(function (x) {
      return x !== id;
    });
    if (state.selectedId === id) {
      state.selectedId = state.tasks.length
        ? (state.tasks[idx] || state.tasks[idx - 1] || state.tasks[0]).id
        : null;
    }
    save();
    renderTasks();
    renderChips();
    updateAll();
    toast("已删除「" + removed.name + "」");
    haptic(12);
  }

  function selectTask(id) {
    state.selectedId = id;
    var task = findTask(id);
    if (task && task.completed) {
      /* 已完成任务也可以查看，不强行开始 */
    }
    save();
    updateTimerView();
    updateAll();
  }

  function setView(name) {
    state.view = name;
    el.viewList.hidden = name !== "list";
    el.viewTimer.hidden = name !== "timer";
    el.viewSettings.hidden = name !== "settings";
    var tabs = document.querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].dataset.view === name;
      tabs[i].classList.toggle("active", on);
      if (on) tabs[i].setAttribute("aria-current", "page");
      else tabs[i].removeAttribute("aria-current");
    }
    window.scrollTo(0, 0);
  }

  /* ------------------------------------------------------------
     底部弹层
     ------------------------------------------------------------ */
  function openSheet(html, onMount) {
    el.sheetBody.innerHTML = html;
    el.sheet.hidden = false;
    el.sheetBackdrop.hidden = false;
    requestAnimationFrame(function () {
      el.sheet.classList.add("open");
    });
    var closers = el.sheet.querySelectorAll("[data-close]");
    for (var i = 0; i < closers.length; i++) {
      closers[i].addEventListener("click", closeSheet);
    }
    if (onMount) onMount();
  }

  function closeSheet() {
    if (el.sheet.hidden) return;
    el.sheet.classList.remove("open");
    el.sheetBackdrop.hidden = true;
    state.sheetTaskId = null;
    deleteConfirm = null;
    setTimeout(function () {
      // 若在动画期间又打开了新的弹层（例如完成后弹出统计），不要把它关掉
      if (el.sheet.classList.contains("open")) return;
      el.sheet.hidden = true;
      el.sheetBody.innerHTML = "";
    }, 240);
  }

  function openTaskSheet(id) {
    var task = findTask(id);
    if (!task) return;
    state.sheetTaskId = id;
    deleteConfirm = null;
    var expectedMinutes = Math.round(task.expectedSeconds / 60);
    openSheet(
      '<div class="sheet-head"><h2>任务详情</h2>' +
        '<button class="icon-btn ghost" type="button" data-close aria-label="关闭">' +
        icon("close") +
        "</button></div>" +
        '<div class="field"><label class="field-label" for="editName">任务名称</label>' +
        '<input id="editName" maxlength="40" enterkeyhint="done"></div>' +
        '<div class="field-row"><span class="field-label">每轮倒计时</span>' +
        '<div class="stepper"><button type="button" data-dur="-60" aria-label="减少一分钟">−</button>' +
        '<output id="editDur"></output>' +
        '<button type="button" data-dur="60" aria-label="增加一分钟">＋</button></div></div>' +
        '<div class="field-row"><span class="field-label">预计完成</span>' +
        '<div class="mini-input"><input id="editExpected" type="number" inputmode="numeric" min="0" max="600" step="5">' +
        "<span>分钟</span></div></div>" +
        '<div class="sheet-stats">' +
        '<div class="stat"><div class="stat-label">实际用时</div><div class="stat-value" id="editWorked"></div></div>' +
        '<div class="stat"><div class="stat-label">状态</div><div class="stat-value" id="editState"></div></div>' +
        "</div>" +
        '<div class="sheet-actions">' +
        '<button class="btn primary span-2" type="button" data-act="toggle"></button>' +
        '<button class="btn ghost" type="button" data-act="reset">重置</button>' +
        '<button class="btn success" type="button" data-act="complete">完成</button>' +
        '<button class="btn danger span-2" type="button" data-act="delete">删除任务</button>' +
        "</div>",
      function mount() {
        var nameInput = el.sheet.querySelector("#editName");
        var expectedInput = el.sheet.querySelector("#editExpected");
        nameInput.value = task.name;
        expectedInput.value = String(expectedMinutes);

        nameInput.addEventListener("change", function () {
          var current = findTask(id);
          if (!current) return;
          E.renameTask(current, nameInput.value);
          nameInput.value = current.name;
          save();
          renderTasks();
          renderChips();
          updateAll();
        });
        nameInput.addEventListener("keydown", function (event) {
          if (event.key === "Enter") nameInput.blur();
        });
        expectedInput.addEventListener("change", function () {
          var current = findTask(id);
          if (!current) return;
          var mins = Math.max(0, Math.min(600, Math.round(Number(expectedInput.value) || 0)));
          expectedInput.value = String(mins);
          E.setExpectedSeconds(current, mins * 60);
          save();
          updateAll();
          updateSheetLive();
        });

        var durButtons = el.sheet.querySelectorAll("[data-dur]");
        for (var i = 0; i < durButtons.length; i++) {
          durButtons[i].addEventListener("click", function () {
            var current = findTask(id);
            if (!current || current.running) return;
            var step = Number(this.dataset.dur);
            E.setRoundSeconds(current, Math.max(0, Math.min(359999, current.roundSeconds + step)));
            haptic(6);
            save();
            renderTasks();
            renderChips();
            updateAll();
            updateSheetLive();
          });
        }

        el.sheet.querySelector('[data-act="toggle"]').addEventListener("click", function () {
          var current = findTask(id);
          if (!current) return;
          toggleTask(current);
          updateSheetLive();
        });
        el.sheet.querySelector('[data-act="reset"]').addEventListener("click", function () {
          var current = findTask(id);
          if (!current) return;
          E.resetTask(current);
          haptic(8);
          save();
          renderTasks();
          updateAll();
          updateSheetLive();
          toast("已重置本轮");
        });
        el.sheet.querySelector('[data-act="complete"]').addEventListener("click", function () {
          var current = findTask(id);
          if (!current) return;
          E.markComplete(current, true, Date.now());
          haptic(16);
          save();
          closeSheet();
          renderTasks();
          renderChips();
          updateAll();
          openDoneSheet(current);
        });
        el.sheet.querySelector('[data-act="delete"]').addEventListener("click", function () {
          var btn = this;
          if (!deleteConfirm) {
            deleteConfirm = { id: id, timer: null };
            btn.textContent = "再点一次删除";
            deleteConfirm.timer = setTimeout(function () {
              if (deleteConfirm && deleteConfirm.id === id) {
                deleteConfirm = null;
                btn.textContent = "删除任务";
              }
            }, 2600);
          } else {
            clearTimeout(deleteConfirm.timer);
            deleteConfirm = null;
            closeSheet();
            removeTask(id);
          }
        });

        updateSheetLive();
      }
    );
  }

  function sheetStateText(task) {
    if (task.completed) return "已完成";
    if (task.running) return "计时中";
    if (E.isEnded(task)) return "已结束";
    if (task.remainingMs < task.roundSeconds * 1000) return "已暂停";
    return "待开始";
  }

  function updateSheetLive() {
    if (!state.sheetTaskId) return;
    var task = findTask(state.sheetTaskId);
    if (!task || el.sheet.hidden) return;
    var dur = el.sheet.querySelector("#editDur");
    var worked = el.sheet.querySelector("#editWorked");
    var stateLabel = el.sheet.querySelector("#editState");
    var toggle = el.sheet.querySelector('[data-act="toggle"]');
    if (!dur || !worked || !stateLabel || !toggle) return;
    dur.textContent = E.formatMs(task.roundSeconds * 1000);
    worked.textContent = E.formatMs(task.workedMs);
    stateLabel.textContent = sheetStateText(task);
    toggle.textContent = task.running ? "暂停" : "开始";

    var durButtons = el.sheet.querySelectorAll("[data-dur]");
    for (var i = 0; i < durButtons.length; i++) durButtons[i].disabled = task.running;
    var expectedInput = el.sheet.querySelector("#editExpected");
    if (expectedInput) expectedInput.disabled = task.running;
  }

  function openDoneSheet(task) {
    var stats = E.completionStats(task);
    openSheet(
      '<div class="sheet-head"><h2>任务完成</h2>' +
        '<button class="icon-btn ghost" type="button" data-close aria-label="关闭">' +
        icon("close") +
        "</button></div>" +
        '<div class="done-hero"><div class="done-badge">✓</div>' +
        '<h2>完成！</h2><p class="row-sub">' +
        esc(task.name) +
        "</p></div>" +
        '<div class="sheet-stats">' +
        '<div class="stat"><div class="stat-label">本轮倒计时</div><div class="stat-value">' +
        E.formatMs(task.roundSeconds * 1000) +
        "</div></div>" +
        '<div class="stat"><div class="stat-label">预计完成</div><div class="stat-value">' +
        E.formatMs(stats.expectedMs) +
        "</div></div>" +
        '<div class="stat"><div class="stat-label">实际用时</div><div class="stat-value">' +
        E.formatMs(stats.actualMs) +
        "</div></div>" +
        '<div class="stat"><div class="stat-label">完成状态</div><div class="stat-value">' +
        (stats.tone === "good" ? "提前完成" : "超出预计") +
        "</div></div>" +
        "</div>" +
        '<div class="done-remarks ' +
        stats.tone +
        '">' +
        esc(stats.remark) +
        "</div>" +
        '<button class="btn primary wide" type="button" data-close>知道了</button>'
    );
  }

  /* ------------------------------------------------------------
     闹钟
     ------------------------------------------------------------ */
  function showAlarm(task) {
    state.alarmTaskId = task.id;
    el.alarmTask.textContent = task.name;
    el.alarm.hidden = false;
    ringer.start(state.settings.sound);
    startVibration();
    document.body.classList.add("alarm-open");
    try {
      el.alarmOk.focus();
    } catch (err) {
      /* ignore */
    }
  }

  function nextAlarm() {
    while (state.alarmQueue.length) {
      var id = state.alarmQueue.shift();
      var task = findTask(id);
      if (task) {
        showAlarm(task);
        return;
      }
    }
    state.alarmTaskId = null;
    el.alarm.hidden = true;
    document.body.classList.remove("alarm-open");
  }

  function dismissAlarm() {
    ringer.stop();
    stopVibration();
    document.body.classList.remove("alarm-open");
    el.alarm.hidden = true;
    var task = state.alarmTaskId ? findTask(state.alarmTaskId) : null;
    state.alarmTaskId = null;
    if (task) {
      state.selectedId = task.id;
      save();
      updateAll();
      setView("timer");
    }
    if (state.alarmQueue.length) setTimeout(nextAlarm, 260);
  }

  function onFinished(finished) {
    finished.forEach(function (task) {
      notifyFinished(task);
      state.alarmQueue.push(task.id);
    });
    if (!state.alarmTaskId) nextAlarm();
  }

  /* ------------------------------------------------------------
     设置
     ------------------------------------------------------------ */
  function applySettingsUI() {
    var sound = state.settings.sound || "classic";
    var buttons = el.soundSeg.querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].classList.toggle("active", buttons[i].dataset.sound === sound);
      buttons[i].setAttribute("aria-checked", buttons[i].dataset.sound === sound ? "true" : "false");
    }
    el.vibrateToggle.checked = !!state.settings.vibrate;
    el.keepAwakeToggle.checked = !!state.settings.keepAwake;

    if (!notificationSupported()) {
      el.notifyToggle.checked = false;
      el.notifyToggle.disabled = true;
      el.notifySub.textContent = "当前环境不支持系统通知";
    } else if (Notification.permission === "granted") {
      el.notifyToggle.checked = !!state.settings.notify;
      el.notifySub.textContent = "时间到时在通知栏提示";
    } else if (Notification.permission === "denied") {
      el.notifyToggle.checked = false;
      el.notifyToggle.disabled = true;
      el.notifySub.textContent = "通知权限被拒绝，可在系统设置中开启";
      state.settings.notify = false;
    } else {
      el.notifyToggle.checked = false;
      el.notifySub.textContent = "开启后会在通知栏提示（需授权）";
    }
  }

  /* ------------------------------------------------------------
     更新循环
     ------------------------------------------------------------ */
  function updateAll() {
    renderBar();
    state.tasks.forEach(updateCard);
    updateTimerView();
    if (state.sheetTaskId) updateSheetLive();
  }

  function tick() {
    var now = Date.now();
    var finished = E.tickTasks(state.tasks, now);
    updateAll();
    if (finished.length) {
      onFinished(finished);
      save();
    }
    if (state.tasks.some(function (t) {
      return t.running;
    })) {
      saveSoon();
    }
    syncWakeLock();
  }

  /* ------------------------------------------------------------
     初始化
     ------------------------------------------------------------ */
  function cacheElements() {
    el.topbar = $("#topbar");
    el.barMeta = $("#barMeta");
    el.barName = $("#barName");
    el.barSub = $("#barSub");
    el.barTime = $("#barTime");
    el.barToggle = $("#barToggle");
    el.barReset = $("#barReset");
    el.barDot = $("#barDot");
    el.barProgress = $("#barProgress");
    el.viewList = $("#view-list");
    el.viewTimer = $("#view-timer");
    el.viewSettings = $("#view-settings");
    el.taskList = $("#taskList");
    el.emptyState = $("#emptyState");
    el.taskCount = $("#taskCount");
    el.addForm = $("#addForm");
    el.addInput = $("#addInput");
    el.taskChips = $("#taskChips");
    el.ring = $("#ring");
    el.ringFill = $("#ringFill");
    el.timerDigits = $("#timerDigits");
    el.timerTask = $("#timerTask");
    el.timerStats = $("#timerStats");
    el.timerRoundLabel = $("#timerRoundLabel");
    el.timerToggle = $("#timerToggle");
    el.timerReset = $("#timerReset");
    el.quickDurations = $("#quickDurations");
    el.soundSeg = $("#soundSeg");
    el.previewSound = $("#previewSound");
    el.vibrateToggle = $("#vibrateToggle");
    el.keepAwakeToggle = $("#keepAwakeToggle");
    el.notifyToggle = $("#notifyToggle");
    el.notifySub = $("#notifySub");
    el.installRow = $("#installRow");
    el.sheet = $("#sheet");
    el.sheetBody = $("#sheetBody");
    el.sheetBackdrop = $("#sheetBackdrop");
    el.alarm = $("#alarm");
    el.alarmTask = $("#alarmTask");
    el.alarmOk = $("#alarmOk");
    el.toast = $("#toast");
  }

  function bindEvents() {
    el.addForm.addEventListener("submit", function (event) {
      event.preventDefault();
      addTask(el.addInput.value);
    });

    el.barMeta.addEventListener("click", function () {
      if (!state.tasks.length) {
        setView("list");
        el.addInput.focus();
        return;
      }
      var active = E.activeTask(state.tasks, state.selectedId);
      if (active) state.selectedId = active.id;
      setView("timer");
      updateAll();
    });

    el.barToggle.addEventListener("click", function () {
      var active = E.activeTask(state.tasks, state.selectedId);
      if (active) toggleTask(active);
    });

    el.barReset.addEventListener("click", function () {
      var active = E.activeTask(state.tasks, state.selectedId);
      if (!active) return;
      E.resetTask(active);
      haptic(8);
      save();
      updateAll();
      toast("已重置本轮");
    });

    el.timerToggle.addEventListener("click", function () {
      toggleTask(selectedTask());
    });

    el.timerReset.addEventListener("click", function () {
      var task = selectedTask();
      if (!task) return;
      E.resetTask(task);
      haptic(8);
      save();
      updateAll();
      toast("已重置本轮");
    });

    el.timerRoundLabel.addEventListener("click", function () {
      var task = selectedTask();
      if (!task) {
        toast("先添加任务");
        return;
      }
      openTaskSheet(task.id);
    });

    el.quickDurations.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-min]");
      if (!btn) return;
      var task = selectedTask();
      if (!task) {
        toast("先添加任务");
        return;
      }
      if (task.running) {
        toast("计时中不能改时长，请先暂停");
        return;
      }
      E.setRoundSeconds(task, Number(btn.dataset.min) * 60);
      haptic(8);
      save();
      renderTasks();
      updateAll();
      toast("每轮 " + btn.dataset.min + " 分钟");
    });

    var tabs = document.querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener("click", function () {
        setView(this.dataset.view);
        if (this.dataset.view === "timer") updateTimerView();
      });
    }

    el.soundSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-sound]");
      if (!btn) return;
      state.settings.sound = btn.dataset.sound;
      save();
      applySettingsUI();
      haptic(6);
      if (btn.dataset.sound !== "silent") ringer.preview(state.settings.sound);
    });

    el.previewSound.addEventListener("click", function () {
      if (state.settings.sound === "silent") {
        toast("当前是静音提醒");
        return;
      }
      ringer.preview(state.settings.sound);
    });

    el.vibrateToggle.addEventListener("change", function () {
      state.settings.vibrate = el.vibrateToggle.checked;
      save();
      haptic(14);
    });

    el.keepAwakeToggle.addEventListener("change", function () {
      state.settings.keepAwake = el.keepAwakeToggle.checked;
      save();
      syncWakeLock();
    });

    el.notifyToggle.addEventListener("change", function () {
      if (!notificationSupported()) return;
      if (!el.notifyToggle.checked) {
        state.settings.notify = false;
        save();
        applySettingsUI();
        return;
      }
      Notification.requestPermission()
        .then(function (permission) {
          state.settings.notify = permission === "granted";
          save();
          applySettingsUI();
          if (permission !== "granted") toast("未获得通知权限");
        })
        .catch(function () {
          state.settings.notify = false;
          save();
          applySettingsUI();
        });
    });

    el.installRow.addEventListener("click", function () {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      deferredPrompt.userChoice.finally(function () {
        deferredPrompt = null;
        el.installRow.hidden = true;
      });
    });

    el.sheetBackdrop.addEventListener("click", closeSheet);
    el.alarmOk.addEventListener("click", dismissAlarm);

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        if (!el.sheet.hidden) closeSheet();
        else if (!el.alarm.hidden) dismissAlarm();
      }
    });

    document.addEventListener(
      "pointerdown",
      function () {
        ringer.ensure();
      },
      { once: true }
    );

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") {
        tick();
        syncWakeLock();
      } else {
        save();
      }
    });

    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", save);
    window.addEventListener("resize", updateAll);

    window.addEventListener("beforeinstallprompt", function (event) {
      event.preventDefault();
      deferredPrompt = event;
      el.installRow.hidden = false;
    });
    window.addEventListener("appinstalled", function () {
      deferredPrompt = null;
      el.installRow.hidden = true;
      toast("已安装到桌面");
    });
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    var http = location.protocol === "http:" || location.protocol === "https:";
    if (!http) return;
    navigator.serviceWorker.register("sw.js").catch(function () {});
  }

  function init() {
    cacheElements();
    if (DEMO) {
      seedDemo();
    } else if (!load()) {
      /* 首次打开：空清单 */
    }
    if (state.selectedId && !findTask(state.selectedId)) state.selectedId = null;
    if (!state.selectedId && state.tasks.length) state.selectedId = state.tasks[0].id;

    renderTasks();
    renderChips();
    applySettingsUI();
    bindEvents();
    el.ringFill.style.strokeDasharray = String(RING_C);
    el.ringFill.style.strokeDashoffset = String(RING_C);
    updateAll();
    setView("list");
    var hashView = String(location.hash || "").replace("#", "");
    if (hashView === "timer" || hashView === "settings" || hashView === "list") {
      setView(hashView);
    }
    tick();
    tickTimer = setInterval(tick, 200);
    syncWakeLock();
    registerServiceWorker();
  }

  /* 调试 / 自动化测试入口 */
  window.__clock = {
    state: state,
    engine: E,
    setView: setView,
    selectTask: selectTask,
    openTaskSheet: openTaskSheet,
    openDoneSheet: openDoneSheet,
    dismissAlarm: dismissAlarm,
    previewAlarm: function (name) {
      state.alarmTaskId = "preview";
      el.alarmTask.textContent = name || "写周报";
      el.alarm.hidden = false;
      ringer.start(state.settings.sound);
      startVibration();
    },
    toggleTask: toggleTask,
    addTask: addTask,
    tick: tick,
  };

  /* Android 返回键桥接 */
  window.__androidBack = function () {
    if (!el.sheet.hidden) {
      closeSheet();
      return true;
    }
    if (!el.alarm.hidden) return true;
    if (state.view !== "list") {
      setView("list");
      return true;
    }
    return false;
  };
  window.__onAndroidPause = function () {
    save();
  };
  window.__onAndroidResume = function () {
    tick();
    syncWakeLock();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
