# 测试与验收指南



## 测试原则

合并前按[合并条件](../CONTRIBUTING.md#合并条件)检查待合并的代码。先完成类型检查、单元测试和构建，再按改动影响选择专项测试。发布前按[发布验收](RELEASE.md#发布验收)检查最终分发文件。

- 修改共享服务或交互时，分别核对 Web 和桌面端的行为。
- 修复缺陷时补充能复现问题的回归测试，并验证修复后原有功能仍可使用。
- 自动化检查覆盖可重复验证的行为。涉及操作系统权限、原生窗口或真实安装的功能，在对应平台补充[人工验收](#人工验收)。



## 测试环境准备

按[开发环境指南](DEVELOPMENT.md#安装依赖)安装依赖。以下命令均在仓库根目录执行，测试入口定义在 [package.json](../package.json) 和 [scripts/verify/](../scripts/verify/) 中。

| 检查范围 | 需要准备 |
| --- | --- |
| 类型检查、单元测试与源码构建 | Node.js 24（`>=24.14.0 <25`）、npm 和项目依赖 |
| 数据库集成 | MongoDB Server 的 `mongod`、`mongos` 和完整的 [Database Tools](CONFIGURATION.md#官方工具与文件) |
| Web 界面 | 数据库集成环境，另需 Microsoft Edge（Windows）或 Playwright Chromium（Linux、macOS） |
| 桌面应用 | [目标平台的桌面资源](DEVELOPMENT.md#构建平台与资源)和图形环境。涉及数据库操作时还需准备数据库集成环境 |

[测试环境脚本](../scripts/verify/harness.ts)优先从 `MONGO_BIN_DIR` 查找服务端程序，从 `MONGO_TOOLS_DIR` 查找数据库工具。两项都指定时，脚本直接使用给定目录。未指定的目录从仓库的 `.runtime/` 下查找，分别匹配 `mongodb-*/bin` 和 `mongodb-database-tools-*/bin`。

例如，在 Linux 上可按程序安装位置设置以下变量，并在同一终端运行测试。

```sh
export MONGO_BIN_DIR=/opt/mongodb/bin
export MONGO_TOOLS_DIR=/opt/mongodb-tools/bin
```

复用桌面资源时，可将 `MONGO_TOOLS_DIR` 指向 `.runtime/desktop/<目标标识>/database-tools/bin`。桌面退出检查找不到独立工具目录时也会尝试这个位置。Web 服务日常使用的工具目录由 `tools.directory` 或 `PATH` 决定。



## 类型检查与单元测试

```sh
npm test
npm run build
npm run verify:licenses
```

`npm test` 依次运行[前端测试](../frontend/tests/)和[服务端测试](../tests/)，可分别用 `npm run test:frontend` 和 `npm run test:server` 单独执行。`npm run build` 包含类型检查，单独检查时运行 `npm run typecheck`。构建后核对 Web 分发目录中的许可证、版权和第三方声明。

检查源码能否独立构建和启动时，运行 `npm run verify:source`。[源码复现脚本](../scripts/verify/source.ts)在单独的源码副本中安装依赖、加载 SQLite、构建并启动服务，检查首次初始化、静态资源和正常退出。



## 数据库集成测试

完成 `npm run build` 后执行以下命令。[集成测试脚本](../scripts/verify/integration.ts)自行启动本地 MongoDB 进程，覆盖单机、副本集和分片集群。

```sh
npm run verify:integration -- all
```

涉及角色、连接授权或数据库写入时，核对实际操作目标、有效权限和最终状态。请求返回成功后仍应能从数据库读取预期变更。结果不确定时应提示核对，禁止自动重放写入。



## Web 应用测试

沿用数据库集成测试的构建产物和程序目录。使用 Chromium 时，首次运行或升级 Playwright 后可执行 `npx playwright install chromium` 安装匹配的浏览器。

```sh
npm run verify:browser
node --import tsx scripts/verify/ui-interactions.ts
```

浏览器测试覆盖主要操作流程。[交互测试](../scripts/verify/ui-interactions.ts)按[界面与交互设计规范](UI-DESIGN.md)检查状态保持和操作确认。集成和浏览器测试默认使用 Web 服务。已设置 `DESKTOP_EXECUTABLE` 时，先取消该变量再测试 Web 端。



## 桌面应用测试

在目标系统及架构上完成 `npm run desktop:prepare`，再生成程序目录并运行基础检查。

```sh
npm run desktop:package
npm run verify:desktop-platform
```

基础检查核对系统、架构、应用版本、SQLite 原生模块、许可文件及八项随包工具，验证启动、登录持久化和退出。Linux 的包格式须与准备和打包时一致。在 Windows x64 上运行 `npm run verify:desktop` 和 `npm run verify:desktop-lifecycle`，进一步检查窗口、托盘、重启和后台任务的生命周期。

要在桌面端复用集成和浏览器测试，将 `DESKTOP_EXECUTABLE` 指向待测程序。例如，Windows x64 目录版可在 PowerShell 中这样运行。

```powershell
$env:DESKTOP_EXECUTABLE = (Resolve-Path 'out/desktop/win32-x64/win-unpacked/DBForester.exe').Path
npm run verify:browser
```

测试脚本需要临时移动随包工具目录时，仅支持当前工作区 `out/` 或 `artifacts/` 中的产物。



## 安装、卸载与升级测试

下列自动化入口适用于 Windows x64。安装测试会实际安装、卸载或重装程序。先确认待测产物和安装目标，再执行相应命令。

| 检查范围 | 准备命令 | 测试入口 |
| --- | --- | --- |
| 最终安装包、卸载与重装 | `npm run desktop:dist` | `npm run verify:installer` |
| 安装选项和快捷方式 | `npm run desktop:prepare` | `node --import tsx scripts/verify/installer-options.ts` |
| 安装范围和迁移 | `npm run desktop:build` | `npm run verify:installer-scope` |
| 卸载清理选项 | `npm run desktop:build` | `npm run verify:uninstall` |
| 应用内更新 | `npm run desktop:build` | `npm run verify:desktop-updates` |

[桌面工作流](../.github/workflows/desktop.yml)在 GitHub 托管的临时 Windows 构建机上运行 `verify:installer`，安装本次生成的 EXE，验证已安装程序、卸载保留资料及重装。下载产物后，核对 `installer-results.json` 中的验收结果和 EXE 的 SHA-256。

安装范围、快捷方式、资料保留和清理行为应符合 [Windows 安装与卸载说明](DESKTOP.md#windows-安装与卸载)。独立测试包和模拟环境只验证相应逻辑。正式分发前仍须核对最终安装包及适用的[升级与数据恢复要求](RELEASE.md#升级与数据恢复)。

在 Linux 构建机上，完成 `npm run desktop:dist` 后用 Docker 运行[安装验收](../scripts/verify/linux-install.sh)。按本次实际构建的格式选择一条命令，传入未改名的安装包。可选的第二个参数为同架构、同格式的低版本包路径，用于验证跨版本升级。

```sh
arch=$(node -p process.arch)
bash scripts/verify/linux-install.sh "out/desktop/linux-$arch/DBForester-linux-$arch.deb"
bash scripts/verify/linux-install.sh "out/desktop/linux-$arch-rpm/DBForester-linux-$arch.rpm"
```

| 容器环境 | 验收内容 |
| --- | --- |
| Debian 12、Ubuntu 24.04 | 检查 DEB 架构与版本排序，使用 APT 安装、重装及卸载 |
| Red Hat UBI 9 | 检查 RPM 完整性、架构、依赖清单和版本排序。镜像缺少完整桌面依赖 |
| CentOS Stream 9 | 使用 DNF 安装、重装及卸载 RPM，核对已安装文件 |

下载 Database Tools、Windows 测试用 MongoDB 或拉取容器镜像时，遇到限流、连接中断等临时错误，最多间隔 10、30、60 秒重试三次。Debian 和 Ubuntu 镜像连续两次拉取失败后改用 Docker Hub 的对应官方镜像。摘要不符、安装失败或验收失败时直接报错。

安装验收使用同架构临时容器，检查桌面入口、图标与命令链接，以普通账号在 Xvfb 下启动已安装程序。重装和卸载后比对测试资料摘要。日志与报告位于 `artifacts/desktop/install-linux-<架构>-<格式>/`。分别记录容器检查、应用启动和真实系统验收结果，UBI 和 CentOS Stream 的结果不能代替 RHEL 桌面验收。



## 专项测试

| 范围 | 前置条件 | 运行方式 |
| --- | --- | --- |
| 故障恢复与边界条件 | 数据库集成测试环境 | `npm run verify:faults`、`npm run verify:edges` |
| 用途分组与成员归属恢复 | 浏览器测试环境 | `npm run verify:group-recovery` |
| 文档工作台 | 浏览器测试环境 | `node --import tsx scripts/verify/document-workbench.ts` |
| Windows 顶部栏与菜单 | 程序目录及数据库集成环境 | `node --import tsx scripts/verify/desktop-chrome.ts` |
| Windows 窗口与托盘 | 已完成桌面构建 | `node --import tsx scripts/verify/desktop-windows.ts` |
| Windows 退出确认 | 桌面构建及浏览器测试环境 | `node --import tsx scripts/verify/desktop-exit-dialog.ts` |



## 人工验收

- **界面与交互**　在目标平台核对布局、焦点、键盘操作、危险操作确认和取消后的状态。涉及系统缩放时，在对应显示设置下确认可读性与可操作性。
- **原生窗口**　核对窗口切换、托盘及文件对话框。Windows 原生文件对话框检查依赖 `npm run verify:installer` 生成的安装记录和已安装程序，运行 `node --import tsx scripts/verify/desktop-native.ts` 后按提示操作。
- **安装与升级**　在各分发平台使用最终安装包，确认安装、启动、升级及卸载行为。涉及 Windows 全机安装时，实际核对提权、用户身份和数据归属。签名与公证按[发布流程](RELEASE.md#验证签名与公证)核验。



## 验收通过条件

必需命令均成功退出，实际结果符合预期，相关人工检查通过。失败或缺少必需验证时，暂停合并或对应平台的发布。修复后重新验证受影响的范围。

在 PR 或发布记录中说明验证范围、结论和未验证项。不适用的项目注明原因。日志、截图和逐次执行结果留在本地，公开内容遵循[文档维护规范](../CONTRIBUTING.md#文档维护)。
