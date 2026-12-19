# Mona Canvas Windows x64 发布指南

`v0.1.1` 是首个支持自动更新的版本。使用 `0.1.0` 的用户需要先手动运行一次新版安装包，安装到原来的目录。后续版本可在启动时自动检查，也可以在「设置 → 软件更新」中手动检查或关闭启动检查。开发模式不自动检查。

更新源是 [Gabrielzw/mona-canvas 的最新正式版清单](https://github.com/Gabrielzw/mona-canvas/releases/latest/download/latest.json)。只有版本高于本机时才会提示。下载由用户发起，可取消或转入后台；关闭应用后需要重新下载。选择「安装并重启」时，应用会等待导入结束、保存画布并检查所有项目的任务和分镜导出。保存失败或仍有任务时，解决问题后可重试。

## 首次配置

1. 确保仓库和正式 Release 的附件可以匿名下载。桌面端不使用 GitHub Token。
2. 安全备份 `%USERPROFILE%\.tauri\mona-canvas\updater.key` 及同目录的 `updater.key.pub`。已安装的客户端信任 `src-tauri/tauri.conf.json` 中的公钥，后续发布必须继续使用对应私钥。不要把私钥提交到仓库、发到聊天或上传到 Releases。
3. 打开 [仓库 Actions Secrets](https://github.com/Gabrielzw/mona-canvas/settings/secrets/actions)，选择 **New repository secret**。名称为 `TAURI_SIGNING_PRIVATE_KEY`，值为 `updater.key` 文件的完整内容。当前密钥没有密码，无需额外的密码 Secret。可在本机 PowerShell 中复制，粘贴到 Secret 后清空剪贴板：

   ```powershell
   Get-Content -Raw "$env:USERPROFILE\.tauri\mona-canvas\updater.key" | Set-Clipboard
   # 保存 Secret 后再运行下一行
   Set-Clipboard -Value ''
   ```

4. 启用 GitHub Actions，允许发布工作流写入仓库的 Releases。建议限制 `v*` 标签的创建权限，只让可信发布者推送。

## 用标签发布

1. 同步 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 的版本号（例如 `0.1.2`）。运行 `cargo check --manifest-path src-tauri/Cargo.toml` 同步 `src-tauri/Cargo.lock`。首版已设为 `0.1.1`。
2. 更新 `RELEASE_NOTES.md`。同一份文字用于 GitHub Release 和应用内提示，应用按纯文本显示前 4096 个字符。
3. 提交并推送本次代码、版本和说明，再为该提交创建对应的 `v主版本.次版本.修订号` 标签。首次发布示例：

   ```powershell
   git tag v0.1.1
   git push origin v0.1.1
   ```

4. [Windows release 工作流](.github/workflows/release.yml) 会准备 FFmpeg、运行测试、构建 NSIS 安装包、签名并通过 Tauri 验证，再上传三个附件并标记为最新正式版。请按版本递增发布，不要重复使用旧标签或替换已发布版本的附件。
5. 用未登录的浏览器访问上方清单链接，检查其中的 `version` 和安装包链接。`0.1.1` 客户端检查 `0.1.1` 应显示已是最新版本；发布下一个版本后，再用 `0.1.1` 验证下载、安装、重启及原项目可用。

## 本地构建与手动发布

在已配置 Tauri 构建环境的 Windows x64 机器上，使用 PowerShell 7、pnpm、Rust stable，并按 [项目规划](PROJECT_PLAN.md) 准备 FFmpeg。在仓库根目录运行：

```powershell
pnpm install --frozen-lockfile
pnpm release:windows
```

脚本默认使用本机上述私钥，也可通过 `TAURI_SIGNING_PRIVATE_KEY` 指定。脚本会检查清单、下载地址和签名，并验证篡改安装包或版本号会导致验签失败。普通 `pnpm tauri build` 不生成更新签名。

看到 `Verified release` 后，若不使用 Actions，可在 GitHub 为对应标签创建正式 Release，将 `src-tauri/target/github-release/` 中**同一次构建**的以下三个文件原名上传，并设为 Latest：

- `Mona-Canvas_0.1.1_x64-setup.exe`
- `Mona-Canvas_0.1.1_x64-setup.exe.sig`
- `latest.json`

不要只上传安装包。清单包含对应签名、版本、说明和固定版本的下载链接。首次发布前或仓库尚未公开时，检查更新可能提示找不到清单；启动自动检查失败不会弹窗。
