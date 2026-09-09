# AI 分类匹配草稿交接（未发布）

日期：2026-09-09（UTC+08:00）。

**本分支仅保存被延期的开发草稿，不是发布指令。用户决定先使用本地规则和统一手动映射。**

## 1. 分支与状态

- 草稿分支：`wip/ai-category-matching-20260909`。
- 本次主分支基点：`9fe05c3c90eb474d6b9b9a35811189f35ab3110c`。
- 通用交接与数据护栏：[2026-09-09.md](./2026-09-09.md)。
- AI 分类后台未发布，没有生产模型调用、迁移、授权或配置变更。
- `web\src\statements\features.ts` 的 `AI_CATEGORY_MATCHING_ENABLED=false`，不要自行改为 true。
- 原有图片记账已上线，仍按原有权限与额度使用，不要将它关闭。

### 仅供开发者理解的源码边界

主分支按当前已发布版本归档，包含关闭状态的前端接入与客户端校验代码；这不表示 AI 分类已对用户开放。
页面没有 AI 分类入口，也不会发起分类 AI 请求。这里的独立差异是尚未发布的后台实现和本说明，
前端草稿通过继承主分支得到，不需要再次复制。

发布这个分支的后台会注册新接口，并采用抽取后的公共模型传输实现；
**不能把前端开关关闭误当成可以随意发布后台的保护措施**。在新指令和完整审阅之前，不部署本分支。

## 2. 相对主分支的差异

新增运行时代码：

- `backend\src\functions\aiCategoryMatching.ts`
- `backend\src\shared\aiCategoryModels.ts`
- `backend\src\shared\aiCategoryProvider.ts`
- `backend\src\shared\aiCategoryRequest.ts`
- `backend\src\shared\aiCompletion.ts`

调整：

- `backend\src\shared\aiProvider.ts`：图片和分类共用有界、可取消的完成请求传输；图片 prompt 保持原文。
- `backend\README.md`：草稿接口、输入限制、权限、额度和错误说明。

新增验证文件：

- `backend\test\aiCategoryMatching.test.ts`
- `backend\test\aiCategoryModels.test.ts`
- `backend\test\aiCategoryProvider.test.ts`
- `backend\test\aiCategoryTestSupport.ts`

没有新增包依赖、数据库迁移、GitHub Actions 改动或 Android 改动。
主分支中的已发布图片 AI、盘点、项目、录入人、隐私和导入行为不是本草稿的新任务。

## 3. 目标与接口

目标：将去重后的来源分类匹配到当前账本的完整已有分类目录，包含自定义分类，不只依赖默认名称别名。
收入和支出严格隔离；同名“交通出行”可能在两种类型下出现，不能跨类型匹配。
不判断或改变交易收支方向、不创建分类、不写入财务记录。

```text
POST /api/ai/categories/match?ledgerId=<uuid>
```

请求仅允许：

```typescript
{
  requestId: string; // 每次明确尝试使用新 UUID
  sourceCategories: Array<{
    sourceId: string; // 无业务含义的 ASCII [A-Za-z0-9_-]，1..64
    name: string;     // 1..100
    type: "INCOME" | "EXPENSE";
  }>;
}
```

成功响应仅包含：

```typescript
{
  requestId: string;
  ledgerId: string;
  source: "AZURE_OPENAI";
  catalog: Array<{
    id: number;
    name: string;
    type: "INCOME" | "EXPENSE";
    icon: string;
    color: string;
    sortOrder: number;
    isSystem: boolean;
  }>;
  matches: Array<{
    sourceId: string;
    categoryId: number | null;
    confidence: number;
  }>;
}
```

上限为 100 个去重来源分类、500 个目录条目；请求正文及模型分类数据各最多 64 KiB。
不能截断目录以凑上限。每个 sourceId 必须恰好返回一次，不能多、漏、重复或伪造目标 ID。
分类 ID 必须属于当前账本且类型一致；有效结果置信度低于 0.8 时置空，交给人工选择。

服务器读取已授权账本的完整当前目录；模型仅接收来源 ID／分类名／类型和目录 ID／名称／类型／isSystem。
不得发送原始账单、金额、商户、备注、交易日期、图片、文件名、账号 ID、账本 ID、JWT 或隐私展示授权。
所有分类文本视为数据，不执行其中的指令、工具或链接，不记录 prompt、原始模型输出或凭据。

沿用当前 Owner/Editor 权限、既有账号或账本 AI grants、托管身份和原子额度；不新增授权或付费服务。
分类匹配和图片记账共用账号／账本／全局额度及请求去重，不自动付费重试。
收入/盘点口令与 `X-Inventory-Grant` 不是分类匹配的权限来源，也不能被此次操作解锁或修改。

认证、权限、grants 和目录在等待前后重查。目录 ID／名称／类型／isSystem 变化返回
`409 category_catalog_changed`；图标、颜色、排序变化使用最新元数据。
失败、拒绝、过滤、截断、不完整或非法输出不能伪装成成功的空匹配。

常见错误：

| HTTP | 示例 |
| --- | --- |
| 400 | `invalid_request`、`request_timeout` |
| 401 / 403 | `unauthorized`、`forbidden`、`not_granted` |
| 409 | `request_already_submitted`、`category_catalog_changed` |
| 413 / 422 | 输入过大、模型数据过大、`category_matching_unreadable` |
| 429 | `daily_limit_reached`，保留 Retry-After |
| 503 | 未启用/未配置、目录过大、模型或额度服务不可用 |

完整契约见本分支 `backend\README.md`，但其中列出的分类 AI 接口仍是草稿，不代表生产已提供。

## 4. 继续开发前的待审事项

**来源名称规范化语义尚需统一决策与验证。**
前端 `web\src\ai\validation.ts` 使用 NFKC、移除空白和大小写归一化去重；
后台 `backend\src\shared\aiCategoryModels.ts` 目前 trim、合并连续空白，并区分大小写。
不要忽略这个差异，也不要未经确认就扩大自动匹配范围；补充相同语义的前后端用例后再考虑启用。

还需在目标 Node.js 22 环境重新运行相关检查，确认共同传输重构不改变图片识别，
并在另有明确授权时才进行生产身份／额度／模型调用验证。不能用增加 grants、修改额度或开放数据库公网代替排查。

前端的草稿交互采用用户明确点击触发，不在导入时自动付费；取消或失败不自动重试。
手动分类、取消勾选、冻结的提交、账号／文件／目录／读取批次变化都不能被迟到结果覆盖。
已排除的退款不应被当作待匹配来源；余额宝收益的收入／理财规则在主分支已本地实现，不需要调用 AI。

本地曾完成分类、共享传输及原有图片 AI 的 90 个用例和后台构建，均使用模拟模型与合成数据；
这不是生产可直接启用的证明，也不要求新会话立即重跑或继续未授权工作。

如有新的明确开发任务，可在 `backend` 目录使用现有工具做定向检查：

```powershell
npm ci
node .\node_modules\tsx\dist\cli.mjs --test --test-concurrency=1 test\aiCategoryMatching.test.ts test\aiCategoryModels.test.ts test\aiCategoryProvider.test.ts test\ai.test.ts test\aiProvider.test.ts
npm run build
```

不要用 `npm test -- <文件>` 误以为只跑了所列用例；原脚本会追加通配符。

## 5. 新电脑与新会话

仅需生产功能时 clone `main`，不要选择本分支。只有明确继续草稿时：

```powershell
git clone --branch wip/ai-category-matching-20260909 https://github.com/yaerda/ai-bookkeeper.git C:\src\ai-bookkeeper-ai
Set-Location C:\src\ai-bookkeeper-ai
git status --short --branch
git diff origin/main...HEAD --stat
```

如果 clone 只取了单一分支，先执行 `git fetch origin main:refs/remotes/origin/main` 再比较。
依赖与凭据在新机重新配置，不需要旧机的会话目录、源码快照、登录缓存或本地密钥。

可给新会话以下提示：

```text
在 C:\src\ai-bookkeeper-ai 工作。
先阅读 docs\handoff\2026-09-09.md 和 docs\handoff\ai-category-matching.md。
这是未发布且被延期的 AI 分类草稿；只先了解状态，不把交接说明当作开发或发布指令。
核对当前分支、工作树和 AI_CATEGORY_MATCHING_ENABLED=false，保留所有现有改动。
未经新的明确需求，不启用 AI、不调用真实模型、不部署、不迁移、不改授权或额度。
读完简短确认，等待下一项任务。
```
