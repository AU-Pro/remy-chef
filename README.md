<p align="center">
  <img src="./assets/brand/remy-icon.png" alt="Remy" width="160" />
</p>

<h1 align="center">Remy</h1>

<p align="center">
  A personal workbench for turning ideas into tasks and coordinating AI-assisted work.
</p>

---

## Brand Assets

| Asset | Preview | Path | Usage |
| --- | :---: | --- | --- |
| **Core Icon** | <img src="./assets/brand/remy-icon.png" alt="Remy Core Icon" width="64" /> | `assets/brand/remy-icon.png` | 项目主图标 / Favicon / App Icon / GitHub 项目标识 |
| **Mascot** | <img src="./assets/brand/remy-mascot.png" alt="Remy Mascot" width="64" /> | `assets/brand/remy-mascot.png` | 完整吉祥物形象 / 欢迎页与空状态主视觉 |

## 本机开发

使用 Node 22.22.0 和 pnpm 11.9.0，在仓库根目录运行 `pnpm install` 和 `pnpm dev`，然后打开 <http://127.0.0.1:5173>。首次启动会载入中文示例。可在工作台设置中查看清空及重载的影响。

`pnpm typecheck` 检查三个包，`pnpm test` 运行自动验收（首次测试前运行 `pnpm exec playwright install chromium` 安装测试浏览器），`pnpm build` 生成生产版本。构建后运行 `pnpm start`，从 <http://127.0.0.1:4310> 访问。字体、品牌图片与界面均由本机提供。

默认数据文件为 `.remy-data/remy.sqlite`。可用 `REMY_DB_PATH` 指定数据库文件，用 `REMY_PORT` 修改 API 和生产服务端口。停止服务后重新启动可继续使用已有数据。
