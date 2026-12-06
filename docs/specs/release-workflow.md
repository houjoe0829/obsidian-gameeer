## 发版流程
Gameeer 参照 Spark Memo 的社区发版规范，所有正式版本都走本地检查、英文发布说明人工确认、标签云端构建、来源证明校验、手动创建 Release 与线上附件复核的完整流程，避免烧版本号。
## 铁律：tag 不可回收
Tag 一旦推到远端就不要修改指向。Obsidian 社区审核系统会锁定第一次看到的 SHA，强推 tag 也不会重跑。如果某次 Release 有问题，直接跳下一个版本号重发（例如 `0.1.2` 出错就发 `0.1.3`），不要在原版本号上打补丁。
## 本地准备
1. 先提交已确认的源码改动，确认在 `main` 分支、工作区干净并与远端同步；本地串行运行 `npm run lint`（含 ESLint 与 CSS 检查，不自动修复、不关闭规则或降级），确保 0 Error。
2. 若插件已在社区商店上架，先请用户在商店管理页对目标代码运行「Review branch」预审并确认无 Error，再继续升版本。
3. 同步 `manifest.json`、`package.json`、`package-lock.json`（含 `packages[""].version`）的版本号，并在 `versions.json` 中登记对应的最低 Obsidian 版本。版本号使用纯 `x.y.z`，不带 `v` 前缀。
4. 本地运行 `npm run build` 验证。本机构建产物仅用于验证，不得作为带来源证明的正式发布附件。
5. 在 `release/x.y.z/RELEASE_NOTES.md` 准备英文发布说明（面向社区用户，不罗列 commit hash 或内部重构），展示全文并经用户明确确认后，才允许提交版本改动、推送标签、触发云端构建和创建 Release。
## 云端构建与来源证明
`.github/workflows/build-attest.yml` 只允许手动触发，不监听 push、标签推送或 Release 事件，也不自动创建 Release。
1. 推送 `main` 分支与新版本标签 `x.y.z`。
2. 用同一个标签触发云端构建并生成 GitHub 来源证明（`--ref` 与 `tag` 必须一致，不能用 `main` 代替）：

```bash
gh workflow run build-attest.yml --ref x.y.z -f tag=x.y.z --repo houjoe0829/obsidian-gameeer
gh run list --workflow build-attest.yml --repo houjoe0829/obsidian-gameeer
gh run watch RUN_ID --exit-status --repo houjoe0829/obsidian-gameeer
```

3. 下载该次运行的产物 `gameeer-x.y.z` 到新建的 `release/x.y.z/`（下载前确认目录中没有旧附件，不使用覆盖参数），并逐个校验来源证明（不得在本地重新构建或改写附件）：

```bash
gh run download RUN_ID --name gameeer-x.y.z --dir release/x.y.z --repo houjoe0829/obsidian-gameeer
gh attestation verify release/x.y.z/main.js --repo houjoe0829/obsidian-gameeer
gh attestation verify release/x.y.z/styles.css --repo houjoe0829/obsidian-gameeer
gh attestation verify release/x.y.z/manifest.json --repo houjoe0829/obsidian-gameeer
```

来源证明只有在 GitHub Actions 实际运行工作流后才会生成。本地检查通过或本机构建 SHA256 一致，都不能代替真实来源证明验证。已发布的版本不回填、不覆盖，有问题跳下一个版本号重发。
## 创建 GitHub Release 与线上复核
使用通过来源证明校验的三个文件手动创建正式 Release：

```bash
gh release create x.y.z --repo houjoe0829/obsidian-gameeer --verify-tag \
  --title "x.y.z" --notes-file release/x.y.z/RELEASE_NOTES.md \
  release/x.y.z/main.js release/x.y.z/manifest.json release/x.y.z/styles.css
```

创建后必须完成线上复核：
1. 核对 `isDraft` 和 `isPrerelease` 均为 `false`，附件恰好为 `main.js`、`manifest.json`、`styles.css` 三个文件，且发布说明与确认稿一致。
2. 从线上 GitHub Release 重新下载三个附件到临时目录，核对 SHA256 与云端下载产物一致，并再次运行 `gh attestation verify` 验证线上附件，不能只凭本地旧文件代替线上验收。
3. 推送成功、工作流成功、来源证明通过、Release 成功、线上复核与商店审核通过是独立状态，分别汇报。
## 首次上架与后续更新
- 首次上架：完成符合上述规范的正式 Release 后，向官方仓库 `obsidianmd/obsidian-releases` 提交 PR，在 `community-plugins.json` 中新增 Gameeer 条目并按要求勾选审核清单（包含网络请求与隐私披露说明），等待自动机器人和人工审核员通过并合并。
- 后续版本更新：上架后在 Obsidian 社区插件管理后台先点「Review branch」预审，确认无 Error 后按上述步骤发新版，最后点「Check for new release」。
