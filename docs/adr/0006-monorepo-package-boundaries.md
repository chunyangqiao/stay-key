# Monorepo 按产品与共享能力拆包

仓库采用 pnpm workspace，产品应用位于 `apps/desktop` 和 `apps/extension`；共享能力位于 `packages/core`、`packages/ui`、`packages/protocol` 和 `packages/assets`。

`core` 保存领域模型、加密、保险库格式和平台无关状态；`ui` 保存共享业务页面与组件；`protocol` 保存版本化同步契约和运行时校验；`assets` 保存品牌与静态源资产。只有应用包含 Chrome、Electron、文件系统或本机窗口等平台适配器，并向 `ui` 注入窄接口。Desktop renderer 只通过 preload 公开的有限 API 访问 main process；Chrome Extension side panel 只通过消息适配器访问 background service worker 管理的连接和缓存。

考虑过的方案：继续共享根目录源码；只共享组件而复制业务页面；在共享包中直接使用 Chrome 与 Electron API。

后果：`core`、`protocol` 和 `assets` 不能依赖 DOM、Chrome 或 Electron，`ui` 不能直接依赖应用实现。Electron 与 Chrome 应用分别生成自身所需的静态资源 URL 和构建产物。Desktop、Extension 和紧密耦合的共享包使用统一产品版本；首版自动更新暂不实施。
