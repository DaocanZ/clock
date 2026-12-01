# 我的时钟 · 安卓版

一个为手机重新设计的「顶部常驻倒计时」时钟：

- **顶部一条 58px 起的倒计时条**：左边任务名 + 状态，右边大号 `MM:SS`，旁边「暂停/继续」「重置」。滚动清单、切换页面时它始终吸顶，不占太多屏幕。
- **任务名永远显示完整**：不省略、不截断；太长时按比例自动缩小（默认 3 行，可设置 1~4 行 / 最小字号 / 是否自动缩小），缩到最小仍放不下时宁可让顶部条长高，也不省略文字。
- **提醒方式三选一 + 静音**：`铃声` / `仅震动` / `铃声+震动` / `静音`；铃声与震动分别有自己的详细设置。
- 铃声：经典 / 清脆 / 低沉 / **本地音频文件**（8MB 内，IndexedDB 保存）；可调音量、一直响 / 20 秒 / 只响一次、试听。
- 震动：轻柔 / 标准 / 强烈，可试听；APK 内置原生震动桥，WebView 不支持 `navigator.vibrate` 时也能“仅震动”。
- 显示设置：顶部任务字号、最小字号、最多行数、时间数字字号、状态副标题、进度线；计时页任务字号、数字字号、圆环开关；闹钟任务字号、完成统计开关。
- 其他：深色模式（跟随系统 / 浅色 / 深色）、屏幕常亮、系统通知、清空已完成 / 清空全部。
- 任务清单：新增 / 改名 / 每轮时长 / 预计完成 / 标记完成 / 删除，**新任务排最上方**；实际用时跨轮累计。
- 计时按结束时间戳计算，切后台/锁屏回来会按真实时间补齐；数据本地保存。

![手机效果模拟](screenshots/07-phone-frame.png)

## 目录结构

```
android/
├── web/                    # 页面本体（离线 Web App，PWA 与 APK 共用）
│   ├── index.html
│   ├── styles.css
│   ├── app.js              # UI / 提醒方式 / 自动缩放 / 持久化
│   ├── engine.js           # 纯计时逻辑（Node 单测直接 require）
│   ├── manifest.webmanifest
│   ├── sw.js               # 离线缓存
│   └── icons/
├── wrapper/                # 原生 Android 壳（WebView）
│   ├── AndroidManifest.xml
│   ├── res/
│   └── src/com/daocan/myclock/MainActivity.java
├── keystore/debug.keystore # 固定调试签名，保证覆盖安装时签名一致
├── build-apk.ps1           # 无需 Gradle 的 APK 构建脚本
├── serve.py                # 本地预览服务器
├── tests/
│   ├── engine.test.mjs     # 15 项计时逻辑单测
│   ├── ui.e2e.mjs          # 83 项真实浏览器 UI/交互测试 + 截图
│   └── phone.html          # 模拟手机外框
└── screenshots/            # 自动化生成的验收截图
```

## 安装到手机

### 方式一：APK（推荐）

构建产物：`android/dist/MyClock-1.1.0.apk`（约 205 KB，minSdk 24 / Android 7.0+）。

1. 把 APK 传到手机（数据线 / 网盘 / 微信文件传输均可）；
2. 点击安装，若提示「禁止安装未知来源」，在系统设置里允许对应应用安装；
3. 打开「我的时钟」，添加任务即可开始。

> 仓库没有提交 `android/dist/`（见根目录 `.gitignore`），请在本机执行下面的构建脚本生成，或直接使用已构建好的文件。APK 使用 `android/keystore/debug.keystore` 调试签名，仅适合自用/侧载；重复构建签名一致，可以直接覆盖升级。

### 方式二：PWA（手机浏览器）

```bash
python android/serve.py        # 默认 8000 端口
```

电脑打开 `http://127.0.0.1:8000/web/index.html`，手机同一局域网打开 `http://<电脑IP>:8000/web/index.html`。

> 手机通过 `http://局域网IP` 访问时不是安全上下文，浏览器不会注册 Service Worker、也无法「添加到主屏幕」。想当 PWA 安装，需要把 `android/web/` 部署到任意 HTTPS 静态站点（GitHub Pages、Cloudflare Pages 等），然后在 Chrome 菜单里「安装应用 / 添加到主屏幕」。

## 构建 APK

不需要 Gradle / Android Studio，只要 JDK + Android SDK 的 `build-tools` 和 `platform`：

- JDK 8+（`JAVA_HOME` 指向即可，JDK 17/21 都可以）
- `build-tools`（包含 `aapt2`、`d8`、`zipalign`、`apksigner`）
- `platform`（包含 `android.jar`，脚本用 android-35 编译，targetSdk 34）

把 SDK 放到 `.android-sdk/`（脚本会自动找），或显式传入：

```powershell
powershell -ExecutionPolicy Bypass -File android\build-apk.ps1 -SdkDir D:\Android\Sdk
```

脚本会：

1. 复制 `android/web` 到 APK 的 `assets/`；
2. `javac` 编译 `wrapper/src`，`d8` 生成 `classes.dex`；
3. `aapt2` 编译资源并链接 APK；
4. 追加 dex、`zipalign`、用固定调试密钥签名，输出 `android/dist/MyClock-1.1.0.apk`；
5. 校验签名与 badging。

## 设置项一览

| 分组 | 可设置 |
| --- | --- |
| 提醒方式 | 铃声 / 仅震动 / 铃声+震动 / 静音 |
| 铃声 | 经典 / 清脆 / 低沉 / 自定义本地音频、音量、一直响 / 20 秒 / 只响一次、试听 |
| 震动 | 轻柔 / 标准 / 强烈、试听 |
| 顶部倒计时条 | 任务字号 9~22px、自动缩小开关、最小字号 7~16px、最多 1~4 行、时间字号 18~36px、状态副标题开关、进度线开关 |
| 计时页 | 任务字号 10~28px、数字字号 36~88px、圆环开关 |
| 提醒弹窗 | 任务字号 12~30px、完成后弹出统计开关 |
| 通用 | 跟随系统 / 浅色 / 深色、屏幕常亮、系统通知 |
| 数据 | 清空已完成任务、清空全部数据 |

## 测试

```bash
# 纯逻辑单测（不需要浏览器）
node android/tests/engine.test.mjs

# 真实浏览器 UI 模拟测试：412×915 安卓视口，83 项检查 + 13 张截图
node android/tests/ui.e2e.mjs
```

`ui.e2e.mjs` 使用本机 Chromium（Playwright 缓存 / Chrome / Edge）的 DevTools 协议，不需要 `npm install`。它会启动一个临时静态服务器，验证：

- 顶部条高度、字号、吸顶、进度、暂停时间冻结
- 新增任务、详情弹层改时长/预计、开始计时
- 2 秒真实倒计时归零 → 闹钟 → 关闭
- **铃声 / 仅震动 / 两者 / 静音四种提醒方式**
- **本地自定义铃声（IndexedDB）试听与删除**
- **40 字长任务名在顶部条 / 计时页 / 闹钟里完整显示，2 行模式下进一步自动缩小**
- 字号滑杆、深色主题、设置刷新恢复、360px 窄屏无溢出
- 完成统计、无未捕获 JS 异常

截图输出到 `android/screenshots/`：

| 文件 | 内容 |
| --- | --- |
| `01-list.png` | 任务清单 + 顶部倒计时条 |
| `02-timer.png` | 大字计时页（完整任务名） |
| `03-settings.png` | 设置页：提醒方式 / 铃声 / 音量 / 震动 |
| `03b-settings-display.png` | 设置页：字号 / 行数 / 进度线 |
| `04-task-sheet.png` | 任务详情弹层 |
| `05-alarm.png` | 时间到闹钟 |
| `06-completed.png` | 完成统计 |
| `07-phone-frame.png` | 模拟安卓手机外框 |
| `08-narrow.png` | 360px 窄屏 |
| `08b-narrow-long.png` | 360px 窄屏 + 超长任务名 |
| `09-dark.png` | 深色模式 |
| `10-long-name.png` | 40 字长任务名完整显示 |
| `11-alarm-long.png` | 长任务名闹钟 |

## 已知限制

- 顶部条是**应用内常驻**（WebView / 浏览器页面内），不是 Android 系统悬浮窗；退到桌面后看不到。
- 计时按 `endAt` 时间戳计算，切后台/锁屏回来会补齐；但如果系统杀掉进程，后台那一刻不会响铃，下次打开会静默结束。
- 当前是 WebView 壳，未接入 Android 前台服务/通知栏倒计时；如需要可以后续补一个前台服务。
- 数据保存在 WebView / 浏览器的 `localStorage`，清除应用数据会丢失；自定义铃声存在 IndexedDB，同样会随应用数据清除；与桌面版数据不互通。
- 仅包含简体中文界面。

## 与桌面版的关系

桌面版（PySide6）位于仓库根目录 `app/`，功能与安卓版一致，但 UI 独立实现。安卓版复用了桌面版的产品语义：

- 每轮倒计时（默认 10 分钟）与预计完成时间（默认 20 分钟）相互独立；
- 实际用时只在倒计时真实运行时累计，暂停/重置不清零，跨轮累计；
- 新任务排最上方；完成时对比预计/实际并给出鼓励语。
