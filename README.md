# 南财抢课助手

> 南京财经大学新教务（`jwxt.nufe.edu.cn`）的 Edge 抢课助手，Tampermonkey 用户脚本。
> **录制一次真实选课请求 → 服务器对时 → 定时毫秒级重放**，不破解、不硬编码任何接口。

[![Release](https://img.shields.io/github/v/release/leng-re/nufe-course-grabber?label=release)](https://github.com/leng-re/nufe-course-grabber/releases/latest)
[![Install](https://img.shields.io/badge/install-.user.js-brightgreen)](https://github.com/leng-re/nufe-course-grabber/releases/download/v1.0.0/nufe-course-grabber.user.js)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![platform](https://img.shields.io/badge/Edge%20%2F%20Chrome-用户脚本-orange)

![界面截图](docs/screenshot.png)

---

## 它是什么

新教务是 EAMS 系系统，选课接口在登录墙后面 —— 照抄别人项目里写死的 URL 基本对不上，学校一改版就全废。

所以这里换个思路：**把你自己点「选课」发出的那个请求录下来**（方法、地址、请求体、登录态 Cookie），到点以后按毫秒级节奏原样重放，直到返回「选课成功」为止。

- 不用知道接口长什么样，改版了重新录一次就行
- 只在你自己已登录的浏览器里重放你自己的操作，不绕过任何服务端校验
- 数据全部留在本机 `localStorage`（键名 `nufe_grabber_v1`），不联网、不上传

---

## 安装（五分钟，只需一次）

1. **装 Tampermonkey**：Edge 打开 `https://microsoftedge.microsoft.com/addons` 搜 `Tampermonkey` → 获取 → 添加扩展。
2. **装脚本**（三选一）：
   - **推荐**：点上面的 `install` 徽章（或 [Releases](https://github.com/leng-re/nufe-course-grabber/releases/latest) 里的 `nufe-course-grabber.user.js`）→ Tampermonkey 自动弹出安装页 → 安装
   - 直接打开这条原始链接（永远是最新版）：
     `https://raw.githubusercontent.com/leng-re/nufe-course-grabber/main/南财抢课助手.user.js`
   - 下载仓库里的 `南财抢课助手.user.js`，在 Tampermonkey 面板「实用工具 → 从文件导入」，或直接把文件拖进浏览器窗口
3. **验证**：打开 `https://jwxt.nufe.edu.cn/student/home`，右上角应浮出「抢课助手」面板。

> 面板不出现 = ① Tampermonkey 没开 ② 地址不对 ③ 站点 CSP 拦了注入。第三种按 `F12` 打开 Console，把 `.user.js` 全文粘进去回车即可（脚本头 `// ==UserScript==` 只是注释，不影响运行）。

---

## 三步抢课

### 1️⃣ 录制（换一门课就重录一次）

1. 正常登录，进到**选课页面**，看到要抢的课
2. 面板点「**开始录制**」
3. **手动**点一次那门课的「选课」按钮 —— 现在没到时间，多半弹「人数已满」，**没关系，要的就是这个请求**
4. 点「**停止录制**」

列表里会出现一条请求，形如 `POST /student/xxx/choose`。点名字可改名，点「测」立刻发一次看返回，点「删」删除。

- 抢**几门课**就录几条，都勾上，脚本轮流发
- **开抢前 1~2 分钟重录一次**：有的系统带一次性 token，录太早会失效

### 2️⃣ 定时间

- 页面上写着「本轮选课时间：xxxx-xx-xx 08:00 开始」→ 脚本**进页面自动填好**时间框
- 没有自动填 → 点「**从页面抓时间**」，它会列出页面里所有时间让你选
- 都没有 → 手填
- 顺手点「**校准服务器时间**」，偏差会算到 ±0.5 秒内（HTTP `Date` 只到秒，脚本按区间中点补偿）

### 3️⃣ 开抢

- 「**定时开抢**」：按设定时间自动开火，抢到自动停
- 「**立即抢**」：来不及定时、名额刚放出时直接开打
- 「**停止**」：随时刹车

抢到后面板绿框 + 三声提示音 + 标签页标题加 ✅。

---

## 开抢当天的时间线

| 时间 | 做什么 |
|---|---|
| 提前 10 分钟 | 登录 → 进选课页 → 录制 → 校准时间 |
| 提前 5 分钟 | 提前量设 `5000`，点「定时开抢」，**别关这个页面**（切标签页没事） |
| 开抢瞬间 | 脚本提前 5 秒进入连发，每 100ms 一次，命中即停 |
| 抢到之后 | 回页面**手动刷新**，确认「已选课程」里真有这门课 |

> 学校接口有时先返回 success、后台队列再处理。脚本停止只代表请求成功，务必自己再看一眼结果页。

---

## 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| 提前 | 5000 ms | 提前多久进入连发。太小容易卡在零点抖动 |
| 间隔 | 100 ms | 两次请求间隔。别低于 50，容易被风控 |
| 抖动 | 0 ms | 在间隔上随机加减，想更像人手设 50~200 |
| 上限 | 5000 次 | 达到次数还没抢到就停，防止挂一夜 |

「高级设置」里还能改：

- **成功正则 / 失败关键字**：判定返回算不算抢到。默认覆盖「选课成功 / code:0 / success:true」和「人数已满 / 已选 / 冲突 / 未开放」，学校换话术就在这里加词
- **自动点击**：让脚本自己在页面上找按钮点（填按钮文字，可选课程名限定行）。默认关，正常用录制重放就够
- **记录所有请求**：排查用，平时别开

---

## 排错

| 现象 | 原因 / 处理 |
|---|---|
| 面板不出来 | Tampermonkey 未启用 / 地址不对 / 站点 CSP → 用上面的控制台兜底法 |
| 录制是空的 | 选课请求可能在 iframe 里，脚本会跨框架嗅探；仍抓不到就先进 iframe 再点，或勾「记录所有请求」看看 |
| 一直「人数已满」 | 正常，说明请求有效、只是真没名额 |
| 一直「未登录 / 请重新登录」 | 会话过期，重登后重录 |
| 「请求不合法 / 签名错误 / token 失效」 | 站点带一次性凭证 → 重录，或把间隔调到 200ms |
| 提示音没响 | 先点一下页面任意位置（浏览器要求先有用户交互才能播音） |
| 抢到但页面没变化 | 手动刷新选课结果页确认 |

---

## 仓库结构

```
南财抢课助手.user.js     脚本本体（Tampermonkey 用户脚本，单文件无依赖）
README.md                本文件
docs/screenshot.png      界面截图（离线 mock 测试环境）
_test/build_mock.py      离线自测：把脚本内联进 mock.html
_test/mock.html          生成的测试页，自带断言，浏览器打开即跑
LICENSE                  MIT
```

### 本地自测

```bash
python _test/build_mock.py        # 生成 _test/mock.html
# 用 Edge 打开 _test/mock.html，左侧应打出 >>> PASS <<<
```

`build_mock.py` 会把 `.user.js` 原样内联进 `mock.html`，改了脚本重跑一次即可。整个测试离线进行，不碰真实教务系统。

---

## 免责声明

- 本项目**仅供个人学习与自用**，请勿用于他人账号、请勿大规模分发滥用。
- 抢课行为可能违反学校相关规定，**由此产生的账号封禁、成绩异常等后果由使用者自行承担**，作者不承担任何责任。
- 脚本不收集、不上传任何数据；所有配置与录制内容仅存于使用者本机浏览器。
- 请勿把间隔调到 `10ms` 这类极限值：多数教务系统有请求限流，太密会直接封 IP。

## License

[MIT](LICENSE)
