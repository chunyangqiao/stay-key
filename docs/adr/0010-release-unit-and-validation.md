# Desktop 与 Extension 作为一个产品版本发布

Desktop、Chrome Extension 和紧密耦合的共享包使用 Changesets 管理的统一产品版本，workspace 共享包保持私有且不发布 npm。内部可先完成等行为的 monorepo 迁移，再加入同步服务与 Desktop，首个公开版本则必须同时提供完整的 Desktop、迁移后的 Extension 和双方可用的协议，不公开半切换版本。

发布仍由 `main` 分支触发并建立一次 GitHub Release，首个公开版本包含 Extension ZIP、已签名并公证的 macOS DMG/ZIP。Windows x64 Squirrel 产物暂缓到后续 issue，不属于首发 Release；现有 Windows 打包代码可以保留，但不得阻塞或进入正式发布。缺少签名凭据时只能生成 unsigned 本地产物，不能进入正式 Release。Electron 首版不实现自动更新，Chrome Web Store 自动发布也不在范围内。

Monorepo 先使用 pnpm workspace、递归脚本和 package filters，不引入 Turborepo 或 Nx。核心里程碑必须通过共享 Core 单元测试、同步服务/协议集成测试、v1 迁移测试、两端构建、类型检查和 lint；GUI 端到端自动化暂不作为本次重构的硬门槛。

考虑过的方案：分别为两个客户端独立发版；公开共享包；同时引入任务编排器；先发布需要 Desktop 但没有完整迁移的 Extension；发布 unsigned Desktop。

后果：GitHub Release 是跨客户端兼容性锚点。重构完成标准是两端均可从零创建或恢复保险库、旧 Extension v1 可经确认迁移、加密快照具备版本同步和离线只读行为、PIN/恢复/锁定正确、配对与协议满足安全边界，并且两端能通过真实构建与发布链路。
