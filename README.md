<h1 align="center"><img src="src/web/public/brand/icon.png" width="72" height="72" alt=""><br>DBForester</h1>

<p align="center">
  <strong>一款面向 MongoDB 的数据库运维工具，支持 Web 和桌面应用。</strong>
</p>

<p align="center">
  管理用户权限、诊断集群、查询文档、备份和恢复数据，追溯事务的最终结果。
</p>

<p align="center">
  <code>MongoDB 8.0+</code>　<code>TypeScript</code>　<code>React</code>　<code>Electron</code>　<a href="LICENSE">Apache-2.0</a>
</p>

<p align="center">
  DBForester 由社区独立开发和维护，未获 MongoDB, Inc. 赞助或认可，亦非其官方产品。
</p>

<p align="center">
  <a href="#功能特性">特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#桌面应用">桌面应用</a> ·
  <a href="#项目文档">文档</a> ·
  <a href="CONTRIBUTING.md">贡献</a>
</p>

![DBForester 桌面工作台展示星河书库的副本集拓扑、访问权限和运行摘要](assets/readme/overview.webp)



## 功能特性

### 用户与权限管理

为什么 `book_editor` 能修改 `catalog`，却只能读取 `library`？用户详情列出了每项授权的来源。这个账号单独获得了 `catalog` 的读写角色，又从「图书编目」组继承了 `library` 的只读角色。

每个用途分组都对应一个 MongoDB 自定义角色。你可以按组批量授权，换用其他客户端也能继续管理这些角色。创建用户或重置密码成功后，可一键复制含密码的连接 URI。请通过安全渠道交付。

![搜索 book 并打开 book_editor 的详情，查看单独授予的 catalog 读写角色和从图书编目组继承的 library 只读角色](assets/readme/permissions.webp)



### 集群与运行诊断

从实例概览查看 MongoDB 版本、部署拓扑、主节点和连接数。在「集群与诊断」中检查副本集成员、分片列表和均衡器状态，核对运行参数。操作受限时，界面会说明原因，帮助你区分部署限制和账号权限不足。



### 备份与恢复

三个文件都叫 `backup.archive`，哪一份来自 `library.books`？文件详情会列出来源连接、数据库与集合、生成时间和关联任务。

通过 MongoDB 官方工具执行备份、恢复、导入和导出。拥有两端连接管理员权限的成员还可以跨连接复制备份，在恢复前核对来源和目标库。

![三个同名备份分别来自图书、借阅和作者集合，文件详情显示 library.books 的备份范围及关联任务](assets/readme/backup.webp)



### 操作审计

平台管理员可以按时间、成员、连接或集合检索操作，从一条事务记录追溯整个事务的执行过程和最终状态。

下图中，更新 12 条图书记录和插入 2 条借阅记录的命令都已完成。由于事务最终回滚，两处改动都没有提交。

![事务详情显示更新和插入命令均已完成，事务最终状态为已回滚](assets/readme/audit.webp)



### 文档工作台

用可视化条件筛选文档，也可以直接编写 JSON、原生查询和聚合管道。每个标签页独立保留查询条件和结果。在表格、树形和 JSON 视图之间切换时，仍能区分 ObjectId、日期和不同精度的数值等 BSON 类型。



### 数据库管理

在资源树中搜索数据库、集合和视图，展开集合就能查看索引。可以从选中的资源直接进入文档工作台或索引管理，也可以通过 GridFS 上传、下载和管理文件。



### 操作安全

用环境标签区分同名连接，为重要实例开启只读保护。DBForester 会根据当前成员和数据库账号的权限提示操作限制。按筛选条件批量更新或删除前，可以主动统计匹配数。**操作范围包含全部匹配文档，分页和查询上限不会缩小写入范围。**

写入时若连接中断、结果无法确认，DBForester 会保留待核对记录，不会自动重复提交。



### Web 与桌面

在浏览器和桌面应用中使用相同的工作台，两端分别保存账号、连接和运行数据。桌面安装包内置运行环境和 8 种 MongoDB 官方工具。



## 快速开始

准备 Node.js 24 LTS（最低 24.14.0，推荐使用最新安全补丁版）和 npm，在仓库根目录执行以下命令。目标数据库需为 MongoDB 8.0 或更高版本。



### Web 应用

```sh
npm ci
npm run build
npm start
```

首次启动时，打开终端输出的设置链接创建管理员。之后默认访问 `http://127.0.0.1:9100`。更新源码后，请重新构建。

在使用 systemd 的 Linux 系统上，可将 DBForester 注册为系统服务，详见[配置与启动](docs/CONFIGURATION.md)。



### 桌面应用

根据使用场景选择以下任一方式。两种方式均会自动构建 Web 前端、服务端和桌面端，无需单独执行 `npm run build`。

#### 构建并启动

适用于本地开发和调试。构建完成后直接启动桌面应用，无需安装。

```sh
npm ci
npm run desktop:prepare
npm run desktop:dev
```

#### 生成安装包

适用于安装和分发。构建完成后生成目标平台的安装包，无需提前启动桌面应用。

Windows x64 使用 `.exe`，macOS 按 Intel 或 Apple Silicon 选择 `.dmg`。Linux 先确认架构（x64 或 ARM64），再按发行版选择 Debian / Ubuntu 的 `.deb` 或红帽系的 `.rpm`。Linux 默认构建 DEB，构建 RPM 时请先执行 `export DESKTOP_LINUX_FORMAT=rpm`。详见[构建平台与资源](docs/DEVELOPMENT.md#构建平台与资源)。

```sh
npm ci
npm run desktop:prepare
npm run desktop:dist
```

Windows x64 安装包位于 `out/desktop/win32-x64/`，文件名为 `DBForester-<version>-windows-x64-Setup.exe`。

> 首次构建时需要安装依赖并准备桌面资源。后续仅修改源码时，可直接执行 `npm run desktop:dev` 或 `npm run desktop:dist`。重新安装依赖、切换目标平台或 Linux 包格式后，需重新执行 `npm run desktop:prepare`。



## 项目文档

- [文档目录](docs/README.md) · 配置与部署、开发环境、架构设计等
- [贡献指南](CONTRIBUTING.md) · 报告问题、提出建议和参与开发
- [版本维护与安全策略](SECURITY.md) · 查看支持范围，私下报告安全问题
- [AI 辅助开发约定](AGENTS.md) · 文件修改、分支与提交规则



## 许可证

DBForester 采用 [Apache License 2.0](LICENSE)，版权信息见 [NOTICE](NOTICE)。第三方组件遵循各自的许可证。构建后可在 Web 站点的 `/licenses/THIRD-PARTY-NOTICES.txt` 或桌面应用资源目录的 `licenses` 文件夹查看依赖声明。
