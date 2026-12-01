/*!
 * 我的时钟 · 移动版计时引擎
 * 纯逻辑、无 DOM 依赖：浏览器里挂到 window.ClockEngine，Node 里可直接 require。
 * 与桌面版 app/task.py 的语义保持一致：
 *  - 每轮倒计时（roundSeconds）与任务预计完成总时长（expectedSeconds）相互独立；
 *  - 实际用时 workedMs 只在倒计时真实流逝时累加，暂停/重置都不清零；
 *  - 一轮结束只触发一次 finished；可跨多轮累计。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ClockEngine = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var DEFAULT_ROUND_SECONDS = 600; // 10 分钟
  var DEFAULT_EXPECTED_SECONDS = 1200; // 20 分钟

  function uid() {
    var c = typeof crypto !== "undefined" && crypto.randomUUID ? crypto : null;
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      var bytes = new Uint8Array(6);
      crypto.getRandomValues(bytes);
      var out = "";
      for (var i = 0; i < bytes.length; i++) {
        out += bytes[i].toString(16).padStart(2, "0");
      }
      return out;
    }
    return Math.random().toString(36).slice(2, 10);
  }

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function integer(value, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.round(n);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /** 毫秒 -> MM:SS（不足 1 小时）或 HH:MM:SS。 */
  function formatMs(ms) {
    var total = Math.floor(Math.max(0, Number(ms) || 0) / 1000);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    return h ? pad2(h) + ":" + pad2(m) + ":" + pad2(s) : pad2(m) + ":" + pad2(s);
  }

  /** 秒 -> 中文时长，例如 “10 分钟”“1 小时 20 分”“30 秒”。 */
  function formatDuration(seconds) {
    var total = Math.max(0, Math.round(Number(seconds) || 0));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var parts = [];
    if (h) parts.push(h + " 小时");
    if (m) parts.push(m + " 分");
    if (s || parts.length === 0) parts.push(s + " 秒");
    return parts.join(" ");
  }

  /** 新建任务（默认每轮 10 分钟、预计 20 分钟）。 */
  function createTask(name, options) {
    options = options || {};
    var roundSeconds = clamp(
      integer(
        options.roundSeconds != null ? options.roundSeconds : options.round_seconds,
        DEFAULT_ROUND_SECONDS
      ),
      0,
      359999
    );
    var remainingMs =
      options.remainingMs != null
        ? clamp(integer(options.remainingMs, roundSeconds * 1000), 0, 359999000)
        : roundSeconds * 1000;
    return {
      id: options.id ? String(options.id) : uid(),
      name: String(name == null ? "" : name).trim() || "未命名任务",
      roundSeconds: roundSeconds,
      remainingMs: remainingMs,
      expectedSeconds: clamp(
        integer(
          options.expectedSeconds != null
            ? options.expectedSeconds
            : options.expected_seconds,
          DEFAULT_EXPECTED_SECONDS
        ),
        0,
        359999
      ),
      completed: !!options.completed,
      workedMs: Math.max(0, integer(options.workedMs != null ? options.workedMs : options.worked_ms, 0)),
      running: false,
      endAt: 0,
    };
  }

  /** 开始（或继续）倒计时。归零后开始视为开启新一轮。 */
  function startTask(task, now) {
    if (!task) return false;
    if (task.completed) task.completed = false;
    if (task.running) return true;
    if (task.remainingMs <= 0) task.remainingMs = task.roundSeconds * 1000;
    if (task.remainingMs <= 0) return false;
    task.endAt = now + task.remainingMs;
    task.running = true;
    return true;
  }

  /** 暂停：把剩余时间落定，停止累加。 */
  function pauseTask(task, now) {
    if (!task) return;
    if (task.running) {
      task.remainingMs = Math.max(0, Math.round(task.endAt - now));
      task.endAt = 0;
    }
    task.running = false;
  }

  /** 重置当前轮：剩余回到完整一轮，实际用时保留（与桌面版一致）。 */
  function resetTask(task) {
    if (!task) return;
    task.running = false;
    task.endAt = 0;
    task.remainingMs = task.roundSeconds * 1000;
  }

  /** 修改每轮时长并重置本轮（运行中的话先暂停）。 */
  function setRoundSeconds(task, seconds) {
    if (!task) return;
    task.running = false;
    task.endAt = 0;
    task.roundSeconds = clamp(integer(seconds, 0), 0, 359999);
    task.remainingMs = task.roundSeconds * 1000;
  }

  function setExpectedSeconds(task, seconds) {
    if (!task) return;
    task.expectedSeconds = clamp(integer(seconds, 0), 0, 359999);
  }

  function renameTask(task, name) {
    if (!task) return;
    var next = String(name == null ? "" : name).trim();
    if (next) task.name = next;
  }

  /** 标记完成/恢复；完成时暂停正在跑的倒计时。 */
  function markComplete(task, completed, now) {
    if (!task) return;
    task.completed = !!completed;
    if (task.completed && task.running) pauseTask(task, now);
  }

  /** 剩余时间占一整轮的比例（0~1）。 */
  function remainingRatio(task) {
    if (!task || task.roundSeconds <= 0) return 0;
    return clamp(task.remainingMs / (task.roundSeconds * 1000), 0, 1);
  }

  /** 已流逝比例（0~1），用于进度条。 */
  function elapsedRatio(task) {
    return 1 - remainingRatio(task);
  }

  function isEnded(task) {
    return !!task && task.roundSeconds > 0 && task.remainingMs <= 0;
  }

  /**
   * 心跳：推进所有运行中的任务（按 endAt 计算，不受定时器抖动影响）。
   * 返回本刻归零的任务列表。
   */
  function tickTasks(tasks, now) {
    var finished = [];
    for (var i = 0; i < tasks.length; i++) {
      var task = tasks[i];
      if (!task.running) continue;
      var remaining = Math.max(0, Math.round(task.endAt - now));
      var delta = task.remainingMs - remaining;
      if (delta > 0) task.workedMs += delta;
      if (remaining <= 0) {
        task.remainingMs = 0;
        task.running = false;
        task.endAt = 0;
        finished.push(task);
      } else {
        task.remainingMs = remaining;
      }
    }
    return finished;
  }

  /**
   * 页面重新载入时恢复：运行中的任务按 endAt 补齐，已过期的静默结束（不弹闹钟）。
   * 返回过期任务列表。
   */
  function resumeTasks(tasks, now) {
    var expired = [];
    for (var i = 0; i < tasks.length; i++) {
      var task = tasks[i];
      if (!task.running) continue;
      var remaining = Math.max(0, Math.round(task.endAt - now));
      var delta = task.remainingMs - remaining;
      if (delta > 0) task.workedMs += delta;
      if (remaining <= 0) {
        task.remainingMs = 0;
        task.running = false;
        task.endAt = 0;
        expired.push(task);
      } else {
        task.remainingMs = remaining;
      }
    }
    return expired;
  }

  /**
   * 顶部条/小窗要展示的任务：
   * 1) 正在运行且剩余最少；2) 当前选中的未完成任务；3) 第一个未完成任务。
   */
  function activeTask(tasks, selectedId) {
    var running = null;
    for (var i = 0; i < tasks.length; i++) {
      var t = tasks[i];
      if (t.running && (!running || t.remainingMs < running.remainingMs)) running = t;
    }
    if (running) return running;
    if (selectedId) {
      for (var j = 0; j < tasks.length; j++) {
        if (tasks[j].id === selectedId && !tasks[j].completed) return tasks[j];
      }
    }
    for (var k = 0; k < tasks.length; k++) {
      if (!tasks[k].completed) return tasks[k];
    }
    return null;
  }

  /** 完成对比：预计 vs 实际，给出鼓励语与语气。 */
  function completionStats(task) {
    var expectedMs = Math.max(0, task.expectedSeconds * 1000);
    var actualMs = Math.max(0, task.workedMs);
    var diff = actualMs - expectedMs;
    if (expectedMs <= 0) {
      return {
        expectedMs: expectedMs,
        actualMs: actualMs,
        diffMs: diff,
        tone: "good",
        remark: "实际用时 " + formatMs(actualMs) + "，辛苦了！",
      };
    }
    if (diff <= 0) {
      return {
        expectedMs: expectedMs,
        actualMs: actualMs,
        diffMs: diff,
        tone: "good",
        remark:
          "在预计时间内完成（比预计少 " +
          formatMs(-diff) +
          "），效率很高，继续保持！",
      };
    }
    return {
      expectedMs: expectedMs,
      actualMs: actualMs,
      diffMs: diff,
      tone: "warn",
      remark:
        "超出预计 " +
        formatMs(diff) +
        "，注意时间分配，下次做得更快一点！",
    };
  }

  /** 序列化：保留运行状态，重新打开 App 后可以继续真实计时。 */
  function serializeTasks(tasks) {
    return tasks.map(function (t) {
      return {
        id: t.id,
        name: t.name,
        roundSeconds: t.roundSeconds,
        expectedSeconds: t.expectedSeconds,
        completed: t.completed,
        workedMs: t.workedMs,
        remainingMs: t.remainingMs,
        running: t.running,
        endAt: t.endAt,
      };
    });
  }

  function deserializeTasks(list, now) {
    if (!Array.isArray(list)) return [];
    return list.map(function (raw) {
      if (!raw || typeof raw !== "object") return null;
      var task = createTask(raw.name, {
        id: raw.id,
        roundSeconds: raw.roundSeconds != null ? raw.roundSeconds : raw.round_seconds,
        expectedSeconds:
          raw.expectedSeconds != null ? raw.expectedSeconds : raw.expected_seconds,
        remainingMs:
          raw.remainingMs != null
            ? raw.remainingMs
            : (raw.roundSeconds != null ? raw.roundSeconds : raw.round_seconds || 0) * 1000,
        completed: raw.completed,
        workedMs: raw.workedMs != null ? raw.workedMs : raw.worked_ms,
      });
      if (raw.running && raw.endAt > 0 && raw.remainingMs > 0) {
        task.running = true;
        task.endAt = raw.endAt;
        task.remainingMs = Math.max(0, raw.remainingMs);
      }
      return task;
    }).filter(Boolean);
  }

  return {
    DEFAULT_ROUND_SECONDS: DEFAULT_ROUND_SECONDS,
    DEFAULT_EXPECTED_SECONDS: DEFAULT_EXPECTED_SECONDS,
    uid: uid,
    formatMs: formatMs,
    formatDuration: formatDuration,
    createTask: createTask,
    startTask: startTask,
    pauseTask: pauseTask,
    resetTask: resetTask,
    setRoundSeconds: setRoundSeconds,
    setExpectedSeconds: setExpectedSeconds,
    renameTask: renameTask,
    markComplete: markComplete,
    remainingRatio: remainingRatio,
    elapsedRatio: elapsedRatio,
    isEnded: isEnded,
    tickTasks: tickTasks,
    resumeTasks: resumeTasks,
    activeTask: activeTask,
    completionStats: completionStats,
    serializeTasks: serializeTasks,
    deserializeTasks: deserializeTasks,
  };
});
