<p align="center">
  <img src="./assets/brand/remy-icon.png" alt="Remy" width="160" />
</p>

<h1 align="center">Remy</h1>

<p align="center">
  A personal workbench for turning ideas into tasks and coordinating AI-assisted work.
</p>

---

## 操作指南

启动服务后，点工作台导航底部的「操作指南」，在新标签页边看边做。也可以直接打开[开发版指南](http://127.0.0.1:5173/guide)或[生产版指南](http://127.0.0.1:4310/guide)。点目录或章节标题后，可从地址栏复制章节链接，刷新后仍能定位。

从[快速上手](http://127.0.0.1:5173/guide#quick-start)开始，用一份周五复盘清单练习拆分任务和验收。常用参考包括[快捷键](http://127.0.0.1:5173/guide#shortcuts)、[故障排查与恢复](http://127.0.0.1:5173/guide#recovery)和[工作原理](http://127.0.0.1:5173/guide#principles)。

在「更多」查看可撤销或重做的操作。按 ⌘ / Ctrl + Z 撤销，加 Shift 重做。编辑文字时保留输入框自己的快捷键。每个项目最多保留 100 步，刷新页面或重启服务后清空。[查看支持的操作和范围](docs/workbench.md#撤销和重做)。

## Brand Assets

| Asset | Preview | Path | Usage |
| --- | :---: | --- | --- |
| **Core Icon** | <img src="./assets/brand/remy-icon.png" alt="Remy Core Icon" width="64" /> | `assets/brand/remy-icon.png` | 项目主图标 / Favicon / App Icon / GitHub 项目标识 |
| **Mascot** | <img src="./assets/brand/remy-mascot.png" alt="Remy Mascot" width="64" /> | `assets/brand/remy-mascot.png` | 完整吉祥物形象 / 欢迎页与空状态主视觉 |

## 本机开发

使用 Node 22.22.0 和 pnpm 11.9.0，在仓库根目录运行 `pnpm install` 和 `pnpm dev`，然后打开 <http://127.0.0.1:5173>。首次启动会载入中文示例。在导航底部的「更多」中可切换主题和浮栏停靠位置，进入「工作台设置」可查看清空及重载示例的影响。

`pnpm typecheck` 检查三个包，`pnpm test` 运行自动验收（首次测试前运行 `pnpm exec playwright install chromium` 安装测试浏览器），`pnpm build` 生成生产版本。构建后运行 `pnpm start`，从 <http://127.0.0.1:4310> 访问。字体、品牌图片与界面均由本机提供。

默认数据文件为 `.remy-data/remy.sqlite`。可用 `REMY_DB_PATH` 指定数据库文件，用 `REMY_PORT` 修改 API 和生产服务端口。停止服务后重新启动可继续使用已有数据。

正文图片保存在数据库同级的 `media/` 目录，支持 PNG、JPEG、GIF、WebP，每张最多 8 MiB。运行 `pnpm backup` 可一起备份数据库和图片。迁移或恢复时请复制整个备份目录，保留 `remy.sqlite` 和 `media/` 的相对位置。

## 开始试用

1. 打开[菜品设计台](http://127.0.0.1:5173/canvas)，展开浮栏的「工作空间」，点「无项目」上方的「新建项目」。只需填写名称，以后可从「项目设置」编辑或删除。删除后从「项目操作」→「已删除项目」恢复。本机文件与 T3 会话都会保留，运行中的任务不会停止。
2. 在「草稿簿」直接输入，或选择「导入 Markdown」。已有正文时按钮会变成「追加 Markdown」，原文保留。选择「转换为节点」，从预览中勾选要推进的内容。转换后整页换成空白稿，未勾选的内容请提前留底。
3. 在画布中将提案汇聚成需求，再拆出 Task。双击节点可进入详情，点「专注编辑」写长文。打开[后厨看板](http://127.0.0.1:5173/board)，点击卡片，在「执行阶段」手动推进。到人工验收时可以通过，或填写原因退回规划。需求的所有活动子任务通过后，可人工完结需求及合并来源。
4. 启动本机 T3，点画布或看板上任务卡片的纸飞机，或点冷藏室里的「T3」。可在弹窗里补填项目绝对路径，macOS 也可点「选择目录」。核对项目、卡片和上游内容，填写「本次需求」或留空按卡片执行。默认从 `HEAD` 创建独立工作树，可指定新分支。关闭后直接在原目录执行。核对主控、模型和模式后点派发按钮，若目录尚未注册，核对实际路径后再点「注册并派发」。续发始终发往原会话。批次管理在任务详情的「T3 批次」中。没有登录 T3 也能继续使用本地画布、看板和草稿。
5. 在「Task 详情」→「T3 批次」，点已关联主线或批次的「查看对话」，按需读取最近 20、50 或 100 条消息。对话需手动刷新，Remy 不保存对话正文。
6. 从浮栏进入「冷藏室」，按项目、类型和温度查找节点。点记录旁的「更多操作」冻结或解冻。默认分界为 7、14、30 天，在工作台设置中可调整。

更多细节见[工作台使用说明](docs/workbench.md)，包括看板模板、T3 回报、漏报处理、CLI、MCP 和备份恢复。
