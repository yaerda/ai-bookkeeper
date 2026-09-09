# ai-bookkeeper

Android 与 Web AI 智能记账应用，支持离线 Room、Azure 云同步和家庭共享账本。

Android 和 Web 默认在本机按账号记住上次选择的账本，重新打开或再次登录时恢复。
已删除或无权访问的账本会回退到可用账本；此偏好不跨设备同步，也不改变默认账本的离线数据归属。

两端采用与水彩柿子图标一致的柿橙、叶绿和米白配色。Android 通过共享浅色主题统一颜色，
保持现有布局、字体、导航和手势；Web 的移动端交易弹窗将保存操作固定在可视区域内。

Web 显示名称保存到账号云端资料，并用于家庭成员与月度盘点；旧版本机名称仅迁移一次，
已保存或明确清空的云端名称始终优先，不修改 Microsoft 身份。

生产 Web 版：<https://bookkeeper.fhou.net>

## 项目标签

项目是额外统计标签，不替换账本、分类或月份。“项目管理”按账本设置开关与起止日期，
默认创建范围为当前可编辑账本；同一账本的 Owner/Editor 共享配置，Viewer 只读。
普通新增按保存时的北京时间关联生效项目，可明确选择“不关联项目”，也可补标已结束或停用的项目。
手工取消不会因默认项目刷新而恢复，未修改项目的账目编辑也不会重写其他设备的项目调整。

Android 的首页 AI/语音输入、手工输入、AI 预览和通知快捷记账提供项目选择。
账单与统计可按项目筛选，分类明细延续同一项目口径；切换账本后不会沿用旧账本的筛选条件。
Android 图片识别仍保存到默认本地账本，项目选择也使用该账本的范围；多笔保存采用同一数据库事务，
保存期间目标状态变化或写入失败会回滚整批，避免重试时重复插入已保存的部分。
Web 的结构化账单导入默认不参与项目，存在生效项目而导入项未标项目时须再次确认。

## 📖 文档

| 文档 | 说明 |
|------|------|
| [PRD.md](./PRD.md) | 产品需求文档 — 功能定义、User Stories、验收标准 |
| [架构设计](./docs/architecture/ARCHITECTURE.md) | 系统架构总览 — 模块分层、Hilt DI、数据流、技术选型 |
| [数据库 Schema](./docs/architecture/DATABASE_SCHEMA.md) | Room 数据库设计 — Entity、DAO、索引、迁移策略 |
| [Azure OpenAI 集成](./docs/architecture/AZURE_OPENAI_INTEGRATION.md) | AI 集成方案 — Prompt 设计、离线回退、错误处理 |
| [模块间接口契约](./docs/architecture/MODULE_CONTRACTS.md) | 接口定义 — Repository、Domain Model、导航路由 |
| [Azure 同步与家庭账本](./docs/architecture/AZURE_SYNC.md) | External ID、Functions、PostgreSQL、家庭权限与同步规则 |
| [Web 客户端](./web/README.md) | Web 本地开发、身份配置和部署说明 |
| [换机与新会话交接](./docs/handoff/2026-09-09.md) | 已发布状态、分支边界、运行方式与数据护栏 |

## ⚡ 快速开始

### 前置要求

| 工具 | 最低版本 | 说明 |
|------|---------|------|
| **JDK** | 17 | Gradle 8.7 + AGP 要求 JDK 17+ |
| **Android SDK** | API 34 | compileSdk 34 |
| **Android Studio** | Hedgehog+ | 推荐，内置 JDK 17 |

### 本地安装 JDK（Windows）

```powershell
# 方式 1: 运行项目脚本（需管理员权限）
powershell -ExecutionPolicy Bypass -File scripts/setup-jdk.ps1

# 方式 2: 手动 winget 安装
winget install EclipseAdoptium.Temurin.17.JDK

# 验证
java -version   # 应显示 17.x 或更高
```

### 构建 & 测试

```bash
./gradlew build     # 编译 + lint + 单元测试
./gradlew test      # 仅单元测试
```

Web 客户端：

```bash
cd web
npm ci
npm test
npm run build
```

### CI

项目已配置 GitHub Actions (`.github/workflows/ci.yml`)，push/PR 到 `main` 时自动执行构建和测试。

### Android 自动更新

更新检查和 APK 下载优先使用官方东亚 API；官方源不可用时回退到原始 GitHub Release。
官方通道只转发本仓库正式发布的 APK，不使用第三方 GitHub 代理，也不发布本地构建的安装包。
这减少了客户端直接访问 GitHub 的依赖，但实际速度仍取决于用户所在网络。

下载窗口展示百分比、已下载/总大小和当前来源；总大小未知时展示已下载大小及不定进度条。
切换备用源、校验和失败原因也会显示。下载可取消并重试，残缺文件不会交给安装器；
安装前检查发布大小和可用的 SHA-256 校验值。应用在后台完成下载时保留安装包，返回后可点击安装。

### 语音与时间排序的发布门槛

CI 和 APK Release 都必须通过语音界面与 Room 回归测试，不能仅以“弹窗能打开”作为语音正常的依据。
覆盖首页长按、冷启动时先松手、收到识别文字后提交、失败后在弹窗重试、短按取消不录音，以及账单时间相同
时的稳定排序。新增记录保留记录时刻，选日期或编辑账单不会无意中将时间清零。

`SpeechInputSessionTest` 还覆盖识别中的重复请求、过期回调、就绪/结果超时和空最终回调。
部分系统语音服务会给出有效的中间识别文字，却返回空的最终结果；应用会保留这些文字并明确提示核对，
不会自动当作完整结果记账。

具备中文系统识别服务的 Android 13+ 设备还可运行真实 PCM 音频到输入框的回归：

```powershell
.\gradlew.bat :feature-input:connectedDebugAndroidTest "-Pandroid.testInstrumentationRunnerArguments.realSpeech=true"
```

音频夹具是“回归测试，午饭花了三十五元”，前面包含三秒静默。它只打包进测试 APK，不进入发布 APK。
此设备测试依赖系统识别服务；常规 CI 使用确定性的识别服务替身检查真实 Compose 输入、松手和提交链路。

## 月度资产盘点

Web 提供独立于收支交易的月度盘点，按当前账本的成员、渠道、资产类别和 CNY/HKD/USD 记录余额。
新月份继承历史值并标记待核对；分红险的计划保费、预计收益与现金价值分别保存。
盘点复用收入显示的账号口令与五分钟遮蔽窗口，并由后端短期授权保护；未解锁不加载资产资料。
完整行为与发布顺序见 [Web 客户端说明](./web/README.md#月度盘点)。

## 🛠 技术栈

- **语言**: Kotlin
- **UI**: Jetpack Compose + Material Design 3
- **Web**: React + TypeScript + Vite
- **存储**: Room (离线优先)
- **云端**: Azure Functions + PostgreSQL Flexible Server
- **身份**: Microsoft Entra External ID 邮箱验证码
- **DI**: Hilt
- **AI**: Azure OpenAI (自然语言提取)
- **OCR**: Google ML Kit
- **架构**: MVVM + Clean Architecture

Created by Agent Hub.
