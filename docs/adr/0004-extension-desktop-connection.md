# Chrome Extension 通过本地配对服务连接 Desktop

Chrome Extension 通过仅监听 `127.0.0.1` 的 HTTP/WebSocket 服务与 Electron main process 通信。服务由 Desktop 内嵌启动，并随 Desktop 的完全退出而停止；首次连接必须完成用户可见的配对，获得专属于该 Extension 的凭据，之后的请求和事件流都要求认证。

CORS 或请求来源检查只能作为附加保护，不能代替配对凭据。服务不得允许普通网页或未配对的本机进程读取条目、修改保险库、获取解锁状态或触发迁移。选择该方式是为了让本地 Node.js 服务集中实现同步、版本校验和事件推送，也让 React UI 通过平台适配器接入，而不直接依赖 Chrome 或 Electron API。

考虑过的方案：Chrome Native Messaging；让 Extension 直接读取与 Desktop 相同的文件；让 Desktop 与 Extension 各自实现消息总线。

后果：Desktop 安装、服务端口发现、首次配对、凭据存储和撤销需要被视为产品的一部分。Native Messaging 不作为首版边界，因为它会增加浏览器宿主注册和平台安装逻辑；文件直读会绕过集中同步和锁定控制。
