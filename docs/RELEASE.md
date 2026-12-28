# 发布流程

构建、验收、版本标签和分发文件必须对应发布分支上的同一提交。任何必需检查未通过，暂停发布。

按[贡献指南](../CONTRIBUTING.md#版本与正式发布)选择分支、审查 PR 和同步修复。命令示例在仓库根目录执行，逐步核对结果。切换终端或构建机时重新设置本次发布的变量。



## 确认发布范围

1. 发布负责人与维护者确认版本号、发布渠道、基线提交和纳入的变更，区分计划发布与紧急修订。
2. 列出目标平台、架构、最低运行环境、签名方式及验收负责人。启用在线更新时一并确认更新源和升级起点。
3. 核对项目许可和随包分发的第三方许可文件，包括 Database Tools 的许可与声明。
4. 逐项安排 Web 和桌面验收。自动化未覆盖的必需检查由维护者补验，并在 PR 或发布记录中保留结果。只分发通过验收的平台产物。



## 在 GitHub 上发布

### 首次配置

1. 确认默认分支 `main` 已包含 [Prepare release](../.github/workflows/prepare-release.yml)、[Release](../.github/workflows/release.yml)、[Sync release](../.github/workflows/sync-release.yml)、[CI](../.github/workflows/ci.yml)、[Desktop packages](../.github/workflows/desktop.yml) 及配套脚本。只有默认分支包含手动工作流，Actions 页面才会显示相应的[运行入口](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)。
2. 打开 **Settings → Actions → General → Workflow permissions**，默认权限可保持只读。勾选 **Allow GitHub Actions to create and approve pull requests** 并保存，供 Sync release 使用内置 `GITHUB_TOKEN` 创建同步 PR。维护者自行创建准备 PR，并负责审核和合并两个 PR。详见 [Actions 权限设置](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository)。
3. 在 **Settings → General → Pull Requests** 允许 Merge Commit。在 **Settings → Rulesets** 核对 `main`、`release/*` 和标签的保护规则。工作流需要创建发布分支、任务分支和新标签。若规则限制创建，先核对规则范围和授权，保留已有的 PR、必需检查、禁止强推和删除保护。



### 从候选版到公开发行

以 `0.1.0-rc.1` 为例。确认本次发布范围后，在仓库网页依次操作。单独运行 **Desktop packages** 只会构建和验收安装包。

| 位置 | 维护者操作 | 自动结果 |
| --- | --- | --- |
| Actions → Prepare release | 点击 **Run workflow**，选择 `main`，输入 `0.1.0-rc.1` 并运行 | 创建或复用 `release/0.1.0` 和准备分支 `chore/prepare-0.1.0-rc.1`。首次准备时将两个版本文件和发布说明模板提交到准备分支，不创建 PR |
| Prepare release → Summary | 点击 **Edit release notes** 编辑 `docs/release-notes/v0.1.0-rc.1.md`，保留版本标题，替换占位符并删除空章节。直接提交到准备分支，也可在本地修改后推送到该分支 | 创建 PR 前可多次提交到准备分支，不触发项目 CI |
| Summary → Review changes | 确认仅修改 `package.json`、`package-lock.json` 并新增本次发布说明 | 显示准备分支与发布分支的差异 |
| Summary → Create pull request | 核对预填的标题、正文、来源分支和目标分支 `release/0.1.0`，在表单中点击 **Create pull request** | 创建准备 PR 后启动四项 CI 检查，包括版本、说明及变更范围校验。后续推送到该准备分支会重新触发检查 |
| 准备 PR → Merge pull request | 核对目标为 `release/0.1.0`，检查通过后使用 Merge Commit 合并，暂停向该发布分支合入其他改动 | Release 核对准备 PR 和合并提交的 CI，调用 Desktop packages 构建并验收七个安装包。普通修复 PR 不启动发行 |
| Actions → Release → Summary | 确认所有任务成功，打开草稿链接，按[发布验收](#发布验收)补验自动化未覆盖的项目 | 工作流将安装包按版本命名，生成 `SHA256SUMS.txt`，在同一提交上创建附注标签 `v0.1.0-rc.1`，上传七个安装包和校验文件后停止 |
| Releases → 编辑草稿 | 核对说明、标签、提交、八份附件及签名状态。确认 RC 已标为预发布且不设为 Latest，点击 **Publish release** | Sync release 重新下载公开附件，核对安装包、校验文件和附注标签中的摘要，从最新 `main` 创建 `chore/sync-release-0.1.0-rc.1`，只合入发行标签指向的提交并创建同步 PR |
| Pull requests → 同步 PR | 检查主干的新功能及较高版本号仍保留，使用 Merge Commit 合入 `main` | 主干记录本次发行历史。按[发布完成条件](#发布完成条件)复核并归档 |

同步 PR 如显示 **Approve workflows to run**，先核对修改再点击，等待检查完成。这一步授权运行 [机器人创建的 PR 检查](https://docs.github.com/en/actions/concepts/security/github_token)，仍需单独审核并合并 PR。

**公开仓库中的标签在草稿发布前就已可见。** Alpha、Beta 和 RC 公开后均可下载。当前自动流程不使用 Windows 或 macOS 发布者证书，不执行 Apple 公证。正式版如启用 Windows 在线更新，另按[更新源验收](#windows-更新源与升级验收)分发更新文件。

后续候选版和正式版分别输入 `0.1.0-rc.2`、`0.1.0`，复用同一发布分支，每次重新构建。修订版 `0.1.1` 从已公开的 `v0.1.0` 建立 `release/0.1.1`。若需要在准备前合入修复，先按[建立发布分支](#建立发布分支)选定基线并完成修复 PR，再运行 Prepare release。



### 中断后继续

- **准备中断**时，核对已创建的分支，使用原版本重试。已有准备分支上的人工说明会保留，基线不符时停止。已创建准备 PR 时，直接在原 PR 中继续审核。
- **构建或上传中断**时，在原运行选择 [Re-run failed jobs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)，复用同次运行中尚未过期的产物。若尚未打标签，还需重跑产物已过期的打包任务。标签已创建时仅允许使用相同提交和摘要补传缺少的附件。不要重新打包覆盖已有标签。
- **下载核对或同步失败**时，先核对公开文件及工作流日志。网络故障可重试，摘要不符时按[失败处理与回退](#失败处理与回退)处置。无法自动解决的冲突按[发布与复核](#发布与复核)在独立同步分支处理。

以下命令供手动分步发布和故障核对使用。自动流程已完成的操作无需重复执行。



## 准备发布分支

### 核对仓库和版本

确认工作区、暂存区、提交历史及远端地址。`origin` 应指向项目仓库。保留已有改动，必要时另用干净的工作目录。

```powershell
git status --short --branch
git diff
git diff --cached
git log -5 --oneline
git remote -v
git fetch origin --tags
if ($LASTEXITCODE -ne 0) { throw '无法刷新分支和标签' }
git tag --list
```

输入经维护者批准的项目版本号，例如 `1.2.3-rc.1`。项目清单和准备分支使用该版本号，只有 Git 标签加 `v` 前缀。各次预发布版和正式版共用 `release/1.2.3`，分别使用独立的准备分支和标签。

```powershell
$releaseVersion = Read-Host '输入发布版本号（例如 1.2.3 或 1.2.3-beta.1）'
$versionPattern = '^(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)(-(alpha|beta|rc)[.][1-9][0-9]*)?\z'
if ($releaseVersion -cnotmatch $versionPattern) {
    throw '请使用 X.Y.Z、X.Y.Z-alpha.N、X.Y.Z-beta.N 或 X.Y.Z-rc.N，N 从 1 开始'
}
$targetVersion = $releaseVersion.Split('-')[0]
if ($targetVersion -eq '0.0.0') { throw '不得发布占位版本' }
$releaseBranch = "release/$targetVersion"
$prepareBranch = "chore/prepare-$releaseVersion"
$releaseTag = "v$releaseVersion"
$existingTags = git tag --list $releaseTag "v$targetVersion"
if ($LASTEXITCODE -ne 0 -or $existingTags) { throw '请核对本次标签或目标正式版是否已存在' }
git ls-remote origin "refs/heads/$releaseBranch" "refs/tags/$releaseTag"
if ($LASTEXITCODE -ne 0) { throw '无法核对远端发布分支和标签' }
```

远端查询失败或标签已存在时，停止并核对发布记录。发布分支已存在时，核对基线及待合入的 PR，复用该分支并跳过新建步骤。



### 建立发布分支

新建发布分支时，按发布类型选择以下一种基线，记录完整提交 SHA 和批准依据。

**新功能版本**从通过审查的 `main` 提交建立发布分支。核对所含 PR，确保本次范围完整。

```powershell
$baseCommit = Read-Host '输入已批准的主干提交完整 SHA'
$resolved = git rev-parse --verify --end-of-options "$baseCommit^{commit}"
if ($LASTEXITCODE -ne 0 -or $resolved -cne $baseCommit) { throw '请核对基线 SHA' }
git merge-base --is-ancestor $baseCommit origin/main
if ($LASTEXITCODE -ne 0) { throw '请核对提交是否属于主干及检出历史是否完整' }
```

**每个修订版**从上一正式版标签建立独立发布分支，例如从 `v1.2.3` 建立 `release/1.2.4`。排除预发布版，核对标签指向的提交与原发布记录一致。不得从已包含后续功能的主干打包修订版。

```powershell
$stableTag = Read-Host '输入最新正式版标签（vX.Y.Z）'
if ($stableTag -eq 'v0.0.0' -or $stableTag -cnotmatch '^v(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)$') { throw '请核对正式版标签' }
$major, $minor, $patch = $stableTag.Substring(1).Split('.')
$nextPatch = [bigint]$patch + 1
if ($targetVersion -cne "$major.$minor.$nextPatch") { throw '请核对上一正式版标签和修订号' }
$baseCommit = git rev-parse --verify "refs/tags/$stableTag^{commit}"
if ($LASTEXITCODE -ne 0) { throw '找不到原正式版提交' }
$stableRefs = git ls-remote --exit-code origin "refs/tags/$stableTag" "refs/tags/$stableTag^{}"
if ($LASTEXITCODE -ne 0 -or $stableRefs -cnotcontains "$baseCommit`trefs/tags/$stableTag^{}") {
    throw '远端正式标签与本地记录不一致'
}
```

确认基线后，由发布负责人建立发布分支。按[发行阶段](../CONTRIBUTING.md#版本号和标签)限制功能变更，所有改动通过 PR 合入。

```powershell
git show --stat --oneline $baseCommit
$existingBranch = git ls-remote --refs origin "refs/heads/$releaseBranch"
if ($LASTEXITCODE -ne 0 -or $existingBranch) { throw '请核对远端发布分支，禁止覆盖' }
git branch --no-track $releaseBranch $baseCommit
if ($LASTEXITCODE -ne 0) { throw '本地发布分支创建失败' }
git push -u origin "refs/heads/$releaseBranch"
if ($LASTEXITCODE -ne 0) { throw '发布分支未建立，请核对远端状态' }
```

紧急修订须先按[紧急修复流程](../CONTRIBUTING.md#已发布版本出现重大问题)合入修复及回归测试，再准备版本。



## 版本设置

### 核对版本信息

以根目录 [package.json](../package.json) 的 `version` 为准，按[版本号和标签](../CONTRIBUTING.md#版本号和标签)确定版本。预发布版转为正式版时，通过新的准备 PR 去掉预发布后缀，重新构建、签名和验收。禁止将预发布包改名后分发为正式版。

| 核对项 | 要求 |
| ------ | ---- |
| 版本清单 | `package-lock.json` 的 `version` 和 `packages[""].version` 与项目版本一致 |
| Git 标签 | 格式为 `v<版本号>`，指向验收通过的发布提交 |
| 发布说明 | 文件名为 `docs/release-notes/<完整标签>.md`，不加语言后缀 |
| 安装包 | 包内版本与项目版本一致，归档文件名包含版本、系统和架构 |
| GitHub Release | 使用已核对的标签和同一批验收文件 |

保持 `appId`、产品名称和用户数据目录稳定。不要随应用版本修改 Electron、Node.js、Database Tools 或其他依赖的版本。



### 更新版本文件

从对应发布分支创建准备分支。复用已有准备分支时，先核对基线，跳过新建分支的命令。版本文件已更新时直接执行[版本一致性检查](#版本一致性检查)。

```powershell
git fetch origin
if ($LASTEXITCODE -ne 0) { throw '无法刷新发布分支' }
git switch --no-track -c $prepareBranch "origin/$releaseBranch"
if ($LASTEXITCODE -ne 0) { throw '请核对准备分支与发布基线' }
npm version $releaseVersion --no-git-tag-version
if ($LASTEXITCODE -ne 0) { throw '版本更新失败，停止发布准备' }
git diff -- package.json package-lock.json
```

使用 [`npm version`](https://docs.npmjs.com/cli/v11/commands/npm-version/) 同步清单和锁文件。保留 `--no-git-tag-version`，避免自动提交或提前打标签。核对差异，确保没有无关的依赖变更。



### 版本一致性检查

更新版本文件后、构建发布包前和创建标签前，都要执行以下检查并保存结果。

```powershell
$versions = node -p "JSON.stringify({manifest: require('./package.json').version, lock: require('./package-lock.json').version, root: require('./package-lock.json').packages[''].version})" | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '无法读取项目版本' }
if ($releaseVersion -cnotmatch $versionPattern -or $releaseVersion.Split('-')[0] -eq '0.0.0' -or
    $versions.manifest -cne $releaseVersion -or
    $versions.lock -cne $releaseVersion -or
    $versions.root -cne $releaseVersion -or
    $releaseBranch -cne "release/$($releaseVersion.Split('-')[0])" -or
    $releaseTag -cne "v$releaseVersion") {
    throw '项目版本无效或与锁文件、发布分支、计划标签不一致'
}
```



## 审查并固定发布提交

在准备分支按[发布说明模板](#发布说明模板)编写中文说明，列出用户可见的变化、升级要求和已知问题。每个版本在[发布说明目录](release-notes/)保留一份文件，例如 `v1.2.3-rc.1.md` 或 `v1.2.3.md`。构建和验收信息另存到发布记录。

仓库内的链接以发布说明文件所在目录为基准使用相对路径，例如 `[快速开始](../../README.md#快速开始)`。Release 工作流生成草稿时，会用已验收的完整发行提交 SHA 将文件、目录和图片的相对链接转换为绝对地址，保留外部链接和页内锚点。手动创建草稿时也须核对这些地址使用同一提交的完整 SHA。

在独立工作目录按[开发环境指南](DEVELOPMENT.md#安装依赖)安装依赖。保留仓库的 `.npmrc`，按锁文件安装，记录操作系统、架构及 `node --version`、`npm --version` 的结果。依次运行单元测试、构建和许可证检查。

```powershell
npm ci
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }
npm test
if ($LASTEXITCODE -ne 0) { throw '单元测试失败' }
npm run build
if ($LASTEXITCODE -ne 0) { throw '类型检查或 Web / 服务构建失败' }
npm run verify:licenses
if ($LASTEXITCODE -ne 0) { throw '分发许可文件检查失败' }
```

`npm run build` 包含类型检查。合并前按[合并条件](../CONTRIBUTING.md#合并条件)完成专项验收。

版本准备 PR 只包含版本文件和发布说明，目标为 `$releaseBranch`。必要修复单独提交 PR。维护者完成审查后使用合并提交（Merge Commit）合入发布分支。

最后一个 PR 合入后暂停该发布分支的后续合并。在独立、干净的工作目录检出发布分支的合并提交，核对其完整 SHA。不得使用准备分支、主干或上一个预发布版的提交代替。

```powershell
$releaseCommit = Read-Host '输入已核对的发布分支合并提交完整 SHA'
git fetch origin
if ($LASTEXITCODE -ne 0) { throw '无法刷新发布分支' }
$tip = git rev-parse --verify "refs/remotes/origin/$releaseBranch^{commit}"
if ($LASTEXITCODE -ne 0 -or $tip -cne $releaseCommit) { throw '发布分支已变化，请重新核对' }
git switch --detach $releaseCommit
if ($LASTEXITCODE -ne 0) { throw '无法检出发布提交' }
$changes = git status --porcelain
if ($LASTEXITCODE -ne 0 -or $changes) { throw '请改用干净检出' }
git show --stat --oneline $releaseCommit
```

在固定提交上重新执行[版本一致性检查](#版本一致性检查)、依赖安装、单元测试、构建和许可证检查。所有平台核对同一 SHA。源码或构建配置变更须重新提交 PR，重新固定提交并验收。重新打包或签名后须重新验收产物。



## 构建与签名

发布 Web 端时使用固定提交，依次执行 `npm ci`、`npm run build` 和 `npm start`，按[配置与启动](CONFIGURATION.md)核对服务。

准备桌面安装包时，先配置签名和更新源，再选择本地构建或 [GitHub Actions 构建](#使用-github-actions-构建)。两种方式都必须核对产物和源提交。



### 配置签名和更新源

- 需要发布者签名时，通过受控构建环境注入凭据，按[代码签名说明](https://www.electronjs.org/docs/latest/tutorial/code-signing)配置证书或签名服务。构建前在 PowerShell 中设置 `$env:DESKTOP_SIGN = '1'`，在 macOS 中设置 `export DESKTOP_SIGN=1`。
- 使用 CI 签名时，先核对工作流的凭据映射、签名开关和验证步骤。需要修改工作流时，须通过 PR 并重新固定发布提交。
- 启用 Windows 在线更新时，将 `DESKTOP_UPDATE_URL` 设为维护者控制的 HTTPS 目录。使用 GitHub Actions 时核对同名仓库变量。旧版未配置更新源时，先手动安装带更新源的版本。
- 构建预发布版时，打包程序会忽略正式更新源。核对预发布包不含正式更新配置，不向正式更新目录上传预发布版文件。
- `DESKTOP_UPDATE_ALLOW_LOOPBACK` 仅用于隔离验收，发布构建不得启用。更新地址发生变化时重新打包和验收。



### 本地构建安装包

按[打包配置](../scripts/desktop/package.ts)选择目标，在系统和 Node.js 架构均与目标匹配的构建机上执行。

| `DESKTOP_TARGET` | 构建环境 | 安装包路径 |
| --- | --- | --- |
| `win32-x64` | Windows x64 | `out/desktop/win32-x64/DBForester-<版本>-windows-x64-Setup.exe` |
| `linux-x64` | Linux x64，DEB | `out/desktop/linux-x64/DBForester-linux-x64.deb` |
| `linux-arm64` | Linux ARM64，DEB | `out/desktop/linux-arm64/DBForester-linux-arm64.deb` |
| `linux-x64` | Linux x64，RPM | `out/desktop/linux-x64-rpm/DBForester-linux-x64.rpm` |
| `linux-arm64` | Linux ARM64，RPM | `out/desktop/linux-arm64-rpm/DBForester-linux-arm64.rpm` |
| `darwin-x64` | macOS Intel x64 | `out/desktop/darwin-x64/DBForester-mac-x64.dmg` |
| `darwin-arm64` | macOS Apple Silicon ARM64 | `out/desktop/darwin-arm64/DBForester-mac-arm64.dmg` |

在固定提交的干净工作目录中安装依赖、准备 Electron 和官方工具资源，再生成安装包。

Linux 在准备资源前选择 `DESKTOP_LINUX_FORMAT`，未设置时默认生成 DEB。按[打包说明](DEVELOPMENT.md#打包)分别以 `deb` 和 `rpm` 执行准备、构建与验收，避免混用工具归档。

```powershell
npm ci
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }
npm run desktop:prepare
if ($LASTEXITCODE -ne 0) { throw '桌面资源准备失败' }
npm run desktop:dist
if ($LASTEXITCODE -ne 0) { throw '桌面打包失败' }
```

`DESKTOP_TARGET` 默认取构建机的系统和架构。逐项检查命令退出码和工具包的 SHA-256 校验结果。使用 `desktop:dist` 生成安装包，`desktop:package` 生成的程序目录仅供测试。

核对 `dist/desktop/build-info.json` 中的提交、构建时间和工作区状态。检查“关于”窗口的版本、平台及提交标识，确保版本与项目清单、安装器一致，提交可追溯到验收 SHA。发布日期以 GitHub Release 为准。



### 使用 GitHub Actions 构建

选择 CI 构建时，在打标签前启动 [Desktop packages](../.github/workflows/desktop.yml)。确认默认分支和发布分支均包含工作流，GitHub CLI 已登录，发布分支仍指向 `$releaseCommit`。

```powershell
gh workflow run desktop.yml --ref $releaseBranch
if ($LASTEXITCODE -ne 0) { throw '无法触发桌面构建' }
```

[触发工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)后，记录运行地址、编号、尝试次数和目标平台。即使已用 [`--ref`](https://cli.github.com/manual/gh_workflow_run) 指定分支，也要核对实际构建的完整 SHA。若与 `$releaseCommit` 不一致，停止使用该批产物。

确认目标平台的构建和检查均通过，再下载对应产物。对下载的文件逐一验证签名并完成安装及业务验收。不得用其他构建的测试结果代替。

手动构建和自动发布的 Actions Artifacts 均从各自上传时起保留 1 天，过期不影响已上传的 Release 附件。

七项独立打包任务结束后，在运行的 **Summary** 页查看 **Build summary**。仅重跑失败任务时，汇总表也会列出同一运行中此前成功且未过期的产物。确认七项核验通过，按表中链接下载并解压，用表中的大小和 SHA-256 核对安装包本身。GitHub 的 Artifact 摘要用于校验外层 ZIP。

Windows 和 macOS 产物名为 `desktop-<目标标识>`，Linux 为 `desktop-<目标标识>-<格式>`，例如 `desktop-linux-arm64-rpm`。逐项核对安装包、`dist/desktop/build-info.json`、平台验收报告和适用的更新文件。其他工作流可通过 `workflow_call` 复用这套构建，调用方须允许 `contents: read` 和 `actions: read`。工作流仅上传到 Actions，不创建标签或 Release。



### 验证签名与公证

Windows 分别检查安装包和应用程序的签名。要求发布者签名时，两者的 `Status` 都须为 `Valid`，签名证书的发布者须与预期一致。

```powershell
Get-AuthenticodeSignature -LiteralPath "out/desktop/win32-x64/DBForester-$releaseVersion-windows-x64-Setup.exe" |
    Format-List Status, StatusMessage, SignerCertificate
Get-AuthenticodeSignature -LiteralPath 'out/desktop/win32-x64/win-unpacked/DBForester.exe' |
    Format-List Status, StatusMessage, SignerCertificate
```

- macOS 在实际安装的应用上验证 Developer ID 签名、Apple 公证及系统安全检查。临时本地签名不能作为发布者签名。
- Linux 核对分发包摘要，记录采用的签名方式及验证结果。
- 签名或公证未达到发布要求时，暂停对应平台的分发。经维护者明确批准分发未签名包时，在发布说明中标明并核对目标系统的安装提示。

签名、公证和封装完成后，再验收最终文件并生成校验值。



## 发布验收

按[测试与验收指南](VERIFICATION.md#测试环境准备)准备环境并选择测试入口。验收对象是固定提交生成的最终分发文件。按平台记录通过、失败、未执行及不适用的项目，说明缺失项和不适用的原因。必需检查未执行或未通过时，暂停对应范围的发布。



### Web 与共享功能

| 范围 | 通过条件 |
| --- | --- |
| 工程与源码交付 | 类型检查、单元测试和生产构建通过。干净源码能独立安装、构建和启动，许可证与第三方声明齐全 |
| 数据库管理 | [集成测试](VERIFICATION.md#数据库集成测试)通过。目标部署上的核心操作、权限控制、只读保护与官方工具行为符合设计 |
| 操作反馈与恢复 | 故障、边界条件和分组恢复等[专项测试](VERIFICATION.md#专项测试)通过。能区分失败、部分完成和结果待核对，写入不会自动重放 |
| 页面交互 | [浏览器测试](VERIFICATION.md#web-应用测试)通过。操作目标、状态保留和危险操作确认符合[交互规范](UI-DESIGN.md) |



### 桌面应用

在拟分发的系统和架构上，用最终安装包验证安装、使用、升级及卸载。[桌面应用测试](VERIFICATION.md#桌面应用测试)和[安装、卸载与升级测试](VERIFICATION.md#安装卸载与升级测试)覆盖可自动验证的行为。实际安装、原生交互、系统提权和签名须分别核验。

| 范围 | 通过条件 |
| --- | --- |
| 安装与启动 | 无开发环境依赖，程序、安装器和项目版本一致。首次设置、登录、SQLite、数据库连接及随包工具正常 |
| 原生交互 | 窗口、菜单、文件对话框和适用的托盘操作可用。取消退出保留工作状态，确认退出后服务和工具进程正常释放 |
| Windows 安装范围 | [安装范围与迁移](DESKTOP.md#安装范围与迁移)符合用户选择。使用其他账号提权时仍能区分发起者与管理员，升级保持原目录、安装范围和快捷方式选择 |
| Windows 迁移 | 全机版通过完整性与注册信息核验后才可移除个人版。失败或中断时保留可用安装和资料，重试时重新核对用户与目标。清理未完成时明确提示 |
| Windows 卸载 | [清理选项](DESKTOP.md#windows-卸载与重装)默认关闭，仅按发起用户明确选择的范围清理。身份或路径无法核实时保留资料，静默卸载、覆盖安装和更新不触发清理 |
| Linux 安装包 | 用 `dpkg-deb -f` 或 `rpm -qp`、`rpm -qpR` 核对包名、版本、架构与依赖。预发布版排在对应正式版之前。按包格式和架构记录安装、X11 / XWayland 启动、重装、升级、卸载和资料保留情况 |

Windows 分发包须核对文件清单、SHA-512、卸载入口和版本信息。变更 electron-builder 或 NSIS 时，复核安装与卸载顺序、用户身份和参数传递。安装目标存在歧义时必须停止，其他安装不受影响。



### 升级与数据恢复

升级前退出应用并备份[桌面用户数据目录](DESKTOP.md#使用与数据)。指定 `DBFORESTER_DESKTOP_HOME` 时备份该目录。Web 端须停止服务，同时备份 TOML 配置和[实例文件](CONFIGURATION.md#实例文件)。

升级和同版本重装须保留账号、连接、实例密钥、审计及任务记录。没有上一正式版时，跨版本升级标为不适用。涉及数据格式变化时，在副本上验证迁移和恢复，在发布说明中写明备份要求、迁移方式、失败恢复方法及兼容范围。



## 归档与更新验收

### 版本化归档与摘要

验收后立即归档，避免后续构建覆盖输出。保留 Windows 安装包原名，使其与更新清单一致。为 DEB、RPM 和 DMG 的归档文件名补上版本号，保留系统和架构。仅归档通过验收的产物。以 `0.1.0-rc.1` 为例，全部平台通过时的文件名如下。

```text
DBForester-0.1.0-rc.1-windows-x64-Setup.exe
DBForester-0.1.0-rc.1-linux-x64.deb
DBForester-0.1.0-rc.1-linux-arm64.deb
DBForester-0.1.0-rc.1-linux-x64.rpm
DBForester-0.1.0-rc.1-linux-arm64.rpm
DBForester-0.1.0-rc.1-mac-x64.dmg
DBForester-0.1.0-rc.1-mac-arm64.dmg
```

按标签在 `artifacts/releases/<标签>/` 下建立独立目录。以下示例归档 Windows 安装包。同名文件已存在时先核对来源和摘要，禁止覆盖。

```powershell
$releaseDirectory = Join-Path 'artifacts/releases' $releaseTag
New-Item -ItemType Directory -Path $releaseDirectory -Force | Out-Null
$releaseFile = Join-Path $releaseDirectory "DBForester-$releaseVersion-windows-x64-Setup.exe"
if (Test-Path -LiteralPath $releaseFile) { throw '归档已存在，请先核对来源与摘要' }
Copy-Item -LiteralPath "out/desktop/win32-x64/DBForester-$releaseVersion-windows-x64-Setup.exe" -Destination $releaseFile -ErrorAction Stop
Get-FileHash -LiteralPath $releaseFile -Algorithm SHA256
```

启用 Windows 在线更新时，将同一次构建的 `latest.yml` 和 `.blockmap` 一并归档。收齐所有平台的最终安装包和更新文件后生成 `SHA256SUMS.txt`。

```powershell
$releasePackages = Get-ChildItem -LiteralPath $releaseDirectory -File |
    Where-Object { $_.Extension -in @('.exe', '.deb', '.rpm', '.dmg', '.yml', '.blockmap') } | Sort-Object Name
if (-not $releasePackages) { throw '归档中没有安装包' }
$checksums = foreach ($file in $releasePackages) {
    $digest = Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256
    '{0}  {1}' -f $digest.Hash.ToLowerInvariant(), $file.Name
}
$checksums | Set-Content -LiteralPath (Join-Path $releaseDirectory 'SHA256SUMS.txt') -Encoding ASCII
```

记录已验收文件与归档副本的文件名对应关系，逐个比对文件大小和 SHA-256。文件内容变动时重新验收并计算摘要。

归档安装包、校验文件和发布说明。发布记录单独保存，不纳入源码和公开附件。记录应关联版本、标签、完整 SHA、准备 PR、构建环境、CI 运行、各平台验收范围、签名与公证、升级起点、已知问题及负责人。公开附件不得包含凭据、个人路径、备份或运行数据。



### Windows 更新源与升级验收

启用 Windows 在线更新时，按系统和架构隔离更新目录。为 Windows x64 准备同一构建的 `latest.yml`、安装包和 `.blockmap`。核对文件名、摘要、版本号与下载路径。重新签名后，重新生成更新文件并验收。

更新源只向客户端提供更高版本的正式版。预发布版单独安装验收，禁止将预发布版写入正式更新目录的 `latest.yml`。

使用 `npm run verify:desktop-updates` 检查更新流程。下载取消、传输中断或校验失败不得触发安装。普通退出不安装更新，重启更新前须确认未完成操作。存在上一正式版时，用最终包验证实际升级，核对提权、安装目标、登录状态和用户资料。通过 Release 下载复核后再启用更新源。



## 创建并核对发布标签

归档完成后，发布负责人核对发布说明、验收记录、文件摘要和源提交。重新执行[版本一致性检查](#版本一致性检查)，确认本地检出和远端发布分支均指向验收 SHA。

```powershell
$headCommit = git rev-parse --verify HEAD
if ($LASTEXITCODE -ne 0 -or $headCommit -cne $releaseCommit) { throw '检出提交与验收记录不符' }
$changes = git status --porcelain
if ($LASTEXITCODE -ne 0 -or $changes) { throw '检出目录有未提交内容，停止发布' }
$remoteTip = git ls-remote --exit-code origin "refs/heads/$releaseBranch"
if ($LASTEXITCODE -ne 0 -or (-split $remoteTip)[0] -cne $releaseCommit) {
    throw '远端发布分支发生变化，请重新固定提交并验收'
}
$localTag = git tag --list $releaseTag
if ($LASTEXITCODE -ne 0 -or $localTag) { throw '请先核查本地标签' }
$existingTag = git ls-remote origin "refs/tags/$releaseTag"
if ($LASTEXITCODE -ne 0 -or $existingTag) { throw '请先核查远端标签' }
```

发布负责人获得授权后，使用验收提交的完整 SHA 创建 [Git 附注标签](https://git-scm.com/docs/git-tag)，核对标签指向的提交和该提交中的项目版本。

```powershell
git tag -a $releaseTag $releaseCommit -m "发布 $releaseVersion"
if ($LASTEXITCODE -ne 0) { throw '标签创建失败，停止发布' }
$tagObject = git rev-parse --verify "refs/tags/$releaseTag^{tag}"
if ($LASTEXITCODE -ne 0) { throw '未找到附注标签对象' }
$tagCommit = git rev-parse --verify "refs/tags/$releaseTag^{commit}"
if ($LASTEXITCODE -ne 0 -or $tagCommit -cne $releaseCommit) { throw '标签与验收提交不一致' }
git show "${releaseTag}:package.json"
```

确认推送授权后，只推送本次标签并核对远端标签对象和目标提交。

```powershell
git push origin "refs/tags/$releaseTag"
if ($LASTEXITCODE -ne 0) { throw '标签推送结果需核对，停止分发' }
$remoteTags = git ls-remote --exit-code origin "refs/tags/$releaseTag" "refs/tags/$releaseTag^{}"
if ($LASTEXITCODE -ne 0 -or
    $remoteTags -cnotcontains "$tagObject`trefs/tags/$releaseTag" -or
    $remoteTags -cnotcontains "$releaseCommit`trefs/tags/$releaseTag^{}") {
    throw '远端标签对象或目标提交不一致，停止分发'
}
```

若推送中断，先核对远端和本地的标签对象、目标提交与验收记录，再决定能否继续。禁止强推、重建已共享标签或使用 `git push --tags` 批量推送。不得在 Release 页面另建同名标签。



## 发布与复核

在 GitHub 创建 Release 草稿，选择已核对的标签，标题使用 `DBForester <完整标签>`。将对应的[版本发布说明](release-notes/)作为正文，省略重复的一级标题。补充发布日期、源提交 SHA、平台架构、安装包名称、签名或公证状态及校验方法。

从本次归档中上传已验收的安装包和 `SHA256SUMS.txt`，保持附件名称与校验文件一致。

核对发布日期、完整 SHA、平台和架构、附件、签名、摘要、升级说明及已知问题。Alpha、Beta 和 RC 均标为预发布，不得设为最新正式版。维护者完成最终确认后，由发布负责人公开 Release。

从发布页面重新下载每个附件，核对 SHA-256 与归档一致。在对应平台完成安装、启动和版本复核，保存 Release 地址、发布时间和复核记录。

启用 Windows 正式更新时，先上传安装包和配套文件，验证下载成功后再上传 `latest.yml`。通过实际更新地址复核升级，发现异常立即暂停更新。

发布后不得移动标签或替换同版本安装包。发现问题时按[失败处理与回退](#失败处理与回退)处置。

每次发行下载复核通过后，按[发布后同步与清理](../CONTRIBUTING.md#发布后同步与清理)逐版同步。核对本次标签和验收 SHA，避免带入发布分支上尚未发行的提交。

```powershell
git fetch origin --tags
if ($LASTEXITCODE -ne 0) { throw '无法刷新主干和标签' }
$tagCommit = git rev-parse --verify "refs/tags/$releaseTag^{commit}"
if ($LASTEXITCODE -ne 0 -or $releaseTag -cne "v$releaseVersion" -or $tagCommit -cne $releaseCommit) {
    throw '标签与发行记录不一致'
}
git merge-base --is-ancestor $tagCommit origin/main
if ($LASTEXITCODE -eq 0) { throw '主干已包含该提交，请核对已有同步记录' }
if ($LASTEXITCODE -ne 1) { throw '无法核对主干历史' }
$syncBranch = "chore/sync-release-$releaseVersion"
git switch --no-track -c $syncBranch origin/main
if ($LASTEXITCODE -ne 0) { throw '请核对同步分支和工作区' }
git merge --no-ff --no-commit $tagCommit
```

如有冲突，在同步分支解决。核对主干后续改动和版本号，验证后提交合并结果。向 `main` 提交同步 PR，合并后执行 `git fetch origin`，再用 `git merge-base --is-ancestor $tagCommit origin/main` 核对发行提交已进入主干。



## 失败处理与回退

| 发现阶段 | 处理方式 |
| --- | --- |
| 打标签前检查失败 | 暂停发布。源码或配置修复经 PR 合入发布分支后，重新固定提交、构建和验收 |
| 标签指向错误或推送结果未知 | 暂停分发，核对远端标签对象和目标提交。已共享的错误标签标明作废，保留记录并更换版本号或预发布序号 |
| 标签已共享，最终包验收失败 | 停止发布，保留原标签及失败记录。修复后使用新版本和标签 |
| 发布后发现问题 | 标明影响范围，暂停受影响的下载和更新渠道。保留原始摘要和调查记录。重新发行时，预发布版递增序号，正式版另发经验证的修订版 |
| 需要回退 | 退出应用，保存故障现场和数据副本。核对数据兼容性，必要时先恢复匹配的升级前备份 |

先在副本上演练回退，再安装归档旧包。恢复备份前核对备份时间，并告知用户恢复操作会丢失备份之后的本地变更。禁止直接删除数据目录。回退应用无法撤销目标 MongoDB 中的写入，恢复业务数据须另行核对数据库备份和恢复方案。



## 发布说明模板

标题使用完整版本标签。用中文说明用户能看到的变化和需要采取的操作。只保留有内容的章节，发布前替换全部占位符。提交编号、构建信息和验收记录单独归档。

```markdown
# DBForester <完整标签>



## 重要提示

- <需要用户在安装或升级前了解的变化及应对方法>



## 新增功能

- <新增的功能、使用入口及适用场景>



## 功能改进

- <已有功能的变化及对使用者的影响>



## 问题修复

- <原问题的触发条件和修复后的行为>



## 兼容性及升级说明

- <适用平台、系统要求、可升级版本及备份、迁移或恢复步骤>



## 已知问题

- <影响范围、限制和可行的临时处理方法>
```



## 发布完成条件

- [ ] 版本号经维护者确认，项目清单与锁文件一致。
- [ ] 发布说明文件名与完整标签一致，内容与 Release 正文相符，无空章节或占位符。
- [ ] 准备 PR 已合入发布分支。构建、验收和远端附注标签指向同一发布提交。
- [ ] 单元测试、类型检查、构建、Web 与共享功能验收通过，未验证范围明确记录。
- [ ] 各平台最终包通过安装、业务、原生交互及适用的升级验收。不适用项已注明原因。
- [ ] 签名与公证符合本次分发要求，许可与第三方声明齐备，凭据和运行数据未进入附件。
- [ ] 归档文件、验收文件与发布附件摘要一致，版本、平台、架构可以识别。
- [ ] Release 已关联正确标签，下载复核通过，发布记录与回退材料已保留。
- [ ] 预发布版保持预发布标记并与正式更新渠道隔离。正式版完成适用的在线升级复核。
- [ ] 本次发行已同步回主干，已核对受影响的发布分支，分支清理已获授权或记录保留原因。
