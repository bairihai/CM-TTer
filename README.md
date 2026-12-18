# 编程猫·重逢（CM-TTer）— 源码精灵 & 通天塔 增强客户端与本地私服

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v3.2.0-f5b942)](https://github.com/bairihai/CM-TTer/releases/latest)
[![🎮 在线网页试玩](https://img.shields.io/badge/%F0%9F%8E%AE%20%E5%9C%A8%E7%BA%BF%E7%BD%91%E9%A1%B5%E8%AF%95%E7%8E%A9-cmtter.jituc.com-2ea44f?style=flat-square)](https://cmtter.jituc.com/)
[![Platform](https://img.shields.io/badge/Windows-Setup%20%7C%20Portable-0078d4)](https://github.com/bairihai/CM-TTer/releases/latest)
[![Auto Update](https://img.shields.io/badge/auto--update-GitHub%20Releases-2ea44f)](https://github.com/bairihai/CM-TTer/releases/latest)
[![🌐 项目官网](https://img.shields.io/badge/%F0%9F%8C%90%20%E9%A1%B9%E7%9B%AE%E5%AE%98%E7%BD%91-f5b942?style=flat-square)](https://bairihai.github.io/CM-TTer/)

面向编程猫 **「源码精灵（Trainer）」** 与 **「通天塔（ToB）」** 的双品牌开源增强客户端与离线保存工具。基于 Electron + Node.js 原生 `http` 双通道本地代理（`127.0.0.1:28553`，服务端零第三方依赖），**同时覆盖「直连官服体验优化」与「本地私服 / 离线畅玩」两大模式**：

- **🚀 官服直连优化模式（`/d/` 通道）**：游玩正版官服时，提供独立桌面端双品牌统一入口、**虚拟时间绕过防沉迷限制**、WebGL 跨源 / Wood 编辑器兼容修复，以及自动脱敏 API 录制与协议观察工具；
- **💾 本地私服 / 离线模式（`/p/` 通道）**：内置完整私服状态机（源码精灵 + 通天塔 + 51 格官服原版源码大富翁 + 通天塔官网复活 + 双端共享钱包），静态资源首次访问自动落盘缓存，支持离线怀旧游玩与可视化 GM 工具。

> 默认测试档案昵称「彪悍勇猛白日海」——不含任何真实个人账号、Token 或抓包私密信息，开箱即玩。

<p align="center">
  <img src="https://raw.githubusercontent.com/bairihai/CM-TTer/assets/screenshots/trainer-mail.png" alt="源码精灵主界面与官服1:1欢迎邮件弹窗" width="100%" />
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/bairihai/CM-TTer/assets/screenshots/monopoly-official.png" alt="源码大富翁 51 格官服原版棋盘" /><br />
      <sub><b>源码大富翁 · 51 格官服原版棋盘</b>（实时同步背包与培养器）</sub>
    </td>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/bairihai/CM-TTer/assets/screenshots/tob-lobby.png" alt="通天塔（ToB）私服大厅" /><br />
      <sub><b>通天塔（ToB）私服大厅</b>（共享钱包 + 本地 Python 判题）</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/bairihai/CM-TTer/assets/screenshots/tower-website.png" alt="通天塔官网离线复活" /><br />
      <sub><b>通天塔官网（/tower/#/home）离线复活</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/bairihai/CM-TTer/assets/screenshots/control-panel.png" alt="控制面板与 GM 工具" /><br />
      <sub><b>纯 HTTP 独立运行模式控制面板 & GM 工具</b></sub>
    </td>
  </tr>
</table>

<details>
<summary>🕰️ 项目演进简史（2025.10 – 2026.12 · 历时 14 个月 / 80 次迭代，点击展开）</summary>

> 注：本仓早期私有开发记录包含个人抓包与本地缓存，2026-12 公开开源时经洁净室脱敏重建了公开分支（故线上提交记录自 `2026-12-11` 起），本地仍保留自 2025 年 10 月起的全部 59 次早期迭代记录：
>
> - **2025.10（v0 萌芽期）**：`2025-10-20 init` → 通宵写 Fiddler Everywhere 规则与 Electron 请求拦截（*`【可用】vibe coding大成功`* → *`【可用】进入主页面`* → *`放弃vibe-coding`*）。
> - **2026.06（v2 → v3 重构期）**：降级 Electron 解决白屏坑、切入极简 v3 双通道架构，引入虚拟时间防沉迷、自动脱敏录制与私服面板。
> - **2026.07（双品牌起飞）**：*`换了个icon，这算是啥，正式上路的预告？`* —— 重写五标签控制面板，接入「通天塔（ToB）」独立私服并绕过直连 TLS 指纹风控，上线项目官网。
> - **2026.08（硬骨头攻坚）**：攻破通天塔答题面板空白（定位代理重写丢失 URL hash 致 SPA 路由失效）与操作题编辑器通信中断。
> - **2026.09（核心闭环）**：落地统一存档 `save.json`、结构化 GM 面板、源码蛋培养器、80 关探险私服与全图鉴 7 类情报。
> - **2026.12（开源正式版 v3.0 → v3.1.1）**：洁净室脱敏开源，补齐双端共享钱包、51 格官服原版源码大富翁、通天塔排位赛与官网复活、1:1 跨品牌邮件弹窗及本地离线档案馆挂载规范。

</details>

---

## 核心特性

### 1. 源码精灵（`trainer`）全套玩法闭环
- **精灵养成与升级进化**：支持摸摸头/喂食互动（`/trainer/interact`），严格对齐官方 `config.json` 数值（1 小时互动冷却、摸头 20 / 普通食物 40 / 进阶美食 60 EXP、20% 起步保底递增情报卡铃铛与金币气泡掉落，`bell_num` 与新情报严格挂钩）；支持基于官方 1–40 级经验表升级、消耗积木进化进阶、自由更换首页 6 只展示精灵、陪答精灵、头像库与精灵展示形态。
- **全 80 关探险系统**：支持派发精灵探险、倒计时懒更新、倒计时归零领取结算（经验 + 金币/积木奖励入背包 + 推进关卡解锁下一关 + 按精灵稀有度施加官方 `2h / 4h / 6h` 疲劳）、取消探险与按稀有度花 `100 / 200 / 500` 晶石解除疲劳。
- **源码蛋培养器**：支持放入源码蛋开始孵化（按官方 `6/8/10/2h` 时长）、真实倒计时、金币递增加速（对齐官方基价，每次减 1 小时），完整支持官方蛋池概率表与定向专属蛋（`210` 故宫盲盒蛋、`211–217` 七只故宫神兽、`218 闪耀涂涂狐`、`219 卓越派派龟` 及星光/赤星异色蛋）；新精灵弹 `NEW!`，重复精灵自动走 `repeat_elf` 转经验/补偿晶石。
- **🎲 源码大富翁 · 官方原版接入 + 极速兜底版**：完整对齐编程猫定制课原版 `/v2/activity-chess/*` 4 接口与免登兜底，控制面板一键打开 **官方原版大富翁前端**（`octopus-client.codemao.cn/#/activity_center`，内置零外链高清矢量道具图 `/__monopoly_icon/*.svg`），同时保留 `/__monopoly` 极速离线版（支持自由无限模式开关）；踩中故宫神兽蛋/异色蛋实时同步至培养器。
- **全图鉴与 7 类情报**：内置 122 只精灵 × 20 组图鉴映射，支持 7 类精灵情报解锁/已读与 GM 一键全图鉴点亮。
- **40 件家具系统**：支持图纸激活、材料合成家具、房间装扮换装并持久保存。
- **商店与日常社交**：道具/限定双商店货架解锁与金币采购；7 日签到领奖；邮件单领/一键领取/清理；家长成语解锁；内置 3 位 NPC 好友家园（单机也能串门、摸精灵、戳彩蛋气球、帮好友加速领奖）；支持内置彩蛋兑换码（`CMTTER`、`WELCOME`、`EGG202`、`GOLD99999`、`OPENSRC`、`GUGONG`、`PALACE7`）。
- **每日答题离线题库**：内置 20 道纯文本/代码题（零外链图），答对为陪答精灵真实加经验升级，通关奖励自动入包；支持自动挂载用户本机扩展题库 `server/rules/local-bank.json`（已入 `.gitignore`）。

### 2. 通天塔（`tob`）私服与本地 Python 沙箱判题
- **独立品牌存档 + 双端共享钱包联动**：关卡进度独立持久化到 `server/save-tob.json`，同时通过 `server/shared-wallet.js` 与源码精灵实时互通 **源码晶石、源码蛋库存、大富翁骰子与训练师昵称**；在源码精灵内点左下角「通天塔」或从通天塔点回「源码精灵」时自动无缝切换后端品牌，通关宝箱赚到的晶石与源码蛋直接带回培养器孵化。
- **4 条探索路线动态推进**：支持萌新乐园（25 关）、图形化中心（25 关）、Python 工厂（35 关）、算法空间（35 关）路线浏览、关卡最高分记录、通关解锁下一关与首通宝箱发奖。
- **全题型 + 本地 Python 真实判题**：内置单选、判断、填空、Python 操作题题库，并支持自动挂载用户本机扩展题库 `server/rules-tob/local-bank.json` 按路线关卡精准出题；当本机安装 Python 时，操作题自动通过隔离受限子进程（`-I` 模式、空环境变量、2 秒超时、禁止危险系统调用）逐测试用例真实判题，无 Python 环境则优雅降级放行。
- **🏆 排位赛复活与官服联动奖励**：实装全套 `/ranking_race/*`、`/games/now`、`/checkin/*` 与 `/scorereward/*` 接口，单机即可匹配 AI 对手进行 5 题排位竞速，段位图标对齐官服 30 级真实贴图（`division_006`–`030`）；**升至博士 1 段（≥1200 分）自动发放官服限定 `219 卓越派派龟` 专属蛋**同步至源码精灵培养器。
- **🌐 通天塔官网（`/tower/#/home`）离线复活**：内置离线运营快照 `server/rules-tob/tower-website-archive.json`，本地接管 `/tob/website/*`、`/tiger/tob/rank` 与 `/tiger/tob/user`，完整恢复历史公告、赛季活动与视频清单。

### 3. 工程化与离线体验
- **双通道分离**：私服通道 `/p/<URL>` 走本地状态机 + 自动静态资源缓存 + catch-all 兜底；直连通道 `/d/<URL>` 走透明代理 + 自动脱敏录制（自动过滤静态资源与 Cookie/Authorization 头）。
- **可视化控制面板与 GM 工具**：支持启停私服、双品牌切换、缓存清理、请求日志查看、结构化 GM 编辑，以及「全图鉴点亮」「秒完当前探险」「秒孵当前源码蛋」「解锁全部家具」等一键操作。
- **防沉迷虚拟时间**：`preload.js` 在游戏脚本运行前以偏移量重写 `Date` 与 `performance.now()`，默认永远为「下一个周日 20:30」且时间持续自然流动。

---

## 目录结构

```text
CM-TTer/
├── README.md                        # 本文件
├── LICENSE                          # MIT 开源协议
├── docs/
│   └── index.html                   # 单文件零依赖项目官网（GitHub Pages）
├── readme/
│   └── icon.png                     # 应用图标
└── cm-tter-v3/                      # 核心应用（Electron + 本地私服 + 安装构建）
    ├── main.js                      # Electron 主进程、单实例锁与双通道拦截
    ├── preload.js                   # 虚拟时间防沉迷注入
    ├── updater.js                   # 现代自动更新器（electron-updater + GitHub Releases）
    ├── panel.html                   # 控制面板、更新提示条与结构化 GM UI
    ├── offline.html                 # 私服未运行提示页
    ├── standalone.js                # 独立 HTTP 服务器入口（无 Electron）
    ├── package.json                 # electron-builder NSIS 安装包与自动更新配置
    ├── build/
    │   ├── icon.ico                 # 多尺寸 Windows 应用与安装向导图标
    │   └── icon.png                 # 512x512 高清图标
    ├── scripts/
    │   └── build-release.js         # 一键构建 Setup.exe + 便携 zip + SHA256SUMS
    ├── test/
    │   ├── e2e.test.js              # 双品牌端到端全链路自动化测试
    │   └── data-isolation.test.js   # 打包安装模式数据目录隔离自动化测试
    └── server/
        ├── data-paths.js            # 只读程序资源与可写用户数据目录隔离层
        ├── index.js                 # 请求路由与缓存/代理决策中心
        ├── game-server.js           # 源码精灵完整私服状态机
        ├── game-server-tob.js       # 通天塔私服、排位赛、官网兜底与 Python 沙箱判题
        ├── monopoly-server.js       # 源码大富翁后端（兼容 /v2/activity-chess/* 4 接口）
        ├── monopoly.html            # 源码大富翁 · 故宫神兽典藏版前端（/__monopoly）
        ├── shared-wallet.js         # 双端共享钱包（晶石 / 源码蛋 / 骰子 / 昵称）
        ├── brand-config.js          # 多品牌配置加载
        ├── brands.json              # 品牌注册表（trainer / tob）
        ├── proxy.js                 # 透明代理模块
        ├── recorder.js              # 自动脱敏 API 录制器
        ├── static-router.js         # 本地静态资源映射
        ├── private-panel.html       # 独立运行模式纯 HTTP 面板
        ├── rules/                   # 源码精灵数值表、图鉴表、离线题库与基础规则
        │   ├── game-data.json       # 精简官方数值表（经验/精灵/蛋池/80关/40家具/道具）
        │   ├── elf-roster.json      # 全量精灵图鉴分组表
        │   ├── question-bank.json   # 20 题离线答题库（可选放 local-bank.json 扩展）
        │   └── api-rules.json       # 轻量基础兜底规则
        └── rules-tob/               # 通天塔题库、官网离线快照与基础规则
            ├── question-bank.json   # 多题型 + Python 操作题库（可选放 local-bank.json 扩展）
            ├── tower-website-archive.json # 通天塔官网历史公告/赛季/视频离线快照
            └── api-rules.json       # 轻量基础兜底规则
```

---

## 快速上手

### 方式一：打开浏览器直接在线试玩（零安装 · 手机/电脑秒开）

- **在线地址**：**https://cmtter.jituc.com/** （备用节点：https://cmtter.pages.dev/ ）
- 零后端服务器：整套私服引擎直接运行在你的浏览器 **Service Worker** 内，存档持久化在浏览器本地 **IndexedDB**（支持右侧抽屉一键导出/导入 JSON 存档与 GM 沙盒）；
- 顶栏一键无缝切换：**🐾 源码精灵** / **🎲 51 格官服原版大富翁** / **⚡ 极速大富翁** / **🗼 通天塔**（如需通天塔官网复活、本地 Python 沙箱真实判题或官服直连优化，请使用桌面完整版）。

### 方式二：下载 Windows 桌面安装程序（完整体验 · 官服优化 + 本地私服 + 自动更新）

前往 **[GitHub Releases 最新版本](https://github.com/bairihai/CM-TTer/releases/latest)** 下载：

| 发行包 | 适用场景 | 数据与更新特性 |
|---|---|---|
| **`CM-TTer-Setup-x.y.z.exe`**（推荐） | 标准 Windows 安装程序（向导可选路径、自动建桌面/开始菜单快捷方式，无需管理员权限） | 内置 **自动检查/下载/重启更新**；玩家存档与离线缓存独立存放于 `%APPDATA%\CM-TTer\data\`，升级或重装**绝不丢档** |
| **`CM-TTer-x.y.z-win-x64-portable.zip`** | 免安装便携绿色版，解压双击 `CM-TTer.exe` 即可运行 | 自带 `portable.flag`，存档与缓存自动保存在同级 `CM-TTer-Data\` 目录，可拷贝至 U 盘随身带走 |

> 启动程序后内置私服（`127.0.0.1:28553`）自动就绪，直接点 **「打开游戏（私服模式）」** 即可游玩；首次访问的静态资源会自动缓存在本地，后续即可离线畅玩。面板顶部支持随时点击 **「🔄 检查更新」** 或 **「📂 数据目录」**。

---

### 方式三：从源码运行（开发者）

#### 环境要求

- Node.js 16+ 与 npm
- （可选）本机安装 Python 3 可解锁通天塔操作题真实本地判题

#### 启动桌面客户端

```bash
git clone https://github.com/bairihai/CM-TTer.git
cd CM-TTer/cm-tter-v3
npm install
npm start
```

#### 构建 Windows 安装程序与便携包

```bash
cd CM-TTer/cm-tter-v3
npm run dist:win
# 产物输出至 cm-tter-v3/dist/：Setup.exe、.blockmap、latest.yml、portable.zip、SHA256SUMS.txt
```

### 独立运行本地服务器（无需 Electron）

```bash
cd CM-TTer/cm-tter-v3
npm run start:server
# 访问纯 HTTP 控制面板：http://127.0.0.1:28553/__private_panel
# 直接游玩源码大富翁：  http://127.0.0.1:28553/__monopoly
# 访问复活通天塔官网：  http://127.0.0.1:28553/p/https%3A%2F%2Ftob.codemao.cn%2Ftower%2F
```

### 运行端到端测试

```bash
cd CM-TTer/cm-tter-v3
npm test
```

测试将自动拉起本地私服，完整验证源码精灵全部玩法接口、通天塔路线推进、本地 Python 沙箱判题以及隐私字段脱敏断言，并在结束后自动还原本地存档。

---

## 请求处理优先级

私服通道 `/p/<encodedUrl>` 按以下顺序决策：

1. **私服游戏服务端（`game-server.js` / `game-server-tob.js`）**：核心玩法与动态状态 API 始终优先由本地状态机接管并持久化；
2. **本地缓存（`server/cache/` / `server/cache-tob/`）**：静态 JS/图片/音频/配置命中直接返回，HTML 动态注入跨域与编辑器修复脚本；
3. **Mock 规则（`api-rules.json`）**：屏蔽埋点/遥测与提供基础配置响应；
4. **Catch-all 兜底**：未实现的业务 API 本地返回裸空对象/数组，绝不向外网挂起超时；
5. **本地静态文件 / 透明回源代理**：仅静态资源在本地无缓存时回源拉取并自动写入缓存。

---

## 免责声明与许可证

- 本项目仅用于技术学习、网络协议研究与个人离线怀旧体验，**不包含任何官方客户端程序本体、图片音频素材或个人账号凭据**；首次运行时由用户自行访问公开前端资源并缓存在本地。
- 请勿将本项目用于任何商业用途、恶意攻击或破坏官方服务正常秩序。
- 本项目基于 [MIT License](./LICENSE) 开源。
