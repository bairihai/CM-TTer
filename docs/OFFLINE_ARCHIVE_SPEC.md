# CM-TTer 编程猫旧世界离线馆藏与本地挂载规范（Offline Archive Spec）

> **定位说明**：CM-TTer 不仅是「源码精灵（Trainer）」与「通天塔（ToB）」的本地私服引擎，更是**编程猫旧世界数字记忆（官方设定图鉴、社区漫画、社区小说、旧主站论坛与新社区档案）的统一离线复活容器**。
>
> **洁净室边界**：本开源代码仓库**绝不包含**任何官方漫画原画、精灵美术素材、第三方用户帖子/小说正文或个人账号凭据。所有离线数据包由用户自行通过只读采集脚本落盘至本机隔离目录，再由 CM-TTer 服务端以「可选本地挂载包（Optional Local Mount）」方式只读读取，缺包时优雅降级不报错（与 `server/rules/local-bank.json` 扩展题库保持同一架构哲学）。

---

## 一、三大离线馆藏包与默认本地结构

未来在 `cm-tter-v3/server/` 支持通过配置或环境变量指向本地档案根目录（默认开发机归档路径位于本机 `编程猫旧世界抢救存档/`，已受 `.gitignore` 保护）：

| 馆藏包 | 本地目录 / 文件 | 核心内容 | 压缩与存储设计 |
|---|---|---|---|
| **1. 社区图书馆包（`library`）** | `codemao-library-mirror/`<br>• `codemao_library.db`<br>• `comics/<id>_<title>/<ch>/`<br>• `sprites/<no>_<id>_<name>/` | • **社区精灵图鉴**：37 只初始世界观设定（中英文简介、属性、星级）<br>• **漫画馆**：6 部官方/签约漫画（275 话目录 + 《我家有只编程猫》《源码大百科》等无损原画）<br>• **小说馆**：31,747 部全站书单目录 + 热度优先逐章正文与评论 | SQLite WAL + 正文/评论行内 `zlib`（level 6）压缩；漫画原画按话有序落盘 |
| **2. 旧主站论坛包（`forum`）** | `codemao-forum-mirror/`<br>• `codemao_forum.db` | • 全站 14 板块元数据与公告栏<br>• 全站精选帖（1,277 目录 / 971 存活正文）<br>• T1 黄金 7 小板块全目录（重点覆盖 `26 源码精灵` 6,416 帖与 `6 图书馆` 9,283 帖）及高热正文/楼中楼 | SQLite WAL + 用户去重表 + 帖子/回复/楼中楼行内 `zlib` 压缩 |
| **3. PICKCAT 新社区包（`pickcat`）** | `pickcat-mirror/`<br>• `pickcat.db`<br>• `OUTBOUND_INDEX.md`<br>• `indie-sites/<host>/` | • PICKCAT 开站至今 100% 全站主题帖（5,046 帖 / 31,893 楼）<br>• 全站 1,081 位用户档案与 `bio`<br>• 独立个人小站同域浅递归离线快照（depth ≤ 2） | SQLite WAL + 静态 HTML 镜像目录 |

---

## 二、核心 SQLite 表结构约定（供离线阅读器直连）

### 1. `codemao_library.db`（社区图书馆）

- **`sprites`**：`id, no, name, en_name, faction_id, faction_name, star, description, en_description, image_url, handbook_image_url, local_dir, detail_json`
- **`comics`**：`id, title, user_id, nickname, status, introduction, cover_pic, view_times, chapter_count, local_dir`
- **`comic_chapters`**：`id, comic_id, sort_idx, title, page_count, pages_downloaded`
- **`comic_pages`**：`id, comic_id, chapter_id, sort_idx, img_url, local_path, file_bytes, status`
  - 当 `status='ok'` 时，离线阅读器直接映射 `local_path` 静态输出原图；否则回退展示占位说明与原始 `img_url`。
- **`novels`**：`id, title, user_id, nickname, type_id, type_name, status, introduction, view_times, collect_times, chapter_count, chapters_fetched, comments_fetched, body_fetched_at`
- **`novel_chapters`**：`id, novel_id, sort_idx, title, words_num, content_z (BLOB: zlib UTF-8 HTML/text)`
- **`novel_comments`**：`id, novel_id, user_id, nickname, praise_times, create_time, content_z (BLOB: zlib UTF-8)`

### 2. `codemao_forum.db`（旧主站论坛）

- **`boards`**：`id, name, description, list_total, n_discussions`
- **`users`**：`id, nickname, avatar_url`
- **`posts`**：`id, board_id, board_name, user_id, title, is_featured, n_views, n_replies, replies_fetched, replies_complete, content_z (BLOB: zlib), detail_fetched_at`
- **`replies`**：`id, post_id, user_id, floor, n_likes, content_z (BLOB: zlib), comments_z (BLOB: zlib JSON), comments_fetched`

---

## 三、后续 CM-TTer 服务端挂载路由规划（按需实装）

未来在 `cm-tter-v3/server/` 新增轻量只读模块 `archive-reader.js`（零写操作、仅本地 `127.0.0.1:28553` 访问），即可在控制面板一键打开离线馆藏入口：

- `/__library`：离线图书馆首页（切换「漫画馆」「小说馆」「精灵设定图鉴」）
  - `/__library/api/comics` & `/__library/comic-asset/<relPath>`：本地条漫模式流畅翻阅《我家有只编程猫》《源码大百科》等原画
  - `/__library/api/novels?q=&type=&only_body=1` & `/__library/api/novel/:id/chapter/:cid`：解压 `content_z` 提供本地全文检索与离线章节阅读
  - `/__library/api/sprites`：37 只编程猫宇宙初始图鉴设定卡
- `/__forum`：离线论坛检索页（按 `26 源码精灵` / `6 图书馆` / 全站精选等板块浏览主帖与楼中楼）

> 本规范仅定义数据结构与本地只读接入协议，不改变 CM-TTer 现有双品牌私服核心状态机与端到端测试。
