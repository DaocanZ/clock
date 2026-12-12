/* 我的时钟 · Android 移动版 UI 逻辑（无框架，离线可用） */
(function () {
  "use strict";

  var E = window.ClockEngine;
  var STORAGE_KEY = "myclock.android.v1";
  var DEFAULT_SETTINGS = {
    alertMode: "both",
    sound: "classic",
    volume: 70,
    ringDuration: 0,
    vibratePattern: "normal",
    topNameSize: 14,
    topAutoShrink: true,
    topMinSize: 10,
    topMaxLines: 3,
    topTimeSize: 24,
    topLayout: "stacked",
    topFont: "system",
    topTimeFont: "mono",
    topWeight: "bold",
    topAlign: "left",
    topLineHeight: 1.3,
    topLetterSpacing: 0.01,
    topNameColorOn: false,
    topNameColor: "#111827",
    topTimeColorOn: false,
    topTimeColor: "#2f6bdf",
    topButtonSize: 34,
    topShowReset: true,
    overlayEnabled: true,
    overlayNameSize: 14,
    overlayTimeSize: 24,
    overlayButtonSize: 34,
    overlayShowName: true,
    overlayShowReset: true,
    overlayShowDismiss: true,
    overlayTouchThrough: false,
    overlayTopOffset: 0,
    overlayWidth: "full",
    overlayRadius: 14,
    overlayPadTop: 10,
    overlayPadBottom: 10,
    overlayPadSide: 14,
    overlayRowGap: 6,
    overlayFont: "system",
    overlayTimeFont: "mono",
    overlayWeight: "bold",
    overlayAlign: "left",
    overlayLineHeight: 1.3,
    overlayLetterSpacing: 0.01,
    overlayNameColorOn: false,
    overlayNameColor: "#f2f6ff",
    overlayTimeColorOn: false,
    overlayTimeColor: "#2f6bdf",
    accentColor: "#2f6bdf",
    overlayBgColor: "#1b2430",
    overlayOpacity: 82,
    showSubtitle: true,
    showProgress: true,
    timerNameSize: 16,
    timerDigitsSize: 56,
    showRing: true,
    alarmNameSize: 19,
    showDoneStats: true,
    keepAwake: true,
    notify: false,
    theme: "system",
  };
  var SOUND_LABEL = { classic: "经典", bright: "清脆", low: "低沉", custom: "自定义" };
  var ALERT_NOTE = {
    sound: "只播放铃声，不震动；要同时震动请选「铃声+震动」。",
    vibrate: "只震动，不播放铃声。",
    both: "时间到时同时播放铃声并震动。",
    silent: "只弹出提醒，不响铃也不震动。",
  };
  var FONT_STACKS = {
    system: 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans SC", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
    serif: 'Georgia, "Times New Roman", "Noto Serif SC", serif',
  };
  var FONT_WEIGHTS = { normal: 400, medium: 600, bold: 700 };
  var VIBRATION_PATTERNS = {
    light: { pattern: [0, 160, 120, 160], interval: 1900 },
    normal: { pattern: [0, 420, 200, 420, 200, 640], interval: 2400 },
    strong: { pattern: [0, 700, 150, 700, 150, 700, 150, 900], interval: 3100 },
  };
  var params = new URLSearchParams(location.search);
  var DEMO = params.get("demo") === "1";
  var RING_R = 88;
  var RING_C = 2 * Math.PI * RING_R;
  var MEDIA_DB = "myclock-media";
  var MEDIA_STORE = "sounds";

  var state = {
    tasks: [],
    selectedId: null,
    settings: normalizeSettings(null),
    view: "list",
    sheetTaskId: null,
    alarmTaskId: null,
    alarmQueue: [],
    customSound: null,
    lastAlert: null,
    installed: false,
  };

  var el = {};
  var cardRefs = new Map();
  var tickTimer = null;
  var saveTimer = null;
  var toastTimer = null;
  var vibTimer = null;
  var ringTimer = null;
  var wakeLock = null;
  var wakeLocking = false;
  var deferredPrompt = null;
  var deleteConfirm = null;
  var fitKeys = { bar: "", timer: "" };
  var lastNativePayload = "";
  var nativePermissionAsked = false;
  var overlayPermissionRequested = false;
  var booted = false;

  /* ------------------------------------------------------------
     工具
     ------------------------------------------------------------ */
  function $(sel) {
    return document.querySelector(sel);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalizeHex(value, fallback) {
    var text = String(value == null ? "" : value).trim();
    if (/^#[0-9a-fA-F]{6}$/.test(text)) return text.toLowerCase();
    if (/^[0-9a-fA-F]{6}$/.test(text)) return "#" + text.toLowerCase();
    return fallback;
  }

  function hexToRgb(hex) {
    var value = normalizeHex(hex, "#000000").slice(1);
    return {
      r: parseInt(value.slice(0, 2), 16),
      g: parseInt(value.slice(2, 4), 16),
      b: parseInt(value.slice(4, 6), 16),
    };
  }

  function mixHex(a, b, t) {
    var ca = hexToRgb(a);
    var cb = hexToRgb(b);
    function channel(x, y) {
      return Math.round(x * (1 - t) + y * t)
        .toString(16)
        .padStart(2, "0");
    }
    return "#" + channel(ca.r, cb.r) + channel(ca.g, cb.g) + channel(ca.b, cb.b);
  }

  function isDarkTheme() {
    var mode = state.settings.theme;
    if (mode === "dark") return true;
    if (mode === "light") return false;
    return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function applyAccent(hex) {
    var root = document.documentElement;
    var dark = isDarkTheme();
    root.style.setProperty("--accent", hex);
    root.style.setProperty("--accent-2", mixHex(hex, "#ffffff", 0.18));
    root.style.setProperty("--accent-weak", mixHex(hex, dark ? "#101a2b" : "#ffffff", dark ? 0.78 : 0.88));
  }

  function esc(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function icon(name, cls) {
    return '<svg class="icon' + (cls ? " " + cls : "") + '"><use href="#i-' + name + '"></use></svg>';
  }

  function normalizeSettings(raw) {
    raw = raw || {};
    var s = {};
    Object.keys(DEFAULT_SETTINGS).forEach(function (key) {
      s[key] = DEFAULT_SETTINGS[key];
    });
    Object.keys(raw).forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) s[key] = raw[key];
    });

    // 旧版本只有 sound + vibrate 开关，迁移到三种提醒方式
    if (raw.alertMode == null) {
      if (raw.sound === "silent") s.alertMode = "vibrate";
      else if (raw.vibrate === false) s.alertMode = "sound";
      else s.alertMode = "both";
    }
    if (s.sound === "silent") {
      s.sound = "classic";
      if (s.alertMode === "sound" || s.alertMode === "both") s.alertMode = "vibrate";
    }
    if (!ALERT_NOTE[s.alertMode]) s.alertMode = "both";
    if (!SOUND_LABEL[s.sound]) s.sound = "classic";
    if (!VIBRATION_PATTERNS[s.vibratePattern]) s.vibratePattern = "normal";
    if (["system", "light", "dark"].indexOf(s.theme) < 0) s.theme = "system";

    s.volume = clamp(Math.round(Number(s.volume) / 5) * 5, 0, 100);
    s.ringDuration = [-1, 0, 20, 60].indexOf(Number(s.ringDuration)) >= 0 ? Number(s.ringDuration) : 0;
    s.topNameSize = clamp(Math.round(Number(s.topNameSize) || 14), 1, 200);
    s.topMinSize = clamp(Math.round(Number(s.topMinSize) || 10), 1, 200);
    s.topMaxLines = clamp(Math.round(Number(s.topMaxLines) || 3), 1, 6);
    s.topTimeSize = clamp(Math.round(Number(s.topTimeSize) || 24), 1, 400);
    s.topButtonSize = clamp(Math.round(Number(s.topButtonSize) || 34), 1, 200);
    s.accentColor = normalizeHex(s.accentColor, "#2f6bdf");
    s.overlayBgColor = normalizeHex(s.overlayBgColor, "#1b2430");
    s.overlayOpacity = clamp(Math.round(Number(s.overlayOpacity) || 82), 0, 100);
    s.overlayNameSize = clamp(Math.round(Number(s.overlayNameSize) || 14), 1, 200);
    s.overlayTimeSize = clamp(Math.round(Number(s.overlayTimeSize) || 24), 1, 400);
    s.overlayButtonSize = clamp(Math.round(Number(s.overlayButtonSize) || 34), 1, 200);
    s.overlayTopOffset = clamp(Math.round(Number(s.overlayTopOffset) || 0), -1000, 4000);
    s.overlayPadTop = clamp(Math.round(Number(s.overlayPadTop) || 0), 0, 400);
    s.overlayPadBottom = clamp(Math.round(Number(s.overlayPadBottom) || 0), 0, 400);
    s.overlayPadSide = clamp(Math.round(Number(s.overlayPadSide) || 0), 0, 400);
    s.overlayRowGap = clamp(
      Math.round(isFinite(Number(s.overlayRowGap)) ? Number(s.overlayRowGap) : 6), -200, 400);
    s.overlayRadius = clamp(Math.round(Number(s.overlayRadius) || 0), 0, 200);
    if (["full", "wrap"].indexOf(s.overlayWidth) < 0) s.overlayWidth = "full";
    s.overlayLineHeight = clamp(Number(s.overlayLineHeight) || 1.3, 0.4, 5);
    s.overlayLetterSpacing = clamp(Number(s.overlayLetterSpacing) || 0, -0.3, 1.5);
    s.topLineHeight = clamp(Number(s.topLineHeight) || 1.3, 0.4, 5);
    s.topLetterSpacing = clamp(Number(s.topLetterSpacing) || 0, -0.3, 1.5);
    ["overlayFont", "overlayTimeFont", "topFont", "topTimeFont"].forEach(function (key) {
      if (FONT_STACKS[s[key]] == null) s[key] = key.indexOf("Time") >= 0 ? "mono" : "system";
    });
    ["overlayWeight", "topWeight"].forEach(function (key) {
      if (FONT_WEIGHTS[s[key]] == null) s[key] = "bold";
    });
    ["overlayAlign", "topAlign"].forEach(function (key) {
      if (["left", "center", "right"].indexOf(s[key]) < 0) s[key] = "left";
    });
    s.overlayNameColor = normalizeHex(s.overlayNameColor, "#f2f6ff");
    s.overlayTimeColor = normalizeHex(s.overlayTimeColor, "#2f6bdf");
    s.topNameColor = normalizeHex(s.topNameColor, "#111827");
    s.topTimeColor = normalizeHex(s.topTimeColor, "#2f6bdf");
    if (["stacked", "inline"].indexOf(s.topLayout) < 0) s.topLayout = "stacked";
    s.timerNameSize = clamp(Math.round(Number(s.timerNameSize) || 16), 1, 200);
    s.timerDigitsSize = clamp(Math.round(Number(s.timerDigitsSize) || 56), 1, 400);
    s.alarmNameSize = clamp(Math.round(Number(s.alarmNameSize) || 19), 1, 200);
    [
      "topAutoShrink",
      "topShowReset",
      "overlayEnabled",
      "overlayShowName",
      "overlayShowReset",
      "overlayShowDismiss",
      "overlayTouchThrough",
      "overlayNameColorOn",
      "overlayTimeColorOn",
      "topNameColorOn",
      "topTimeColorOn",
      "showSubtitle",
      "showProgress",
      "showRing",
      "showDoneStats",
      "keepAwake",
      "notify",
    ].forEach(function (key) {
      s[key] = !!s[key];
    });
    return s;
  }

  /** 把字号按比例缩小，直到在 maxLines 行内完整显示；缩到最小仍放不下就允许容器变高，绝不省略。 */
  function fitText(node, options) {
    if (!node || !node.isConnected) return;
    var base = Math.max(6, Number(options.base) || 14);
    var min = Math.min(base, Math.max(1, Number(options.min) || 9));
    var maxLines = Math.max(1, Number(options.maxLines) || 2);
    var lineHeight = Number(options.lineHeight) || 1.3;

    node.style.whiteSpace = "normal";
    node.style.overflow = "visible";
    node.style.textOverflow = "clip";
    node.style.lineHeight = String(lineHeight);
    node.style.fontSize = base + "px";
    if (!node.clientWidth) return;

    var size = base;
    if (options.autoShrink !== false) {
      for (size = base; size >= min; size -= 0.5) {
        node.style.fontSize = size + "px";
        var allowed = size * lineHeight * maxLines;
        if (node.scrollHeight <= allowed + 0.5 && node.scrollWidth <= node.clientWidth + 1) {
          break;
        }
      }
      if (size < min) size = min;
      node.style.fontSize = size + "px";
    }
    node.dataset.fontSize = String(Math.round(size * 10) / 10);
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
    if (state.settings.alertMode === "sound" || state.settings.alertMode === "silent") return;
    if (nativeVibrate([0, ms || 10])) return;
    if (navigator.vibrate) {
      try {
        navigator.vibrate(ms || 10);
      } catch (err) {
        /* ignore */
      }
    }
  }

  function nativeVibrate(pattern) {
    if (window.AndroidBridge && typeof window.AndroidBridge.vibrate === "function") {
      try {
        window.AndroidBridge.vibrate(pattern.join(","));
        return true;
      } catch (err) {
        /* ignore */
      }
    }
    return false;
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
      state.settings = normalizeSettings(data.settings || {});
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
     本地音频（IndexedDB）
     ------------------------------------------------------------ */
  function openMediaDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      var request = indexedDB.open(MEDIA_DB, 1);
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE);
      };
      request.onsuccess = function () {
        resolve(request.result);
      };
      request.onerror = function () {
        reject(request.error);
      };
    });
  }

  function mediaPut(key, value) {
    return openMediaDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(MEDIA_STORE, "readwrite");
        tx.objectStore(MEDIA_STORE).put(value, key);
        tx.oncomplete = function () {
          resolve();
        };
        tx.onerror = function () {
          reject(tx.error);
        };
      });
    });
  }

  function mediaGet(key) {
    return openMediaDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(MEDIA_STORE, "readonly");
        var req = tx.objectStore(MEDIA_STORE).get(key);
        req.onsuccess = function () {
          resolve(req.result || null);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    });
  }

  function mediaDelete(key) {
    return openMediaDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(MEDIA_STORE, "readwrite");
        tx.objectStore(MEDIA_STORE).delete(key);
        tx.oncomplete = function () {
          resolve();
        };
        tx.onerror = function () {
          reject(tx.error);
        };
      });
    });
  }

  function loadCustomSound() {
    return mediaGet("custom")
      .then(function (record) {
        if (record && record.blob) {
          if (state.customSound) URL.revokeObjectURL(state.customSound.url);
          state.customSound = {
            url: URL.createObjectURL(record.blob),
            name: record.name || "自定义音频",
            type: record.type || record.blob.type,
          };
        }
      })
      .catch(function () {});
  }

  function setCustomSoundFromBlob(blob, name) {
    if (!blob || !blob.size) return Promise.reject(new Error("空音频文件"));
    if (blob.size > 8 * 1024 * 1024) return Promise.reject(new Error("音频文件超过 8MB"));
    return mediaPut("custom", { blob: blob, name: name, type: blob.type }).catch(function () {
      /* 存储失败也允许本次会话使用 */
    }).then(function () {
      if (state.customSound) URL.revokeObjectURL(state.customSound.url);
      state.customSound = {
        url: URL.createObjectURL(blob),
        name: name || "自定义音频",
        type: blob.type,
      };
      state.settings.sound = "custom";
      save();
      applySettingsUI();
      toast("已使用本地音频作为铃声");
    });
  }

  function clearCustomSound() {
    return mediaDelete("custom")
      .catch(function () {})
      .then(function () {
        if (state.customSound) URL.revokeObjectURL(state.customSound.url);
        state.customSound = null;
        if (state.settings.sound === "custom") state.settings.sound = "classic";
        save();
        applySettingsUI();
      });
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
    this.audio = null;
    this.volume = 70;
  }

  Ringer.prototype.setVolume = function (value) {
    this.volume = clamp(Math.round(Number(value) || 0), 0, 100);
    if (this.audio) {
      try {
        this.audio.volume = this.volume / 100;
      } catch (err) {
        /* ignore */
      }
    }
  };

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
      var master = this.volume / 100;
      var peak = Math.max(0.0001, (volume || 0.26) * master);
      osc.type = type || "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.02);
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

  Ringer.prototype.startCustomAudio = function (url) {
    var self = this;
    this.stop();
    try {
      var audio = new Audio(url);
      audio.loop = true;
      audio.volume = this.volume / 100;
      audio.addEventListener("error", function () {
        /* 自定义音频失效时退化为经典铃声 */
        if (self.playing) {
          self.audio = null;
          self.schedule("classic");
          self.loop = setInterval(function () {
            if (self.playing) self.schedule("classic");
          }, 2100);
        }
      });
      var play = audio.play();
      if (play && play.catch) play.catch(function () {});
      this.audio = audio;
      this.playing = true;
    } catch (err) {
      this.schedule("classic");
      this.loop = setInterval(function () {
        if (self.playing) self.schedule("classic");
      }, 2100);
    }
  };

  Ringer.prototype.start = function (pattern, customUrl) {
    this.stop();
    if (pattern === "silent") return;
    this.pattern = pattern;
    this.ensure();
    if (pattern === "custom" && customUrl) {
      this.startCustomAudio(customUrl);
      return;
    }
    this.playing = true;
    var self = this;
    this.schedule(pattern);
    this.loop = setInterval(function () {
      if (self.playing) self.schedule(pattern);
    }, 2100);
  };

  Ringer.prototype.startOnce = function (pattern, customUrl) {
    this.stop();
    if (pattern === "silent") return;
    this.ensure();
    this.playing = true;
    var self = this;
    if (pattern === "custom" && customUrl) {
      try {
        var audio = new Audio(customUrl);
        audio.loop = false;
        audio.volume = this.volume / 100;
        audio.addEventListener("ended", function () {
          self.playing = false;
          self.audio = null;
        });
        var play = audio.play();
        if (play && play.catch) play.catch(function () {});
        this.audio = audio;
      } catch (err) {
        this.schedule("classic");
      }
      return;
    }
    this.schedule(pattern);
    setTimeout(function () {
      self.playing = false;
    }, 900);
  };

  Ringer.prototype.preview = function (pattern, customUrl) {
    this.stop();
    if (pattern === "silent") return;
    this.pattern = pattern;
    this.playing = true;
    if (pattern === "custom" && customUrl) {
      this.startCustomAudio(customUrl);
      var self = this;
      setTimeout(function () {
        self.stop();
      }, 4000);
    } else {
      this.ensure();
      this.schedule(pattern);
      this.playing = false;
    }
  };

  Ringer.prototype.stop = function () {
    this.playing = false;
    if (this.loop) {
      clearInterval(this.loop);
      this.loop = null;
    }
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.removeAttribute("src");
        this.audio.load();
      } catch (err) {
        /* ignore */
      }
      this.audio = null;
    }
  };

  var ringer = new Ringer();

  /* ------------------------------------------------------------
     震动
     ------------------------------------------------------------ */
  function startVibration(patternName) {
    var conf = VIBRATION_PATTERNS[patternName] || VIBRATION_PATTERNS.normal;
    stopVibrationTimer();
    var bridge = nativeBridge();
    if (bridge && typeof bridge.startAlarmVibration === "function") {
      var started = false;
      try {
        bridge.startAlarmVibration(patternName);
        started = true;
      } catch (err) {
        started = false;
      }
      if (started) {
        // 原生震动偶尔会被通知振动/状态同步打断，这里做自愈：发现停了就再起一次
        vibTimer = setInterval(function () {
          try {
            if (typeof bridge.isAlarmVibrating === "function" && !bridge.isAlarmVibrating()) {
              bridge.startAlarmVibration(patternName);
            }
          } catch (err) {
            /* ignore */
          }
        }, 1200);
        return;
      }
    }
    var native = nativeVibrate(conf.pattern);
    if (!native) {
      if (!navigator.vibrate) return;
      try {
        navigator.vibrate(conf.pattern);
      } catch (err) {
        return;
      }
    }
    vibTimer = setInterval(function () {
      var nativeLoop = nativeVibrate(conf.pattern);
      if (nativeLoop || !navigator.vibrate) return;
      try {
        navigator.vibrate(conf.pattern);
      } catch (err) {
        /* ignore */
      }
    }, conf.interval);
  }

  function previewVibration(patternName) {
    var conf = VIBRATION_PATTERNS[patternName] || VIBRATION_PATTERNS.normal;
    var bridge = nativeBridge();
    if (bridge && typeof bridge.canVibrate === "function") {
      var has = true;
      try {
        has = bridge.canVibrate();
      } catch (err) {
        has = true;
      }
      if (!has) {
        toast("系统没有检测到振动器，请检查手机振动设置");
        return;
      }
    }
    if (bridge && typeof bridge.previewAlarmVibration === "function") {
      try {
        bridge.previewAlarmVibration(patternName);
        return;
      } catch (err) {
        /* fall through */
      }
    }
    if (nativeVibrate(conf.pattern)) return;
    if (!navigator.vibrate) {
      toast("当前环境不支持震动");
      return;
    }
    try {
      navigator.vibrate(conf.pattern);
    } catch (err) {
      /* ignore */
    }
  }

  function stopVibrationTimer() {
    if (vibTimer) {
      clearInterval(vibTimer);
      vibTimer = null;
    }
  }

  function stopVibration() {
    stopVibrationTimer();
    var bridge = nativeBridge();
    if (bridge && typeof bridge.stopAlarmVibration === "function") {
      try {
        bridge.stopAlarmVibration();
      } catch (err) {
        /* ignore */
      }
    }
    nativeVibrate([0]);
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
     外观与字号
     ------------------------------------------------------------ */
  function applyAppearance(forceFit) {
    var s = state.settings;
    var root = document.documentElement;
    if (s.theme === "system") delete root.dataset.theme;
    else root.dataset.theme = s.theme;
    applyAccent(s.accentColor);

    root.style.setProperty("--top-name-size", s.topNameSize + "px");
    root.style.setProperty("--top-time-size", s.topTimeSize + "px");
    root.style.setProperty("--top-btn-size", s.topButtonSize + "px");
    root.style.setProperty("--top-font", FONT_STACKS[s.topFont] || FONT_STACKS.system);
    root.style.setProperty("--top-time-font", FONT_STACKS[s.topTimeFont] || FONT_STACKS.mono);
    root.style.setProperty("--top-weight", String(FONT_WEIGHTS[s.topWeight] || 700));
    root.style.setProperty("--top-align", s.topAlign);
    root.style.setProperty("--top-line-height", String(s.topLineHeight));
    root.style.setProperty("--top-letter-spacing", s.topLetterSpacing + "em");
    root.style.setProperty("--timer-name-size", s.timerNameSize + "px");
    root.style.setProperty("--timer-digits-size", s.timerDigitsSize + "px");
    root.style.setProperty("--alarm-name-size", s.alarmNameSize + "px");

    if (el.topbar) {
      el.topbar.classList.toggle("no-subtitle", !s.showSubtitle);
      el.topbar.classList.toggle("no-progress", !s.showProgress);
      el.topbar.classList.toggle("stacked", s.topLayout === "stacked");
      el.topbar.classList.toggle("inline", s.topLayout !== "stacked");
    }
    if (el.barReset) el.barReset.hidden = !s.topShowReset;
    if (el.barName) el.barName.style.color = s.topNameColorOn ? s.topNameColor : "";
    if (el.barTime) el.barTime.style.color = s.topTimeColorOn ? s.topTimeColor : "";
    if (el.ring) el.ring.classList.toggle("no-ring", !s.showRing);
    ringer.setVolume(s.volume);

    if (forceFit) {
      fitKeys.bar = "";
      fitKeys.timer = "";
    }
    var active = E.activeTask(state.tasks, state.selectedId);
    fitBarName(active);
    if (state.view === "timer") fitTimerName(selectedTask());
    if (!el.alarm.hidden) fitAlarmName();
  }

  function fitBarName(active) {
    if (!active || !el.barName || !el.barName.clientWidth) return;
    var s = state.settings;
    var key = [
      active.id,
      active.name,
      s.topNameSize,
      s.topMinSize,
      s.topMaxLines,
      s.topAutoShrink ? 1 : 0,
      s.topTimeSize,
      s.topButtonSize,
      s.topLayout,
      s.topLineHeight,
      s.topShowReset ? 1 : 0,
      s.showSubtitle ? 1 : 0,
      window.innerWidth,
    ].join("|");
    if (fitKeys.bar === key) return;
    fitKeys.bar = key;
    fitText(el.barName, {
      base: s.topNameSize,
      min: s.topMinSize,
      maxLines: s.topMaxLines,
      autoShrink: s.topAutoShrink,
      lineHeight: s.topLineHeight,
    });
  }

  function fitTimerName(task) {
    if (!task || !el.timerTaskFull || !el.timerTaskFull.clientWidth) return;
    var s = state.settings;
    var key = [task.id, task.name, s.timerNameSize, s.showRing ? 1 : 0, window.innerWidth].join("|");
    if (fitKeys.timer === key) return;
    fitKeys.timer = key;
    fitText(el.timerTaskFull, {
      base: s.timerNameSize,
      min: 4,
      maxLines: 5,
      lineHeight: 1.35,
    });
  }

  function fitAlarmName() {
    if (!el.alarmTask || !el.alarmTask.clientWidth) return;
    fitText(el.alarmTask, {
      base: state.settings.alarmNameSize,
      min: 4,
      maxLines: 6,
      lineHeight: 1.35,
    });
  }

  /* ------------------------------------------------------------
     原生后台倒计时（APK 专用）
     ------------------------------------------------------------ */
  function nativeBridge() {
    return window.AndroidBridge || null;
  }

  function ensureNativeNotificationPermission() {
    var bridge = nativeBridge();
    if (!bridge || typeof bridge.requestNotificationPermission !== "function") return;
    if (nativePermissionAsked) return;
    nativePermissionAsked = true;
    try {
      bridge.requestNotificationPermission();
    } catch (err) {
      /* ignore */
    }
  }

  function hasOverlayPermission() {
    var bridge = nativeBridge();
    if (!bridge || typeof bridge.hasOverlayPermission !== "function") return false;
    try {
      return !!bridge.hasOverlayPermission();
    } catch (err) {
      return false;
    }
  }

  function ensureOverlayPermission() {
    var bridge = nativeBridge();
    if (!bridge || typeof bridge.requestOverlayPermission !== "function") return false;
    if (hasOverlayPermission()) return true;
    if (!overlayPermissionRequested) {
      overlayPermissionRequested = true;
      try {
        bridge.requestOverlayPermission();
      } catch (err) {
        /* ignore */
      }
      toast("请允许“显示在其他应用上层”，离开 App 后顶部条才能常驻");
    }
    return false;
  }

  /** 把顶部条当前倒计时同步到原生前台服务（通知栏倒计时/锁屏兜底）。 */
  function syncNativeTimer(force) {
    if (!booted) return;
    var bridge = nativeBridge();
    if (!bridge || typeof bridge.syncTimer !== "function") return;
    var active = E.activeTask(state.tasks, state.selectedId);
    var paused =
      !!active &&
      !active.running &&
      active.remainingMs > 0 &&
      active.remainingMs < active.roundSeconds * 1000;
    var payload = "";
    if (active && (active.running || paused)) {
      payload = JSON.stringify({
        id: active.id,
        name: active.name,
        endAt: active.running ? active.endAt : 0,
        remainingMs: active.running ? 0 : Math.round(active.remainingMs),
        running: !!active.running,
        alertMode: state.settings.alertMode,
        volume: state.settings.volume,
        vibratePattern: state.settings.vibratePattern,
        ringDuration: state.settings.ringDuration,
        roundSeconds: active.roundSeconds,
        overlayEnabled: state.settings.overlayEnabled,
        nameSize: state.settings.overlayNameSize,
        timeSize: state.settings.overlayTimeSize,
        buttonSize: state.settings.overlayButtonSize,
        showName: state.settings.overlayShowName,
        showReset: state.settings.overlayShowReset,
        showDismiss: state.settings.overlayShowDismiss,
        touchThrough: state.settings.overlayTouchThrough,
        topOffset: state.settings.overlayTopOffset,
        overlayWidth: state.settings.overlayWidth,
        overlayRadius: state.settings.overlayRadius,
        padTop: state.settings.overlayPadTop,
        padBottom: state.settings.overlayPadBottom,
        padSide: state.settings.overlayPadSide,
        rowGap: state.settings.overlayRowGap,
        font: state.settings.overlayFont,
        timeFont: state.settings.overlayTimeFont,
        weight: state.settings.overlayWeight,
        align: state.settings.overlayAlign,
        lineHeight: state.settings.overlayLineHeight,
        letterSpacing: state.settings.overlayLetterSpacing,
        nameColorOn: state.settings.overlayNameColorOn,
        nameColor: state.settings.overlayNameColor,
        timeColorOn: state.settings.overlayTimeColorOn,
        timeColor: state.settings.overlayTimeColor,
        accentColor: state.settings.accentColor,
        overlayBgColor: state.settings.overlayBgColor,
        overlayOpacity: state.settings.overlayOpacity,
      });
    }
    if (!force && payload === lastNativePayload) return;
    lastNativePayload = payload;
    try {
      bridge.syncTimer(payload);
    } catch (err) {
      /* ignore */
    }
  }

  /** 从通知栏暂停/继续/取消后，回到 App 时用原生状态校正网页状态。 */
  function applyNativeState() {
    var bridge = nativeBridge();
    if (!bridge || typeof bridge.getTimerState !== "function") return;
    var raw = "";
    try {
      raw = bridge.getTimerState();
    } catch (err) {
      return;
    }
    if (!raw) return;
    var stateNative;
    try {
      stateNative = JSON.parse(raw);
    } catch (err) {
      return;
    }
    if (stateNative.cancelledId) {
      var cancelled = findTask(stateNative.cancelledId);
      if (cancelled) {
        cancelled.running = false;
        cancelled.remainingMs = 0;
        cancelled.endAt = 0;
        save();
        toast("通知栏已取消倒计时");
      }
    }
    if (!stateNative.id) {
      updateAll();
      return;
    }
    var task = findTask(stateNative.id);
    if (!task) return;
    if (stateNative.running && stateNative.endAt > 0) {
      task.running = true;
      task.endAt = stateNative.endAt;
      task.remainingMs = Math.max(0, stateNative.endAt - Date.now());
    } else if (stateNative.remainingMs > 0) {
      task.running = false;
      task.endAt = 0;
      task.remainingMs = stateNative.remainingMs;
    } else {
      task.running = false;
      task.endAt = 0;
      task.remainingMs = 0;
    }
    save();
    updateAll();
  }

  /** 后台到点后，原生通知里记录了待处理提醒；打开 App 时补弹闹钟。 */
  function consumeNativeAlarm() {
    var bridge = nativeBridge();
    if (!bridge || typeof bridge.consumePendingAlarm !== "function") return false;
    var raw = "";
    try {
      raw = bridge.consumePendingAlarm();
    } catch (err) {
      return false;
    }
    if (!raw) return false;
    var info;
    try {
      info = JSON.parse(raw);
    } catch (err) {
      return false;
    }
    if (!info.id && !info.name) return false;
    var task = findTask(info.id);
    if (task) {
      task.running = false;
      task.remainingMs = 0;
      task.endAt = 0;
      save();
      renderTasks();
      renderChips();
      updateAll();
    }
    if (el.alarm.hidden) {
      showAlarm(task || { id: info.id || "native", name: info.name || "任务" });
    }
    try {
      if (typeof bridge.clearAlarmNotification === "function") {
        bridge.clearAlarmNotification();
      } else {
        bridge.stopAlarm();
      }
    } catch (err) {
      /* ignore */
    }
    return true;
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
    if (state.settings.topLayout === "inline") classes.push("inline");
    else classes.push("stacked");
    if (!state.settings.showSubtitle) classes.push("no-subtitle");
    if (!state.settings.showProgress) classes.push("no-progress");
    el.topbar.className = classes.join(" ");

    if (!active) {
      var anyTask = state.tasks.length > 0;
      el.barName.textContent = anyTask ? "全部完成 🎉" : "暂无任务";
      el.barSub.textContent = anyTask ? "添加新任务开始下一轮" : "添加任务开始计时";
      el.barTime.textContent = "00:00";
      el.barToggle.disabled = true;
      el.barReset.disabled = true;
      el.barProgress.style.width = "0%";
      el.barName.style.fontSize = "";
      fitKeys.bar = "";
    } else {
      el.barName.textContent = active.name;
      el.barName.title = active.name;
      el.barSub.textContent = barSubText(active);
      el.barTime.textContent = timeText;
      el.barToggle.disabled = false;
      el.barReset.disabled = false;
      el.barProgress.style.width = (E.elapsedRatio(active) * 100).toFixed(2) + "%";
      el.barToggle.setAttribute("aria-label", active.running ? "暂停" : "开始");
      el.barToggle.querySelector("use").setAttribute("href", active.running ? "#i-pause" : "#i-play");
      fitBarName(active);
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

  function timerStateText(task) {
    if (task.completed) return "已完成";
    if (task.running) return "进行中";
    if (E.isEnded(task)) return "本轮结束";
    if (task.remainingMs < task.roundSeconds * 1000) return "已暂停";
    return "待开始";
  }

  function updateTimerView() {
    var task = selectedTask();
    var ring = el.ring;
    if (!task) {
      el.timerDigits.textContent = "00:00";
      el.timerDigits.classList.remove("long");
      el.timerTaskFull.textContent = "选择任务";
      el.timerTaskFull.style.fontSize = "";
      el.timerState.textContent = "待开始";
      el.timerStats.textContent = "预计 — · 实际 —";
      el.timerToggle.textContent = "开始";
      el.timerToggle.disabled = true;
      el.timerReset.disabled = true;
      el.ringFill.style.strokeDashoffset = String(RING_C);
      ring.className = "ring" + (state.settings.showRing ? "" : " no-ring");
      el.timerRoundLabel.textContent = "每轮 10 分";
      fitKeys.timer = "";
      return;
    }

    el.timerToggle.disabled = false;
    el.timerReset.disabled = false;
    el.timerDigits.textContent = E.formatMs(task.remainingMs);
    el.timerDigits.classList.toggle("long", el.timerDigits.textContent.length > 5);
    el.timerTaskFull.textContent = task.name;
    el.timerTaskFull.title = task.name;
    el.timerState.textContent = timerStateText(task);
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
    if (!state.settings.showRing) ringClass += " no-ring";
    ring.className = ringClass;

    var ratio = E.remainingRatio(task);
    el.ringFill.style.strokeDasharray = String(RING_C);
    el.ringFill.style.strokeDashoffset = String(RING_C * (1 - ratio));

    fitTimerName(task);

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
      ensureNativeNotificationPermission();
      if (state.settings.overlayEnabled) ensureOverlayPermission();
      haptic(12);
      if (task.remainingMs === task.roundSeconds * 1000) toast("开始倒计时");
    }
    save();
    updateAll();
    syncWakeLock();
  }

  function addTask(name) {
    var clean = oneLine(name);
    if (!clean) return;
    var task = E.createTask(clean);
    state.tasks.unshift(task);
    state.selectedId = task.id;
    save();
    renderTasks();
    renderChips();
    updateAll();
    el.addInput.value = "";
    autoGrow(el.addInput, 220);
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
    if (name === "timer") {
      fitKeys.timer = "";
      requestAnimationFrame(function () {
        fitTimerName(selectedTask());
      });
    }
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
        '<textarea id="editName" rows="2" maxlength="200" enterkeyhint="done"></textarea></div>' +
        '<div class="field-row"><span class="field-label">每轮倒计时（分钟）</span>' +
        '<div class="stepper"><button type="button" data-dur="-60" aria-label="减少一分钟">−</button>' +
        '<input id="editDur" type="number" inputmode="decimal" min="1" max="999" step="1" aria-label="每轮倒计时分钟数">' +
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
        var durInput = el.sheet.querySelector("#editDur");
        nameInput.value = task.name;
        expectedInput.value = String(expectedMinutes);
        durInput.value = minutesText(task.roundSeconds);

        function commitDuration() {
          var current = findTask(id);
          if (!current) return;
          var typed = Number(durInput.value);
          var minutes = isFinite(typed) && typed > 0 ? typed : current.roundSeconds / 60;
          minutes = Math.max(1, Math.min(999, minutes));
          E.setRoundSeconds(current, Math.round(minutes * 60));
          haptic(6);
          save();
          renderTasks();
          renderChips();
          updateAll();
          updateSheetLive();
        }

        durInput.addEventListener("change", commitDuration);
        durInput.addEventListener("keydown", function (event) {
          if (event.key === "Enter") durInput.blur();
        });

        autoGrow(nameInput, 260);
        nameInput.addEventListener("input", function () {
          autoGrow(nameInput, 260);
        });
        nameInput.addEventListener("change", function () {
          var current = findTask(id);
          if (!current) return;
          E.renameTask(current, oneLine(nameInput.value));
          nameInput.value = current.name;
          autoGrow(nameInput, 260);
          save();
          renderTasks();
          renderChips();
          updateAll();
        });
        nameInput.addEventListener("keydown", function (event) {
          if (event.key === "Enter") {
            event.preventDefault();
            nameInput.blur();
          }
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
          if (state.settings.showDoneStats) openDoneSheet(current);
          else toast("已完成任务");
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

  /** 秒 -> 分钟文本框内容（整分钟不带小数点） */
  /** 多行输入框跟着内容长高，最多 maxPx 后内部滚动 */
  function autoGrow(node, maxPx) {
    if (!node) return;
    var max = maxPx || 260;
    node.style.height = "auto";
    var next = Math.min(node.scrollHeight, max);
    node.style.height = Math.max(next, 45) + "px";
    node.style.overflowY = node.scrollHeight > max ? "auto" : "hidden";
  }

  /** 任务名不允许换行（会破坏通知标题/悬浮条），粘进来的换行折成空格 */
  function oneLine(text) {
    return String(text == null ? "" : text).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function minutesText(seconds) {
    var minutes = Math.round((Number(seconds) || 0) / 6) / 10;
    return String(minutes);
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
    // 输入框有焦点时不要改写，避免把正在输入的内容顶掉
    if (document.activeElement !== dur) dur.value = minutesText(task.roundSeconds);
    dur.disabled = task.running;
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
  function startAlarmEffects() {
    var s = state.settings;
    var mode = s.alertMode;
    var ring = mode === "sound" || mode === "both";
    var vibrate = mode === "vibrate" || mode === "both";
    var customUrl = state.customSound ? state.customSound.url : null;

    clearTimeout(ringTimer);
    ringer.setVolume(s.volume);
    if (ring) {
      if (s.ringDuration === -1) {
        ringer.startOnce(s.sound, customUrl);
      } else {
        ringer.start(s.sound, customUrl);
        if (s.ringDuration > 0) {
          ringTimer = setTimeout(function () {
            ringer.stop();
          }, s.ringDuration * 1000);
        }
      }
    }
    if (vibrate) startVibration(s.vibratePattern);
    state.lastAlert = {
      mode: mode,
      ring: ring,
      vibrate: vibrate,
      sound: s.sound,
      active: true,
      at: Date.now(),
    };
  }

  function showAlarm(task) {
    state.alarmTaskId = task.id;
    el.alarmTask.textContent = task.name;
    el.alarm.hidden = false;
    startAlarmEffects();
    document.body.classList.add("alarm-open");
    requestAnimationFrame(function () {
      fitAlarmName();
    });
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
    clearTimeout(ringTimer);
    ringer.stop();
    stopVibration();
    if (state.lastAlert) state.lastAlert.active = false;
    var bridge = nativeBridge();
    if (bridge && typeof bridge.stopAlarm === "function") {
      try {
        bridge.stopAlarm();
      } catch (err) {
        /* ignore */
      }
    }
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
  function markSegmented(container, attr, value) {
    if (!container) return;
    var buttons = container.querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      var on = buttons[i].dataset[attr] === String(value);
      buttons[i].classList.toggle("active", on);
      buttons[i].setAttribute("aria-checked", on ? "true" : "false");
    }
  }

  function setRange(input, output, value, suffix) {
    if (input) input.value = String(value);
    if (output) output.textContent = value + (suffix || "");
    if (input && input._numBox && document.activeElement !== input._numBox) {
      input._numBox.value = String(value);
    }
  }

  /** 每个滑杆右边补一个可直接输入的数值框（拖动灵敏度太高，敲数字更准） */
  function attachNumberBoxes() {
    var ranges = document.querySelectorAll(".slider-row input[type='range']");
    for (var i = 0; i < ranges.length; i++) {
      var range = ranges[i];
      if (range._numBox) continue;
      var box = document.createElement("input");
      box.type = "number";
      box.className = "num-box";
      box.min = range.min;
      box.max = range.max;
      box.step = range.step || "1";
      box.value = range.value;
      box.setAttribute("inputmode", "decimal");
      box.setAttribute("aria-label", "直接输入数值");
      range.parentNode.insertBefore(box, range);
      range._numBox = box;

      box.addEventListener("change", function (range, box) {
        return function () {
          var raw = Number(box.value);
          if (!isFinite(raw)) {
            box.value = range.value;
            return;
          }
          var lo = Number(range.min);
          var hi = Number(range.max);
          var value = Math.min(hi, Math.max(lo, raw));
          range.value = String(value);
          range.dispatchEvent(new Event("input", { bubbles: true }));
          range.dispatchEvent(new Event("change", { bubbles: true }));
          // 滑杆有 step 吸附，回读真实值，避免框里显示 1.37 实际是 1.35
          box.value = String(Number(range.value));
        };
      }(range, box));

      range.addEventListener("input", function (box, range) {
        return function () {
          if (document.activeElement !== box) box.value = range.value;
        };
      }(box, range));
    }
  }

  /* 字体/排版：两套（overlay / top）用同一套控件结构，只是 key 前缀不同 */
  function applyTypographyUI(prefix, s, key) {
    markSegmented($("#" + prefix + "FontSeg"), "font", s[key + "Font"]);
    markSegmented($("#" + prefix + "TimeFontSeg"), "timefont", s[key + "TimeFont"]);
    markSegmented($("#" + prefix + "WeightSeg"), "weight", s[key + "Weight"]);
    markSegmented($("#" + prefix + "AlignSeg"), "align", s[key + "Align"]);
    setRange($("#" + prefix + "LineHeightRange"), $("#" + prefix + "LineHeightOut"), s[key + "LineHeight"], "×");
    setRange($("#" + prefix + "LetterRange"), $("#" + prefix + "LetterOut"), s[key + "LetterSpacing"], "em");
    var nameToggle = $("#" + prefix + "NameColorToggle");
    var nameRow = $("#" + prefix + "NameColorRow");
    var nameInput = $("#" + prefix + "NameColor");
    var nameHex = $("#" + prefix + "NameColorHex");
    if (nameToggle) nameToggle.checked = !!s[key + "NameColorOn"];
    if (nameRow) nameRow.hidden = !s[key + "NameColorOn"];
    if (nameInput) nameInput.value = s[key + "NameColor"];
    if (nameHex) nameHex.textContent = String(s[key + "NameColor"]).toUpperCase();
    var timeToggle = $("#" + prefix + "TimeColorToggle");
    var timeRow = $("#" + prefix + "TimeColorRow");
    var timeInput = $("#" + prefix + "TimeColor");
    var timeHex = $("#" + prefix + "TimeColorHex");
    if (timeToggle) timeToggle.checked = !!s[key + "TimeColorOn"];
    if (timeRow) timeRow.hidden = !s[key + "TimeColorOn"];
    if (timeInput) timeInput.value = s[key + "TimeColor"];
    if (timeHex) timeHex.textContent = String(s[key + "TimeColor"]).toUpperCase();
  }

  function wireTypography(prefix, key) {
    function refresh() {
      save();
      applySettingsUI();
      applyAppearance(true);
      syncNativeTimer(true);
      haptic(6);
    }
    var segments = [
      ["FontSeg", "font", "Font"],
      ["TimeFontSeg", "timefont", "TimeFont"],
      ["WeightSeg", "weight", "Weight"],
      ["AlignSeg", "align", "Align"],
    ];
    segments.forEach(function (item) {
      var box = $("#" + prefix + item[0]);
      if (!box) return;
      box.addEventListener("click", function (event) {
        var btn = event.target.closest("button[data-" + item[1] + "]");
        if (!btn) return;
        state.settings[key + item[2]] = btn.dataset[item[1]];
        refresh();
      });
    });

    function wireRange(id, field, suffix, digits) {
      var input = $("#" + prefix + id + "Range");
      var output = $("#" + prefix + id + "Out");
      if (!input) return;
      input.addEventListener("input", function () {
        var value = Number(input.value) || 0;
        state.settings[key + field] = value;
        if (output) output.textContent = value.toFixed(digits) + suffix;
        applyAppearance(true);
        syncNativeTimer(false);
        saveSoon();
      });
      input.addEventListener("change", function () {
        save();
        applySettingsUI();
        syncNativeTimer(true);
      });
    }
    wireRange("LineHeight", "LineHeight", "×", 2);
    wireRange("Letter", "LetterSpacing", "em", 2);

    [["NameColorToggle", "NameColorOn"], ["TimeColorToggle", "TimeColorOn"]].forEach(function (item) {
      var toggle = $("#" + prefix + item[0]);
      if (!toggle) return;
      toggle.addEventListener("change", function () {
        state.settings[key + item[1]] = toggle.checked;
        refresh();
      });
    });

    bindColor($("#" + prefix + "NameColor"), $("#" + prefix + "NameColorHex"), key + "NameColor",
      key === "top" ? "#111827" : "#f2f6ff", true);
    bindColor($("#" + prefix + "TimeColor"), $("#" + prefix + "TimeColorHex"), key + "TimeColor",
      "#2f6bdf", true);
  }

  function applySettingsUI() {
    var s = state.settings;
    var ringEnabled = s.alertMode === "sound" || s.alertMode === "both";
    var vibrateEnabled = s.alertMode === "vibrate" || s.alertMode === "both";

    markSegmented(el.alertModeSeg, "mode", s.alertMode);
    el.alertModeNote.textContent = ALERT_NOTE[s.alertMode] || ALERT_NOTE.both;
    el.soundGroup.hidden = !ringEnabled;
    el.vibGroup.hidden = !vibrateEnabled;

    markSegmented(el.soundSeg, "sound", s.sound);
    el.customSoundRow.hidden = s.sound !== "custom";
    el.customSoundName.textContent = state.customSound ? state.customSound.name : "未选择文件";
    el.customSoundClear.disabled = !state.customSound;
    setRange(el.volumeRange, el.volumeOut, s.volume, "%");
    markSegmented(el.ringDurationSeg, "duration", s.ringDuration);
    markSegmented(el.vibPatternSeg, "pattern", s.vibratePattern);

    setRange(el.topNameRange, el.topNameOut, s.topNameSize, "px");
    setRange(el.topMinRange, el.topMinOut, s.topMinSize, "px");
    setRange(el.topTimeRange, el.topTimeOut, s.topTimeSize, "px");
    setRange(el.topButtonRange, el.topButtonOut, s.topButtonSize, "px");
    setRange(el.timerNameRange, el.timerNameOut, s.timerNameSize, "px");
    setRange(el.timerDigitsRange, el.timerDigitsOut, s.timerDigitsSize, "px");
    setRange(el.alarmNameRange, el.alarmNameOut, s.alarmNameSize, "px");
    markSegmented(el.topLayoutSeg, "layout", s.topLayout);
    markSegmented(el.topLinesSeg, "lines", s.topMaxLines);
    el.topAutoShrink.checked = s.topAutoShrink;
    el.topShowReset.checked = s.topShowReset;
    el.showSubtitleToggle.checked = s.showSubtitle;
    el.showProgressToggle.checked = s.showProgress;
    el.showRingToggle.checked = s.showRing;
    el.showDoneStatsToggle.checked = s.showDoneStats;
    applyTypographyUI("overlay", s, "overlay");
    applyTypographyUI("top", s, "top");
    markSegmented(el.themeSeg, "themeChoice", s.theme);
    el.keepAwakeToggle.checked = s.keepAwake;

    if (!notificationSupported()) {
      el.notifyToggle.checked = false;
      el.notifyToggle.disabled = true;
      el.notifySub.textContent = "当前环境不支持系统通知";
    } else if (Notification.permission === "granted") {
      el.notifyToggle.checked = !!s.notify;
      el.notifyToggle.disabled = false;
      el.notifySub.textContent = "时间到时在通知栏提示";
    } else if (Notification.permission === "denied") {
      el.notifyToggle.checked = false;
      el.notifyToggle.disabled = true;
      el.notifySub.textContent = "通知权限被拒绝，可在系统设置中开启";
      s.notify = false;
    } else {
      el.notifyToggle.checked = false;
      el.notifyToggle.disabled = false;
      el.notifySub.textContent = "开启后会在通知栏提示（需授权）";
    }

    var bridge = nativeBridge();
    var overlayBridge = !!(bridge && typeof bridge.hasOverlayPermission === "function");
    el.overlayToggle.checked = !!s.overlayEnabled;
    el.overlayToggle.disabled = !overlayBridge;
    el.overlayPermissionRow.disabled = !overlayBridge;
    if (overlayBridge) {
      var granted = hasOverlayPermission();
      el.overlayPermissionSub.textContent = granted
        ? "已授权：离开 App 后顶部条常驻"
        : "未授权：点击去系统设置授权";
    } else {
      el.overlayPermissionSub.textContent = "仅 APK 支持；PWA 使用通知栏";
    }

    el.accentColor.value = s.accentColor;
    el.accentColorHex.textContent = s.accentColor.toUpperCase();
    el.overlayBgColor.value = s.overlayBgColor;
    el.overlayBgColorHex.textContent = s.overlayBgColor.toUpperCase();
    setRange(el.overlayOpacityRange, el.overlayOpacityOut, s.overlayOpacity, "%");
    setRange(el.overlayNameRange, el.overlayNameOut, s.overlayNameSize, "px");
    setRange(el.overlayTimeRange, el.overlayTimeOut, s.overlayTimeSize, "px");
    setRange(el.overlayButtonRange, el.overlayButtonOut, s.overlayButtonSize, "px");
    setRange(el.overlayOffsetRange, el.overlayOffsetOut, s.overlayTopOffset, "px");
    setRange(el.overlayRadiusRange, el.overlayRadiusOut, s.overlayRadius, "px");
    setRange(el.overlayPadTopRange, el.overlayPadTopOut, s.overlayPadTop, "px");
    setRange(el.overlayPadBottomRange, el.overlayPadBottomOut, s.overlayPadBottom, "px");
    setRange(el.overlayPadSideRange, el.overlayPadSideOut, s.overlayPadSide, "px");
    setRange(el.overlayRowGapRange, el.overlayRowGapOut, s.overlayRowGap, "px");
    markSegmented(el.overlayWidthSeg, "owidth", s.overlayWidth);
    if (el.overlayShowName) el.overlayShowName.checked = s.overlayShowName;
    if (el.overlayShowReset) el.overlayShowReset.checked = s.overlayShowReset;
    if (el.overlayShowDismiss) el.overlayShowDismiss.checked = s.overlayShowDismiss;
    if (el.overlayTouchThrough) el.overlayTouchThrough.checked = s.overlayTouchThrough;

    applyAppearance(true);
    syncNativeTimer(true);
  }

  /* ------------------------------------------------------------
     更新循环
     ------------------------------------------------------------ */
  function updateAll() {
    renderBar();
    state.tasks.forEach(updateCard);
    updateTimerView();
    if (state.sheetTaskId) updateSheetLive();
    syncNativeTimer(false);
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
    el.timerTaskFull = $("#timerTaskFull");
    el.timerState = $("#timerState");
    el.timerStats = $("#timerStats");
    el.timerRoundLabel = $("#timerRoundLabel");
    el.timerToggle = $("#timerToggle");
    el.timerReset = $("#timerReset");
    el.quickDurations = $("#quickDurations");

    el.alertModeSeg = $("#alertModeSeg");
    el.alertModeNote = $("#alertModeNote");
    el.soundGroup = $("#soundGroup");
    el.vibGroup = $("#vibGroup");
    el.soundSeg = $("#soundSeg");
    el.customSoundRow = $("#customSoundRow");
    el.customSoundName = $("#customSoundName");
    el.customSoundPick = $("#customSoundPick");
    el.customSoundClear = $("#customSoundClear");
    el.soundFile = $("#soundFile");
    el.volumeRange = $("#volumeRange");
    el.volumeOut = $("#volumeOut");
    el.ringDurationSeg = $("#ringDurationSeg");
    el.previewSound = $("#previewSound");
    el.vibPatternSeg = $("#vibPatternSeg");
    el.previewVibration = $("#previewVibration");

    el.topNameRange = $("#topNameRange");
    el.topNameOut = $("#topNameOut");
    el.topAutoShrink = $("#topAutoShrink");
    el.topMinRange = $("#topMinRange");
    el.topMinOut = $("#topMinOut");
    el.topLayoutSeg = $("#topLayoutSeg");
    el.topButtonRange = $("#topButtonRange");
    el.topButtonOut = $("#topButtonOut");
    el.topShowReset = $("#showResetToggle");
    el.topLinesSeg = $("#topLinesSeg");
    el.topTimeRange = $("#topTimeRange");
    el.topTimeOut = $("#topTimeOut");
    el.showSubtitleToggle = $("#showSubtitleToggle");
    el.showProgressToggle = $("#showProgressToggle");

    el.timerNameRange = $("#timerNameRange");
    el.timerNameOut = $("#timerNameOut");
    el.timerDigitsRange = $("#timerDigitsRange");
    el.timerDigitsOut = $("#timerDigitsOut");
    el.showRingToggle = $("#showRingToggle");

    el.alarmNameRange = $("#alarmNameRange");
    el.alarmNameOut = $("#alarmNameOut");
    el.showDoneStatsToggle = $("#showDoneStatsToggle");

    el.themeSeg = $("#themeSeg");
    el.keepAwakeToggle = $("#keepAwakeToggle");
    el.notifyToggle = $("#notifyToggle");
    el.notifySub = $("#notifySub");
    el.overlayToggle = $("#overlayToggle");
    el.overlayPermissionRow = $("#overlayPermissionRow");
    el.overlayPermissionSub = $("#overlayPermissionSub");
    el.accentColor = $("#accentColor");
    el.accentColorHex = $("#accentColorHex");
    el.overlayBgColor = $("#overlayBgColor");
    el.overlayBgColorHex = $("#overlayBgColorHex");
    el.overlayOpacityRange = $("#overlayOpacityRange");
    el.overlayOpacityOut = $("#overlayOpacityOut");
    el.overlayNameRange = $("#overlayNameRange");
    el.overlayNameOut = $("#overlayNameOut");
    el.overlayTimeRange = $("#overlayTimeRange");
    el.overlayTimeOut = $("#overlayTimeOut");
    el.overlayButtonRange = $("#overlayButtonRange");
    el.overlayButtonOut = $("#overlayButtonOut");
    el.overlayWidthSeg = $("#overlayWidthSeg");
    el.overlayOffsetRange = $("#overlayOffsetRange");
    el.overlayOffsetOut = $("#overlayOffsetOut");
    el.overlayRadiusRange = $("#overlayRadiusRange");
    el.overlayRadiusOut = $("#overlayRadiusOut");
    el.overlayPadTopRange = $("#overlayPadTopRange");
    el.overlayPadTopOut = $("#overlayPadTopOut");
    el.overlayPadBottomRange = $("#overlayPadBottomRange");
    el.overlayPadBottomOut = $("#overlayPadBottomOut");
    el.overlayPadSideRange = $("#overlayPadSideRange");
    el.overlayPadSideOut = $("#overlayPadSideOut");
    el.overlayRowGapRange = $("#overlayRowGapRange");
    el.overlayRowGapOut = $("#overlayRowGapOut");
    el.overlayShowName = $("#overlayShowName");
    el.overlayShowReset = $("#overlayShowReset");
    el.overlayShowDismiss = $("#overlayShowDismiss");
    el.overlayTouchThrough = $("#overlayTouchThrough");
    el.clearDoneRow = $("#clearDoneRow");
    el.clearAllRow = $("#clearAllRow");
    el.overlayResetRow = $("#overlayResetRow");
    el.topResetRow = $("#topResetRow");
    el.settingsResetRow = $("#settingsResetRow");
    el.installRow = $("#installRow");

    el.sheet = $("#sheet");
    el.sheetBody = $("#sheetBody");
    el.sheetBackdrop = $("#sheetBackdrop");
    el.alarm = $("#alarm");
    el.alarmTask = $("#alarmTask");
    el.alarmOk = $("#alarmOk");
    el.toast = $("#toast");
  }

  function previewCurrentSound() {
    var s = state.settings;
    if (s.alertMode === "vibrate" || s.alertMode === "silent") {
      toast("当前提醒方式不播放铃声");
      return;
    }
    if (s.sound === "custom" && !state.customSound) {
      toast("请先选择一个本地音频文件");
      return;
    }
    ringer.setVolume(s.volume);
    ringer.preview(s.sound, state.customSound ? state.customSound.url : null);
  }

  function bindRange(input, output, key, suffix, min, max, after) {
    if (!input) return;
    input.addEventListener("input", function () {
      var value = clamp(Number(input.value) || 0, min, max);
      state.settings[key] = value;
      if (output) output.textContent = value + suffix;
      applyAppearance(true);
      if (after) after(value);
      syncNativeTimer(false);
      saveSoon();
    });
    input.addEventListener("change", function () {
      save();
      applySettingsUI();
    });
  }

  function bindColor(input, output, key, fallback, affectsAppearance) {
    if (!input) return;
    function update() {
      var value = normalizeHex(input.value, fallback);
      state.settings[key] = value;
      input.value = value;
      if (output) output.textContent = value.toUpperCase();
      if (affectsAppearance) applyAppearance(false);
      save();
      syncNativeTimer(true);
      haptic(4);
    }
    input.addEventListener("input", update);
    input.addEventListener("change", update);
  }

  function bindSwitch(input, key, after) {
    if (!input) return;
    input.addEventListener("change", function () {
      state.settings[key] = input.checked;
      save();
      applyAppearance(true);
      if (after) after();
      updateAll();
    });
  }

  function armTwoStep(button, action) {
    var label = button.querySelector(".row-label");
    if (!label) return;
    if (button.dataset.armed === "1") {
      button.dataset.armed = "0";
      label.textContent = button.dataset.originalLabel || label.textContent;
      action();
      return;
    }
    button.dataset.armed = "1";
    button.dataset.originalLabel = label.textContent;
    label.textContent = "再点一次确认";
    setTimeout(function () {
      if (button.dataset.armed === "1") {
        button.dataset.armed = "0";
        label.textContent = button.dataset.originalLabel;
      }
    }, 3000);
  }

  function clearCompletedTasks() {
    state.tasks = state.tasks.filter(function (task) {
      return !task.completed;
    });
    if (!findTask(state.selectedId)) {
      state.selectedId = state.tasks.length ? state.tasks[0].id : null;
    }
    state.alarmQueue = state.alarmQueue.filter(function (id) {
      return !!findTask(id);
    });
    save();
    renderTasks();
    renderChips();
    updateAll();
    toast("已清空已完成任务");
  }

  /** 分组重置：只动这一组的设置，任务和别的组不受影响。 */
  var SETTINGS_GROUPS = {
    overlay: [
      "overlayEnabled", "overlayNameSize", "overlayTimeSize", "overlayButtonSize",
      "overlayShowName", "overlayShowReset", "overlayShowDismiss", "overlayTopOffset",
      "overlayWidth", "overlayRadius", "overlayBgColor", "overlayOpacity",
      "overlayPadTop", "overlayPadBottom", "overlayPadSide", "overlayRowGap",
      "overlayFont", "overlayTimeFont", "overlayWeight", "overlayAlign",
      "overlayLineHeight", "overlayLetterSpacing",
      "overlayNameColorOn", "overlayNameColor", "overlayTimeColorOn", "overlayTimeColor",
      "overlayTouchThrough",
    ],
    top: [
      "topNameSize", "topMinSize", "topMaxLines", "topTimeSize", "topButtonSize",
      "topShowReset", "topLayout", "topAutoShrink", "showSubtitle", "showProgress",
      "topFont", "topTimeFont", "topWeight", "topAlign",
      "topLineHeight", "topLetterSpacing",
      "topNameColorOn", "topNameColor", "topTimeColorOn", "topTimeColor",
    ],
  };

  function resetSettingsGroup(keys) {
    // 悬浮条那组还要把原生的拖动位置/缩放一起还原
    if (keys === SETTINGS_GROUPS.overlay) {
      var bridge = nativeBridge();
      if (bridge && typeof bridge.resetOverlayExtras === "function") {
        try {
          bridge.resetOverlayExtras();
        } catch (err) {
          /* ignore */
        }
      }
    }
    keys.forEach(function (key) {
      state.settings[key] = DEFAULT_SETTINGS[key];
    });
    state.settings = normalizeSettings(state.settings);
    save();
    applyAppearance(true);
    applySettingsUI();
    syncNativeTimer(true);
    haptic(10);
  }

  function resetAllSettings() {
    var customSound = state.customSound;
    state.settings = normalizeSettings(null);
    state.customSound = customSound;
    save();
    applyAppearance(true);
    applySettingsUI();
    syncNativeTimer(true);
    renderBar();
    haptic(10);
    toast("设置已恢复默认");
  }

  function clearAllData() {
    state.tasks = [];
    state.selectedId = null;
    state.alarmQueue = [];
    state.settings = normalizeSettings(null);
    if (state.customSound) URL.revokeObjectURL(state.customSound.url);
    state.customSound = null;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (err) {
      /* ignore */
    }
    mediaDelete("custom").catch(function () {});
    save();
    renderTasks();
    renderChips();
    applySettingsUI();
    updateAll();
    setView("list");
    toast("已清空全部数据");
  }

  function bindEvents() {
    attachNumberBoxes();

    el.addForm.addEventListener("submit", function (event) {
      event.preventDefault();
      addTask(el.addInput.value);
    });

    el.addInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        addTask(el.addInput.value);
      }
    });
    el.addInput.addEventListener("input", function () {
      autoGrow(el.addInput, 220);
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

    el.alertModeSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-mode]");
      if (!btn) return;
      state.settings.alertMode = btn.dataset.mode;
      save();
      applySettingsUI();
      haptic(8);
      toast(ALERT_NOTE[state.settings.alertMode]);
    });

    el.soundSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-sound]");
      if (!btn) return;
      if (btn.dataset.sound === "custom" && !state.customSound) {
        toast("请选择一个本地音频文件");
        el.soundFile.click();
        return;
      }
      state.settings.sound = btn.dataset.sound;
      save();
      applySettingsUI();
      haptic(6);
      if (btn.dataset.sound !== "custom") ringer.preview(state.settings.sound);
    });

    el.customSoundPick.addEventListener("click", function () {
      el.soundFile.click();
    });
    el.customSoundClear.addEventListener("click", function () {
      clearCustomSound();
      toast("已删除本地音频");
    });
    el.soundFile.addEventListener("change", function () {
      var file = el.soundFile.files && el.soundFile.files[0];
      el.soundFile.value = "";
      if (!file) return;
      setCustomSoundFromBlob(file, file.name).catch(function (err) {
        toast(err.message || "音频加载失败");
      });
    });

    el.previewSound.addEventListener("click", previewCurrentSound);
    el.previewVibration.addEventListener("click", function () {
      previewVibration(state.settings.vibratePattern);
    });

    bindRange(el.volumeRange, el.volumeOut, "volume", "%", 0, 100, function (value) {
      ringer.setVolume(value);
    });
    bindRange(el.topNameRange, el.topNameOut, "topNameSize", "px", 1, 200);
    bindRange(el.topMinRange, el.topMinOut, "topMinSize", "px", 1, 200);
    bindRange(el.topTimeRange, el.topTimeOut, "topTimeSize", "px", 1, 400);
    bindRange(el.topButtonRange, el.topButtonOut, "topButtonSize", "px", 1, 200);
    bindRange(el.overlayOpacityRange, el.overlayOpacityOut, "overlayOpacity", "%", 0, 100);
    bindRange(el.overlayNameRange, el.overlayNameOut, "overlayNameSize", "px", 1, 200);
    bindRange(el.overlayTimeRange, el.overlayTimeOut, "overlayTimeSize", "px", 1, 400);
    bindRange(el.overlayButtonRange, el.overlayButtonOut, "overlayButtonSize", "px", 1, 200);
    bindRange(el.overlayOffsetRange, el.overlayOffsetOut, "overlayTopOffset", "px", -1000, 4000);
    bindRange(el.overlayRadiusRange, el.overlayRadiusOut, "overlayRadius", "px", 0, 200);
    bindRange(el.overlayPadTopRange, el.overlayPadTopOut, "overlayPadTop", "px", 0, 400);
    bindRange(el.overlayPadBottomRange, el.overlayPadBottomOut, "overlayPadBottom", "px", 0, 400);
    bindRange(el.overlayPadSideRange, el.overlayPadSideOut, "overlayPadSide", "px", 0, 400);
    bindRange(el.overlayRowGapRange, el.overlayRowGapOut, "overlayRowGap", "px", -200, 400);

    bindColor(el.accentColor, el.accentColorHex, "accentColor", "#2f6bdf", true);
    bindColor(el.overlayBgColor, el.overlayBgColorHex, "overlayBgColor", "#1b2430", false);
    bindRange(el.timerNameRange, el.timerNameOut, "timerNameSize", "px", 1, 200);
    bindRange(el.timerDigitsRange, el.timerDigitsOut, "timerDigitsSize", "px", 1, 400);
    bindRange(el.alarmNameRange, el.alarmNameOut, "alarmNameSize", "px", 1, 200);

    bindSwitch(el.topAutoShrink, "topAutoShrink");
    bindSwitch(el.topShowReset, "topShowReset");
    bindSwitch(el.showSubtitleToggle, "showSubtitle");
    bindSwitch(el.showProgressToggle, "showProgress");
    bindSwitch(el.showRingToggle, "showRing");
    bindSwitch(el.showDoneStatsToggle, "showDoneStats");
    bindSwitch(el.keepAwakeToggle, "keepAwake", syncWakeLock);

    el.overlayWidthSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-owidth]");
      if (!btn) return;
      state.settings.overlayWidth = btn.dataset.owidth;
      save();
      applySettingsUI();
      syncNativeTimer(true);
      haptic(6);
    });

    bindSwitch(el.overlayShowName, "overlayShowName", function () {
      syncNativeTimer(true);
    });
    bindSwitch(el.overlayShowReset, "overlayShowReset", function () {
      syncNativeTimer(true);
    });
    bindSwitch(el.overlayShowDismiss, "overlayShowDismiss", function () {
      syncNativeTimer(true);
    });
    bindSwitch(el.overlayTouchThrough, "overlayTouchThrough", function () {
      syncNativeTimer(true);
    });

    el.topLinesSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-lines]");
      if (!btn) return;
      state.settings.topMaxLines = Number(btn.dataset.lines);
      save();
      applySettingsUI();
      haptic(6);
    });

    el.topLayoutSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-layout]");
      if (!btn) return;
      state.settings.topLayout = btn.dataset.layout;
      save();
      applySettingsUI();
      haptic(6);
    });

    el.ringDurationSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-duration]");
      if (!btn) return;
      state.settings.ringDuration = Number(btn.dataset.duration);
      save();
      applySettingsUI();
      haptic(6);
    });

    el.vibPatternSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-pattern]");
      if (!btn) return;
      state.settings.vibratePattern = btn.dataset.pattern;
      save();
      applySettingsUI();
      previewVibration(state.settings.vibratePattern);
    });

    el.themeSeg.addEventListener("click", function (event) {
      var btn = event.target.closest("button[data-theme-choice]");
      if (!btn) return;
      state.settings.theme = btn.dataset.themeChoice;
      save();
      applySettingsUI();
      haptic(6);
    });

    el.overlayToggle.addEventListener("change", function () {
      state.settings.overlayEnabled = el.overlayToggle.checked;
      save();
      applySettingsUI();
      syncNativeTimer(true);
      if (state.settings.overlayEnabled) ensureOverlayPermission();
    });

    el.overlayPermissionRow.addEventListener("click", function () {
      var bridge = nativeBridge();
      if (!bridge || typeof bridge.requestOverlayPermission !== "function") return;
      try {
        bridge.requestOverlayPermission();
      } catch (err) {
        /* ignore */
      }
      toast("请允许“显示在其他应用上层”");
    });

    el.clearDoneRow.addEventListener("click", function () {
      armTwoStep(el.clearDoneRow, clearCompletedTasks);
    });
    el.clearAllRow.addEventListener("click", function () {
      armTwoStep(el.clearAllRow, clearAllData);
    });

    wireTypography("overlay", "overlay");
    wireTypography("top", "top");

    el.overlayResetRow.addEventListener("click", function () {
      armTwoStep(el.overlayResetRow, function () {
        resetSettingsGroup(SETTINGS_GROUPS.overlay);
        toast("悬浮条设置已恢复默认");
      });
    });

    el.topResetRow.addEventListener("click", function () {
      armTwoStep(el.topResetRow, function () {
        resetSettingsGroup(SETTINGS_GROUPS.top);
        toast("应用内顶部条设置已恢复默认");
      });
    });

    el.settingsResetRow.addEventListener("click", function () {
      armTwoStep(el.settingsResetRow, resetAllSettings);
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
    if (
      state.tasks.some(function (t) {
        return t.running;
      })
    ) {
      ensureNativeNotificationPermission();
    }

    renderTasks();
    renderChips();
    applySettingsUI();
    bindEvents();
    loadCustomSound().then(function () {
      applySettingsUI();
    });
    el.ringFill.style.strokeDasharray = String(RING_C);
    el.ringFill.style.strokeDashoffset = String(RING_C);
    updateAll();
    // 进程被系统杀掉后重新打开：先让原生状态（暂停/取消/到点）覆盖本地缓存，再开始同步
    applyNativeState();
    booted = true;
    setView("list");
    var hashView = String(location.hash || "").replace("#", "");
    if (hashView === "timer" || hashView === "settings" || hashView === "list") {
      setView(hashView);
    }
    tick();
    tickTimer = setInterval(tick, 200);
    syncWakeLock();
    consumeNativeAlarm();
    syncNativeTimer(true);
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
      startAlarmEffects();
      document.body.classList.add("alarm-open");
      requestAnimationFrame(fitAlarmName);
    },
    toggleTask: toggleTask,
    addTask: addTask,
    tick: tick,
    fitText: fitText,
    refit: function () {
      applyAppearance(true);
      fitAlarmName();
    },
    previewSound: previewCurrentSound,
    previewVibration: function () {
      previewVibration(state.settings.vibratePattern);
    },
    getRinger: function () {
      return {
        playing: ringer.playing,
        volume: ringer.volume,
        hasAudio: !!ringer.audio,
        pattern: ringer.pattern,
      };
    },
    setCustomSound: function (dataUrl, name) {
      return fetch(dataUrl)
        .then(function (res) {
          return res.blob();
        })
        .then(function (blob) {
          return setCustomSoundFromBlob(blob, name || "测试音频");
        });
    },
    clearCustomSound: clearCustomSound,
    clearCompletedTasks: clearCompletedTasks,
    clearAllData: clearAllData,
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
    syncNativeTimer(true);
  };
  window.__onAndroidResume = function () {
    applyNativeState();
    applySettingsUI();
    tick();
    consumeNativeAlarm();
    syncNativeTimer(true);
    syncWakeLock();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
