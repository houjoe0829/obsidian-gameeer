# AGENTS.md
本文件为在 `obsidian-gameeer` 仓库工作的 Agent 提供开发与发版指引。
## 项目概况
Gameeer（插件 ID：`gameeer`）是一个全平台游戏记录 Obsidian 插件，支持桌面端自动同步 Steam、PlayStation、Nintendo Switch、Xbox 游戏库与游玩时长/奖杯，提供跨平台合并与拆分、个人评分短评、关联笔记、多语言界面与本地 WebP 封面缓存，移动端可通过 Obsidian Sync 浏览与记录。
## 发版强制约束
涉及 Gameeer 发版、发布新版本或提交社区更新时，必须先读取 `.agents/skills/release-plugin/SKILL.md` 和 `docs/specs/release-workflow.md`，不得仅按通用提交 Skill 或本地构建直接创建 Release。
- Tag 一旦推送不可回收，禁止强推或覆盖旧 Release 附件。
- 正式 Release 的 `main.js`、`manifest.json`、`styles.css` 必须来自 `.github/workflows/build-attest.yml` 的云端标签构建，并通过 `gh attestation verify` 校验。
- 英文发布说明（`release/x.y.z/RELEASE_NOTES.md`）必须贴出全文经用户确认后再执行版本提交、推 tag 与发布。
## 常用命令

```bash
# 安装依赖
npm install

# 源码与样式检查（ESLint + CSS 检查，不自动修复或关闭规则）
npm run lint

# 开发模式监听构建
npm run dev

# 生产构建（类型检查 + 压缩打包）
npm run build

# 部署到本地 MindCraft 笔记库插件目录
npm run deploy
```

部署到本地 MindCraft 后，可通过 `obsidian vault="MindCraft" plugin:reload id=gameeer` 重载插件。
