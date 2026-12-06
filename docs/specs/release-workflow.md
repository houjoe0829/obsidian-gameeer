## 发版流程

Gameeer 参照 Spark Memo 的社区发版规范，所有正式版本都走本地检查、标签云端构建、来源证明校验与手动创建 Release 的完整流程，避免烧版本号。

## 铁律：tag 不可回收

Tag 一旦推到远端就不要修改指向。Obsidian 社区审核系统会锁定第一次看到的 SHA，强推 tag 也不会重跑。如果某次 Release 有问题，直接跳下一个版本号重发（例如 `0.1.0` 出错就发 `0.1.1`），不要在原版本号上打补丁。

## 本地准备

1. 确认工作区干净，串行运行 `npm run lint` 和 `npm run build`，确保 0 Error 且 CSS 检查通过。
2. 同步 `manifest.json`、`package.json`、`package-lock.json` 的版本号，并在 `versions.json` 中登记对应的最低 Obsidian 版本。版本号使用纯 `x.y.z`，不带 `v` 前缀。
3. 在 `release/x.y.z/RELEASE_NOTES.md` 准备英文发布说明并经人工确认。本机构建产物仅用于验证，不作为正式发布附件。

## 云端构建与来源证明

`.github/workflows/build-attest.yml` 只允许手动触发，不自动创建 Release。

1. 推送 `main` 分支与新版本标签 `x.y.z`。
2. 用同一个标签触发云端构建并生成 GitHub 来源证明：

```bash
gh workflow run build-attest.yml --ref x.y.z -f tag=x.y.z --repo houjoe0829/obsidian-gameeer
gh run list --workflow build-attest.yml --repo houjoe0829/obsidian-gameeer
gh run watch RUN_ID --exit-status --repo houjoe0829/obsidian-gameeer
```

3. 下载该次运行的产物 `gameeer-x.y.z` 到 `release/x.y.z/`，并逐个校验来源证明（不得在本地重新构建或改写附件）：

```bash
gh run download RUN_ID --name gameeer-x.y.z --dir release/x.y.z --repo houjoe0829/obsidian-gameeer
gh attestation verify release/x.y.z/main.js --repo houjoe0829/obsidian-gameeer
gh attestation verify release/x.y.z/styles.css --repo houjoe0829/obsidian-gameeer
gh attestation verify release/x.y.z/manifest.json --repo houjoe0829/obsidian-gameeer
```

## 创建 GitHub Release

使用通过来源证明校验的三个文件手动创建正式 Release：

```bash
gh release create x.y.z --repo houjoe0829/obsidian-gameeer --verify-tag \
  --title "x.y.z" --notes-file release/x.y.z/RELEASE_NOTES.md \
  release/x.y.z/main.js release/x.y.z/manifest.json release/x.y.z/styles.css
```

创建后核对 `draft` 和 `prerelease` 均为 `false`，且附件恰好为 `main.js`、`manifest.json`、`styles.css` 三个文件。

## 首次上架与后续更新

- 首次上架：发布 `0.1.0` 正式 Release 后，向官方仓库 `obsidianmd/obsidian-releases` 提交 PR，在 `community-plugins.json` 中新增 Gameeer 条目并按要求勾选审核清单（包含网络请求与隐私披露说明），等待自动机器人和人工审核员通过并合并。
- 后续版本更新：上架后在 Obsidian 社区插件管理后台先点「Review branch」预审，确认无 Error 后按上述步骤发新版，最后点「Check for new release」。
