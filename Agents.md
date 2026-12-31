# Agents.md

## 项目概述

Work 是一款基于 MyGo（Go 桌面应用框架）、React 19 和 Vite 的跨平台桌面应用，前端使用 TypeScript 开发，采用 antd、shadcn/ui 风格组件与 Tailwind CSS v4 构建界面。

### 技术栈亮点

- **构建工具**: Vite（使用 rolldown-vite 替代默认打包器以获得更快的构建速度）
- **框架**: React 19 + TypeScript
- **桌面运行时**: MyGo（`github.com/egoist/mygo`，Go 编写，使用系统 WebView，无需 cgo）
- **前后端通信**: `mygo.Bind` 绑定 Go 服务，`mygo generate` 生成类型安全的 `src/mygo.ts` 客户端
- **组件**: antd + @ant-design/x、@base-ui/react
- **样式**: Tailwind CSS v4
- **工具链**:
  - `oxlint`: 超快速的 Rust linter（替代 ESLint 的部分功能）
  - `oxfmt`: Rust 格式化工具
  - `lefthook`: Git hooks 管理
  - `czg`: 交互式 commit 工具（commitlint 支持）

## 开发命令

```bash
# 启动桌面应用开发模式（mygo dev，内部运行 pnpm dev:web）
pnpm dev

# 仅启动 Web 开发服务器（端口 9000）
pnpm dev:web

# 构建前端资源
pnpm build:web

# 构建当前平台桌面安装包（输出到 build/<os>-<arch>/）
pnpm build

# 重新生成 Go 绑定的 TypeScript 客户端 src/mygo.ts
pnpm generate

# 仅做 TypeScript 类型检查
pnpm typecheck

# 代码检查
pnpm lint

# 单元测试；浏览器测试需先构建 Web、手机网页和官网
pnpm test:unit
pnpm test:browser

# 预览生产构建
pnpm preview

# 提交代码（自动运行 pre-commit hooks + 交互式 commit）
pnpm commit
```

`pnpm dev:mac` / `pnpm dev:desktop` 为 `pnpm dev` 的别名，`pnpm build:desktop` 为 `pnpm build` 的别名。

## 代码质量工具链

### Linting 和格式化

项目采用分层工具链，按优先级执行:

1. **oxlint** (.oxlintrc.json): 首选 linter，基于 Rust，速度快
2. **eslint** (eslint.config.mjs): 补充 oxlint，专注于 React Hooks 和 React Refresh
3. **prettier** (prettier.config.mjs): 代码格式化
   - 单引号
   - 分号
   - 打印宽度 130
   - 尾随逗号 all
   - 自动组织导入 (prettier-plugin-organize-imports)
   - Tailwind CSS 类排序 (prettier-plugin-tailwindcss)
4. **stylelint** (stylelint.config.mjs): CSS/SCSS 样式检查
5. **oxfmt**: 统一格式化工具（无配置，使用默认设置）

### Git Hooks (lefthook.yml)

Pre-commit hooks 会自动运行:

- Markdown: prettier
- JS/TS/TSX: prettier → oxlint (fix) → eslint (fix)
- CSS/SCSS: prettier → stylelint (fix)
- JSON: prettier
- Package.json: prettier

Commit-msg hook 会通过 commitlint 验证提交信息格式。

### Commit 规范

使用 `pnpm commit`（不是 `git commit`）会触发 czg 交互式 commit 工具:

支持的提交类型:

- `feat`: 新增功能
- `fix`: 修复缺陷
- `docs`: 文档更新
- `style`: 不影响代码含义的更改（格式、空格等）
- `refactor`: 既不修复错误也不添加功能的代码更改
- `perf`: 提高性能的代码更改
- `test`: 测试相关
- `build`: 构建系统或外部依赖项更改
- `ci`: CI 配置文件和脚本更改
- `chore`: 不修改 src 或测试文件的其他更改
- `revert`: 还原上一个提交

## 项目结构

```
main.go            # Go 应用入口：窗口、生命周期与 mygo.Bind 服务
mygo.config.ts     # MyGo 配置：name、slug、identifier、version、devUrl、
                   # devCommand、buildCommand、frontendDist、bindings、out
go.mod / go.sum    # Go 模块依赖
resources/icon.png # 应用图标
vite.config.ts     # Vite 配置（端口 9000，忽略 .mygo/ 与 build/）
src/
├── App.tsx        # 根组件
├── main.tsx       # 应用入口
├── mygo.ts        # mygo generate 生成的类型安全客户端（勿手动修改）
├── styles/        # 全局样式
└── chat/
    ├── app/       # 启动、窗口、工作台与页面加载
    ├── features/  # 按业务功能组织的桌面源码
    ├── shared/    # 跨功能复用的组件和逻辑
    ├── ui/        # 宿主控件与生成入口
    ├── plugins/   # 插件宿主
    └── mobile/    # 独立手机网页
internal/backend/  # Go 服务；嵌入资源放入 assets/{data,prompts,scripts}/
packages/          # work-ui 公共源码和 plugin-sdk 离线开发包
homepage/          # 独立官网
scripts/           # build、check、host、perf、release
tests/             # unit、browser、fixtures、go、visual
docs/              # guides、plans、reviews、archive、assets
.agents/skills/    # mygo-skills、work-release；外部技能按需恢复
```

新增文件遵循[开发与目录规范](docs/guides/development.md)：

- 桌面业务放在 `src/chat/features/<功能名>/`。`components/` 放组件与 JSX 渲染，`lib/` 放 Hooks、计算、类型和 Worker。共享能力在 `src/chat/shared/` 维护单一来源。保留插件、移动端与 `store.tsx` 的入口。
- 前端目录和文件用小写短横线，组件导出使用 PascalCase。直接引用具体文件；移动时检查动态导入、Worker 和构建清单。Go 文件用小写下划线，保留平台后缀与构建标签。第三方与生成文件沿用原规范。
- 公共 UI 修改 `packages/work-ui/` 后执行 `pnpm ui:sync` 和 `pnpm ui:check`。保留 SDK 离线资源、生成绑定和许可证；生成文件仅通过生成器更新。
- 测试按功能放入 `tests/unit/<功能名>/*.test.mts`（或 `.test.mjs`）、`tests/browser/<功能名>/*.test.mjs`。夹具、辅助代码分别放进 `tests/fixtures/`、`tests/browser/support/`。
- 构建用 `build/`、`dist/`；报告和截图写入 `reports/`、`reports/ui/`。仅将文档引用的精选样例放入 `docs/assets/ui/`。新增文档更新[导航](docs/README.md)。外部技能按需执行 `pnpm skills:restore`。

## 路径别名

- `@/*` 映射到 `src/*`（在 vite.config.ts 和 tsconfig.app.json 中配置）
- `@/mygo` 指向 `src/chat/service.ts` 服务适配器；不要将直接使用原生生成绑定的引用机械替换成此别名。

## 编辑器配置

VS Code 用户会自动获得:

- CSS 文件关联为 Tailwind CSS 语法
- 文件嵌套展示（组件、配置文件自动折叠）
- 保存时自动修复 oxlint 和 stylelint 问题

## 重要注意事项

1. **始终使用 `pnpm commit` 而不是 `git commit`**，以确保代码通过所有检查并遵循 commit 规范
2. **开发时使用 rolldown-vite** 而非标准 Vite，已在 package.json 的 pnpm overrides 中配置
3. **TypeScript 严格模式已启用**，包括 noUnusedLocals、noUnusedParameters 等
4. **使用 es-toolkit 而不是 lodash** 作为工具库
5. **所有样式使用 Tailwind CSS v4**，通过 Vite 插件集成
6. **`src/mygo.ts` 是生成文件**，由 `pnpm generate`、`mygo dev`、`mygo build` 自动生成，**不要手动修改**；Go 侧在 `main.go` 中通过 `mygo.Bind` 暴露服务
7. **端口需保持一致**：`vite.config.ts` 的 `server.port`（9000）必须与 `mygo.config.ts` 的 `devUrl`（http://localhost:9000）一致
8. **应用配置在 `mygo.config.ts`**（名称、标识符 `com.ttjl.work`、版本、构建/开发命令、资源与打包输出）
9. **MyGo 版本固定在 `go.mod`**（`github.com/egoist/mygo v1.0.0-beta.17`），CLI 和运行时版本为 `mygo-cli@^1.0.0-beta.17` 和 `mygo-runtime@^1.0.0-beta.17`，升级时保持同步；`pnpm exec mygo doctor` 可检查本机环境
10. **Go 绑定方法需导出**（首字母大写），`mygo generate` 才会将其转换为前端可调用的类型安全函数；需要前端监听的事件使用 `mygo.NewEvent`
11. **构建和发布前使用 [work-release 技能](.agents/skills/work-release/SKILL.md)**：验证实际包内容；应用及插件等发行包超过 20 MB 必须提醒用户；禁止把可选测试环境、依赖、源码、缓存或用户数据误装入主包。
12. **默认仅打包 Apple 芯片和 Windows x64**：只构建、验证和发布 macOS Apple Silicon（`darwin-arm64`）与 Windows x64（`windows-amd64`）两个目标的单架构安装包，发行目标固定，不随执行构建的电脑改变。同一 Windows 安装包须兼容 Windows 10 和 Windows 11，无需按系统版本分别打包。不生成 Linux、macOS Intel、Windows ARM64 或 Universal 通用包；必要更新文件遵循相同范围。除非用户明确要求扩大范围，不以缺少范围外的包为由阻塞发布，也不自动触发全平台发行流程。
13. **代码仍须保持 macOS、Windows 和 Linux 兼容**：共享代码中的路径、命令和依赖需兼顾各平台，平台专属功能应隔离实现；保留其他平台的实现与构建配置。修改涉及平台差异时进行相应检查，不能因缩小安装包发行范围而引入仅适用于本机的代码或删除其他平台支持。
