# 跨客户端复用保险库功能而不伪造平台能力

Desktop 与 Chrome Extension 共享保险库业务页面和操作，包括创建、解锁、恢复、搜索、条目增删改、复制、设置、导入和导出。平台差异只保留在适配器层：Electron 使用原生文件对话框、preload IPC、`powerMonitor` 与菜单栏/托盘能力；Extension 使用 Chrome 文件 API、side panel、active tab、idle/alarm 和 Chrome 快捷键能力。

功能一致不等于浏览器壳层一致。Desktop 不读取浏览器当前标签页，也不接收 Extension 上报的浏览轨迹或 URL，因此它不提供自动“当前站点”筛选。Extension 保留该浏览器快捷功能。两端不共享同一个全局快捷键，Desktop 首版不注册 Chrome 当前使用的组合键。主题、用户名遮罩等客户端偏好不随保险库同步。

导入和导出共享一套条目文件规则与锁定回滚语义；文件选择只由平台适配器实现。空闲时长是共享保险库安全设置，但用户活动信号由客户端分别判断。Extension 必须展示 Desktop 连接状态、缓存时间和只读状态；Desktop 设置必须展示配对客户端及同步状态。

考虑过的方案：让 Desktop 监控浏览器当前标签页；把 Extension 的 active tab 信息发给 Desktop；Desktop 与 Extension 注册相同全局快捷键；每个应用复制一套页面。

后果：共享 UI 通过能力接口隐藏平台差异，而不是假定两者拥有相同系统权限。首版 UI 只承诺简体中文，不在本次重构中同时引入国际化框架。
