# 开发环境指南

所有命令均在仓库根目录执行。首次开发 Web 页面，准备 Node.js 和 npm 后即可[安装依赖](#安装依赖)并[启动开发服务器](#web-开发)。桌面应用和数据库集成测试需要额外资源。部署已构建的服务请参阅 [Web 部署](CONFIGURATION.md#web-部署)，运行测试请参阅[测试与验收指南](VERIFICATION.md)。



## 环境要求

| 工作内容 | 需要准备 |
| -------- | -------- |
| 获取源码与提交改动 | Git |
| Web 开发、构建与单元测试 | Node.js `>=24.14.0 <25`、npm。查看页面还需要浏览器 |
| 连接数据库 | 可访问的 MongoDB 8.0 或更高版本，以及具备相应权限的账号 |
| Web 备份、恢复及导入导出 | 在运行 DBForester 服务的主机上准备对应的 MongoDB Database Tools |
| [桌面开发](#桌面开发) | 目标系统及架构的构建机、图形环境、tar、Electron 和配套工具资源 |
| [数据库集成测试](VERIFICATION.md#数据库集成测试) | 本地 `mongod`、`mongos` 及完整的 Database Tools |
| [浏览器测试](VERIFICATION.md#web-应用测试) | 集成测试环境，以及 Windows 上的 Edge 或其他系统上的 Playwright Chromium |

Node.js 版本范围由 [package.json](../package.json) 的 `engines.node` 指定。[自动检查](../.github/workflows/ci.yml)和[桌面构建](../.github/workflows/desktop.yml)使用兼容下限 24.14.0。部署时建议使用包含最新[安全修复](https://nodejs.org/en/blog/vulnerability/)的 Node.js 24 LTS。项目未限定 npm 的最低版本。

开发普通界面和连接远程数据库都无需在本机安装 MongoDB Server。DBForester 使用嵌入式 SQLite 保存自身数据。运行备份等工具任务时，服务会逐项检测可执行文件，缺少某个工具只影响依赖它的任务。



## 项目依赖

[package.json](../package.json) 声明直接依赖和允许的版本范围，[package-lock.json](../package-lock.json) 记录具体安装版本。下表列出 20 项运行依赖和 12 项开发依赖。更新直接依赖时，请按锁文件同步表中的版本。`npm ci` 统一安装这些包，无需逐个安装或全局安装。Electron 运行文件和测试用浏览器需按对应章节另行准备。



### 运行依赖

| 包名                             | 锁定版本 | 用途 |
| -------------------------------- | -------- | ---- |
| `react`                          | 18.3.1   | 构建工作台、表单等界面组件 |
| `react-dom`                      | 18.3.1   | 将 React 组件渲染到页面 |
| `antd`                           | 5.29.3   | 提供表格、表单、弹窗等 UI 组件 |
| `@ant-design/icons`              | 5.6.1    | 提供界面图标 |
| `monaco-editor`                  | 0.52.2   | 编辑查询表达式和 JSON 文档 |
| `@monaco-editor/react`           | 4.7.0    | 在 React 组件中加载和管理 Monaco 编辑器 |
| `@babel/parser`                  | 7.29.17  | 解析原生查询表达式的语法结构 |
| `fastify`                        | 5.12.8   | 提供 HTTP 服务与 API 路由 |
| `@fastify/cookie`                | 11.1.5   | 解析和设置登录会话 Cookie |
| `@fastify/multipart`             | 9.4.0    | 接收文件上传 |
| `@fastify/static`                | 11.0.0   | 提供构建后的 Web 静态资源 |
| `@sinclair/typebox`              | 0.34.52  | 定义并校验接口数据结构 |
| `@fastify/type-provider-typebox` | 5.2.0    | 从 TypeBox 定义推导 Fastify 路由类型 |
| `mongodb`                        | 7.10.1   | 通过 Node.js 驱动连接 MongoDB 并执行命令 |
| `bson`                           | 7.3.4    | 处理 BSON 类型与 Extended JSON 转换 |
| `better-sqlite3`                 | 13.2.0   | 在本地存储平台账号、连接配置及任务等数据 |
| `smol-toml`                      | 1.9.1    | 解析 Web 服务的 TOML 配置 |
| `@noble/hashes`                  | 1.8.2    | 生成操作确认所用的 SHA-256 摘要 |
| `electron-updater`               | 6.8.12   | 处理桌面应用更新检查、下载及安装 |
| `semver`                         | 7.8.6    | 比较桌面更新版本号 |



### 开发依赖

| 包名                    | 锁定版本 | 用途 |
| ----------------------- | -------- | ---- |
| `typescript`            | 5.7.3    | 执行类型检查并编译服务端和桌面端代码 |
| `tsx`                   | 4.23.15  | 直接运行 TypeScript 开发脚本、测试及验收脚本 |
| `vite`                  | 6.4.6    | 启动前端开发服务器并构建 Web 资源 |
| `@vitejs/plugin-react`  | 4.7.0    | 为 Vite 提供 React 编译和快速刷新支持 |
| `electron`              | 45.8.2   | 运行桌面主进程和应用窗口 |
| `electron-builder`      | 26.18.0  | 生成桌面程序目录及安装包 |
| `playwright`            | 1.65.2   | 自动操作浏览器和 Electron 窗口进行验收 |
| `@types/node`           | 24.19.4  | 提供 Node.js API 类型 |
| `@types/react`          | 18.3.32  | 提供 React 组件与 Hooks 类型 |
| `@types/react-dom`      | 18.3.7   | 提供 React DOM 类型 |
| `@types/better-sqlite3` | 7.6.13   | 提供 SQLite 接口类型 |
| `@types/semver`         | 7.7.1    | 提供版本解析与比较接口类型 |



## 安装依赖

确认 Node.js 与 npm 版本后，按锁文件安装，保留 `devDependencies`。重新安装前，先正常退出使用该目录的服务、桌面应用和测试进程，避免原生模块被占用。

```sh
node --version
npm --version
npm ci
```

保留根目录 [.npmrc](../.npmrc) 的 `ignore-scripts=true`。项目使用预编译的 SQLite 原生模块和对应平台的 esbuild 二进制。切换系统或处理器架构后，在目标环境重新执行 `npm ci`，不要跨平台复制 `node_modules`。



## Web 开发

[dbforester.toml](../dbforester.toml) 中的 `storage.data_dir` 决定开发服务使用的实例目录。首次设置或切换目录时参阅[配置管理](#配置管理)。

```sh
npm run dev
```

[开发脚本](../scripts/dev.ts)同时启动 Vite 和 Fastify。浏览器打开 `http://127.0.0.1:5173`，首次使用时请打开终端输出的管理员设置链接。

- Vite 固定监听 `127.0.0.1:5173`，将 `/api` 和 `/health` 转发到服务端，默认目标为 `http://127.0.0.1:9100`。
- 访问 `http://127.0.0.1:5173/health`，返回 `status` 为 `ok` 表示开发代理和 API 可用。此检查不访问目标数据库。
- 修改 React 页面时可使用热更新。修改服务端代码或 TOML 配置后，用 `Ctrl+C` 停止开发服务，再重新启动。



## Web 构建

停止占用同一端口或数据目录的开发服务，再构建并运行。

```sh
npm run build
npm start
```

`npm run build` 先执行类型检查，再生成 `dist/server/` 和 `dist/web/`。只做类型检查时运行 `npm run typecheck`。`npm start` 运行已构建的服务端，同一端口提供页面和 API，默认访问 `http://127.0.0.1:9100`。修改源码后需要重新构建。

登录后，管理员和团队成员都可以在“系统管理 → 设置”中查看并复制当前服务的版本、服务端系统与架构、构建时间和 Git 提交标识，无需选择 MongoDB 连接。Web 端仅提供信息查看和复制。

`npm run build` 将项目版本、构建时间和提交标识写入 `dist/server/build-info.json`。服务启动时读取这份记录，登录后可通过 `GET /api/app/info` 查询。没有 Git 环境时仍可构建，提交标识显示“未提供”。`npm run dev` 从根目录的 `package.json` 读取版本，构建时间和提交标识均显示“未提供”。



## 配置管理

Web 开发和构建后的服务默认读取仓库根目录的 [dbforester.toml](../dbforester.toml)。下方示例使用独立的开发数据目录。请修改已有配置节中的对应字段，避免重复声明同名配置节。

```toml
[server]
host = "127.0.0.1"
port = 9100

[storage]
data_dir = "./.runtime/web-dev"

# 可选，填写包含 mongodump 等可执行文件的目录
# [tools]
# directory = "./.runtime/database-tools/bin"
```

- TOML 中的相对路径以配置文件所在目录为基准。默认数据目录为 `./data`，同一目录同一时间只允许一个服务实例使用。
- 指定 `tools.directory` 后，服务在该目录查找工具。未配置时通过服务进程的 `PATH` 查找。无需工具任务时可省略 `[tools]`。
- 首次初始化使用空目录。打开终端输出的首次设置链接创建 DBForester 管理员，再按需添加数据库连接。请勿分享带有 `setup_token` 的链接或提交本地数据、凭据和私有配置。

构建后可通过启动参数临时覆盖端口和数据目录。命令行路径相对于当前工作目录，参数列表见 `npm start -- --help`。

```sh
npm start -- --port 9101 --data-dir ./.runtime/web-dev
```

更多配置项、实例文件和备份要求见[配置与启动](CONFIGURATION.md)。



## 桌面开发

### 构建平台与资源

[桌面资源清单](../scripts/desktop/resources.ts)按系统、架构和包格式选择工具包。准备资源和打包须在目标平台执行，`DESKTOP_TARGET` 默认取当前 Node.js 进程的平台与架构。显式指定的目标也必须与运行环境一致。

| 构建环境 | 目标标识 | 安装包 |
| -------- | -------- | ------ |
| Windows x64 | `win32-x64` | NSIS `.exe` |
| Linux x64 | `linux-x64` | `.deb`、`.rpm` |
| Linux ARM64 | `linux-arm64` | `.deb`、`.rpm` |
| macOS Intel | `darwin-x64` | `.dmg` |
| macOS Apple Silicon | `darwin-arm64` | `.dmg` |

Linux 未设置 `DESKTOP_LINUX_FORMAT` 时只生成 DEB，不根据发行版自动切换。DEB 需要 `dpkg-deb`，RPM 需要 `rpm`、`rpmbuild` 和 `xz`。构建机需具备 Electron 和[随包工具](DESKTOP.md#其它目标与签名)的运行库。可参考[工作流](../.github/workflows/desktop.yml)中的 Ubuntu 24.04 依赖安装步骤。

完成 `npm ci` 后，在桌面开发机上执行一次资源准备。重装依赖、切换目标平台或包格式后重新执行。

```sh
npm run desktop:prepare
```

[准备脚本](../scripts/desktop/prepare.ts)下载 MongoDB Database Tools 100.20.1，校验 SHA-256，使用系统 `tar` 解压并检查工具与许可文件，然后运行 Electron 安装脚本。Windows 使用系统自带的 `tar.exe`。工具存放在 `.runtime/desktop/<目标标识>/database-tools/bin`，RPM 资源目录在目标标识后加 `-rpm`。

已有匹配的官方归档时，可在准备前将 `MONGO_TOOLS_ARCHIVE` 指向归档文件。指定的归档优先于缓存，校验失败时停止准备。切换格式时须改用匹配的归档或取消此变量。此变量仅提供 Database Tools，Electron 运行文件和打包工具仍需可用的缓存或网络。



### 启动与调试

桌面端使用独立的用户数据目录和动态分配的本地端口。要指定开发实例的位置，可在启动前按当前终端设置 `DBFORESTER_DESKTOP_HOME`。

Windows PowerShell

```powershell
$env:DBFORESTER_DESKTOP_HOME = Join-Path (Get-Location) '.runtime/desktop-dev'
npm run desktop:dev
```

Linux 或 macOS

```sh
DBFORESTER_DESKTOP_HOME="$PWD/.runtime/desktop-dev" npm run desktop:dev
```

`desktop:dev` 先构建 Web、服务端和桌面代码，再启动 Electron。首次使用时在窗口中创建管理员。页面改动可先用 Web 热更新调试，窗口、托盘及本地服务问题在桌面端复现。修改代码后从应用菜单退出，再运行 `npm run desktop:dev`。仅收起到托盘会保留原进程。



### 打包

按需要选择构建命令，输出位于 `out/desktop/<目标标识>/`，RPM 输出位于 `out/desktop/<目标标识>-rpm/`。各命令都包含编译步骤。

| 命令 | 用途 |
| ---- | ---- |
| `npm run desktop:package` | 生成可直接启动的程序目录，便于本地调试 |
| `npm run desktop:dist` | 生成目标平台的安装包 |

Linux 在同一架构上分别打包时，每次在同一终端中准备资源、构建和验收。以下示例构建 RPM，改为 `export DESKTOP_LINUX_FORMAT=deb` 即可构建 DEB。

```sh
export DESKTOP_LINUX_FORMAT=rpm
npm run desktop:prepare
npm run desktop:dist
npm run verify:desktop-platform
```

生成程序目录后，按[桌面应用测试](VERIFICATION.md#桌面应用测试)检查启动、登录持久化、随包工具和退出流程。Linux 桌面窗口使用 X11 或 XWayland。无图形桌面的 Linux 构建机可参照[桌面工作流](../.github/workflows/desktop.yml)使用 Xvfb 和 Openbox 验证窗口。安装与签名说明见[桌面应用](DESKTOP.md)。



## 常见问题

| 现象 | 处理方法 |
| ---- | -------- |
| Node.js 版本不符合要求 | 用 `node --version` 检查当前终端，切换至 24.14.0 及以上的 24.x 后重新安装依赖 |
| `npm ci` 报清单与锁文件不一致 | 确认在根目录执行，检查两个文件是否来自同一份代码，保留锁文件排查差异 |
| Windows 报 `EPERM unlink` | 正常退出占用该目录的 Node.js 或 Electron 进程，确认文件占用解除后重新执行 `npm ci` |
| 找不到 `tsx`、`tsc` 或原生模块 | 检查上次安装是否成功、是否省略了开发依赖，以及平台和架构是否匹配 |
| 端口占用 | 停止冲突的服务。Vite 固定使用 5173，API 端口可通过 `server.port` 调整 |
| 数据目录被占用或无法初始化 | 先确认是否有其他实例在运行。新实例选择独立空目录，保留原目录及密钥 |
| Electron 或工具包下载失败 | 根据报错区分下载来源，检查网络及缓存。工具包校验失败时核对目标和归档，移走错误归档后重新准备 |
| 测试提示找不到目录或程序 | 按[测试环境准备](VERIFICATION.md#测试环境准备)核对程序目录、可执行权限和浏览器安装情况 |
