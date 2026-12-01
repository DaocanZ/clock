import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const E = require("../web/engine.js");

const T = 1_700_000_000_000; // 固定时间戳，测试完全确定性

test("formatMs：不足 1 小时用 MM:SS，超过用 HH:MM:SS", () => {
  assert.equal(E.formatMs(0), "00:00");
  assert.equal(E.formatMs(999), "00:00");
  assert.equal(E.formatMs(59_000), "00:59");
  assert.equal(E.formatMs(600_000), "10:00");
  assert.equal(E.formatMs(3_599_000), "59:59");
  assert.equal(E.formatMs(3_600_000), "01:00:00");
  assert.equal(E.formatMs(3_661_000), "01:01:01");
  assert.equal(E.formatMs(-5000), "00:00");
});

test("formatDuration：中文时长", () => {
  assert.equal(E.formatDuration(0), "0 秒");
  assert.equal(E.formatDuration(30), "30 秒");
  assert.equal(E.formatDuration(90), "1 分 30 秒");
  assert.equal(E.formatDuration(600), "10 分");
  assert.equal(E.formatDuration(3600), "1 小时");
  assert.equal(E.formatDuration(3660), "1 小时 1 分");
});

test("createTask：默认每轮 10 分钟、预计 20 分钟", () => {
  const task = E.createTask("写周报");
  assert.equal(task.name, "写周报");
  assert.equal(task.roundSeconds, 600);
  assert.equal(task.remainingMs, 600_000);
  assert.equal(task.expectedSeconds, 1200);
  assert.equal(task.workedMs, 0);
  assert.equal(task.running, false);
  assert.equal(E.createTask("   ").name, "未命名任务");
  assert.equal(task.id.length > 0, true);
});

test("开始 → 计时推进 → 暂停，实际用时只在运行中累加", () => {
  const task = E.createTask("A");
  assert.equal(E.startTask(task, T), true);
  assert.equal(task.running, true);
  assert.equal(task.endAt, T + 600_000);

  let finished = E.tickTasks([task], T + 10_000);
  assert.deepEqual(finished, []);
  assert.equal(task.remainingMs, 590_000);
  assert.equal(task.workedMs, 10_000);

  E.pauseTask(task, T + 10_000);
  assert.equal(task.running, false);
  assert.equal(task.remainingMs, 590_000);
  E.tickTasks([task], T + 20_000);
  assert.equal(task.workedMs, 10_000, "暂停期间不应累加");

  assert.equal(E.startTask(task, T + 60_000), true);
  assert.equal(task.endAt, T + 650_000);
  E.tickTasks([task], T + 70_000);
  assert.equal(task.remainingMs, 580_000);
  assert.equal(task.workedMs, 20_000, "继续后只累加真实计时的时间");
});

test("倒计时归零：只触发一次 finished，实际用时不超过一轮", () => {
  const task = E.createTask("B", { roundSeconds: 5 });
  E.startTask(task, T);
  const first = E.tickTasks([task], T + 5_000);
  assert.equal(first.length, 1);
  assert.equal(first[0], task);
  assert.equal(task.remainingMs, 0);
  assert.equal(task.running, false);
  assert.equal(task.workedMs, 5_000);

  const second = E.tickTasks([task], T + 60_000);
  assert.equal(second.length, 0);
  assert.equal(task.workedMs, 5_000, "结束后不再累加");

  // 归零后再开始 = 开始新一轮
  assert.equal(E.startTask(task, T + 60_000), true);
  assert.equal(task.remainingMs, 5_000);
  E.tickTasks([task], T + 63_000);
  assert.equal(task.workedMs, 8_000, "跨轮累计实际用时");
});

test("重置：剩余回到整轮，实际用时保留", () => {
  const task = E.createTask("C");
  E.startTask(task, T);
  E.tickTasks([task], T + 30_000);
  E.resetTask(task);
  assert.equal(task.running, false);
  assert.equal(task.remainingMs, 600_000);
  assert.equal(task.workedMs, 30_000);
});

test("修改每轮时长会停止计时并重置本轮，不影响实际用时/预计", () => {
  const task = E.createTask("D", { expectedSeconds: 1200 });
  E.startTask(task, T);
  E.tickTasks([task], T + 10_000);
  E.setRoundSeconds(task, 300);
  assert.equal(task.roundSeconds, 300);
  assert.equal(task.remainingMs, 300_000);
  assert.equal(task.running, false);
  assert.equal(task.workedMs, 10_000);
  assert.equal(task.expectedSeconds, 1200);

  E.setExpectedSeconds(task, 1800);
  assert.equal(task.expectedSeconds, 1800);
  assert.equal(task.roundSeconds, 300);
});

test("标记完成会暂停计时；恢复后可以继续", () => {
  const task = E.createTask("E");
  E.startTask(task, T);
  E.tickTasks([task], T + 10_000);
  E.markComplete(task, true, T + 10_000);
  assert.equal(task.completed, true);
  assert.equal(task.running, false);
  assert.equal(task.remainingMs, 590_000);
  assert.equal(task.workedMs, 10_000);

  E.markComplete(task, false, T + 20_000);
  assert.equal(task.completed, false);
  assert.equal(E.startTask(task, T + 20_000), true);
  assert.equal(task.running, true);
});

test("完成统计：提前 / 超时 / 匹配", () => {
  const early = E.createTask("早", { expectedSeconds: 1200, workedMs: 800_000 });
  const earlyStats = E.completionStats(early);
  assert.equal(earlyStats.tone, "good");
  assert.equal(earlyStats.diffMs, -400_000);
  assert.match(earlyStats.remark, /比预计少 06:40/);

  const late = E.createTask("晚", { expectedSeconds: 1200, workedMs: 1_500_000 });
  const lateStats = E.completionStats(late);
  assert.equal(lateStats.tone, "warn");
  assert.match(lateStats.remark, /超出预计 05:00/);

  const exact = E.createTask("准", { expectedSeconds: 1200, workedMs: 1_200_000 });
  assert.equal(E.completionStats(exact).tone, "good");

  const noExpected = E.createTask("无预计", { expectedSeconds: 0, workedMs: 42_000 });
  assert.equal(E.completionStats(noExpected).tone, "good");
});

test("顶部条选择：优先剩余最少的运行任务", () => {
  const a = E.createTask("A");
  const b = E.createTask("B");
  const c = E.createTask("C", { completed: true });
  a.running = true;
  a.remainingMs = 120_000;
  b.running = true;
  b.remainingMs = 80_000;
  assert.equal(E.activeTask([a, b, c], a.id), b);

  b.running = false;
  assert.equal(E.activeTask([a, b, c], b.id), a, "仍有运行任务时优先运行任务");
  a.running = false;
  assert.equal(E.activeTask([a, b, c], b.id), b, "没有运行任务时优先选中任务");
  assert.equal(E.activeTask([c], null), null, "全部完成时没有活动任务");
});

test("序列化 / 反序列化：运行状态可以跨刷新恢复", () => {
  const task = E.createTask("持久化", { roundSeconds: 600, expectedSeconds: 900 });
  E.startTask(task, T);
  E.tickTasks([task], T + 20_000);

  const saved = JSON.parse(JSON.stringify(E.serializeTasks([task])));
  assert.equal(saved[0].running, true);
  assert.equal(saved[0].remainingMs, 580_000);

  const [restored] = E.deserializeTasks(saved, T);
  assert.equal(restored.running, true);
  assert.equal(restored.remainingMs, 580_000);
  assert.equal(restored.endAt, T + 600_000);

  // 页面关闭了 30 秒后再打开：按真实时间补齐
  const expired = E.resumeTasks([restored], T + 30_000);
  assert.deepEqual(expired, []);
  assert.equal(restored.remainingMs, 570_000);
  assert.equal(restored.workedMs, 30_000);
});

test("关闭期间倒计时结束：静默结束，不补响闹钟", () => {
  const task = E.createTask("过期", { roundSeconds: 10 });
  E.startTask(task, T);
  const saved = JSON.parse(JSON.stringify(E.serializeTasks([task])));
  const [restored] = E.deserializeTasks(saved, T);
  const expired = E.resumeTasks([restored], T + 60_000);
  assert.equal(expired.length, 1);
  assert.equal(restored.remainingMs, 0);
  assert.equal(restored.running, false);
  assert.equal(restored.workedMs, 10_000, "只累计到这一轮结束，不把关闭后的时间算进去");
});

test("兼容桌面版的 round_seconds / expected_seconds 字段", () => {
  const [task] = E.deserializeTasks(
    [{ name: "桌面导入", round_seconds: 900, expected_seconds: 1800, worked_ms: 60_000 }],
    T
  );
  assert.equal(task.roundSeconds, 900);
  assert.equal(task.remainingMs, 900_000);
  assert.equal(task.expectedSeconds, 1800);
  assert.equal(task.workedMs, 60_000);
});

test("边界：0 时长不能开始；暂停未运行任务无副作用；比例在 0~1", () => {
  const task = E.createTask("零", { roundSeconds: 0 });
  assert.equal(E.startTask(task, T), false);
  assert.equal(task.running, false);

  const paused = E.createTask("暂停", {});
  E.pauseTask(paused, T);
  assert.equal(paused.remainingMs, 600_000);

  const ratio = E.createTask("比例", { roundSeconds: 100 });
  ratio.remainingMs = 250_000;
  assert.equal(E.remainingRatio(ratio), 1);
  assert.equal(E.elapsedRatio(ratio), 0);
  ratio.remainingMs = -1000;
  assert.equal(E.remainingRatio(ratio), 0);
  assert.equal(E.elapsedRatio(ratio), 1);
  assert.equal(E.isEnded(ratio), true);
});

test("多个任务互不影响", () => {
  const a = E.createTask("A", { roundSeconds: 60 });
  const b = E.createTask("B", { roundSeconds: 120 });
  E.startTask(a, T);
  E.tickTasks([a, b], T + 10_000);
  assert.equal(a.remainingMs, 50_000);
  assert.equal(b.remainingMs, 120_000);
  assert.equal(b.workedMs, 0);
});
