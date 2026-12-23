<p align="center">
  <img src="packages/assets/icons/icon128.png" alt="Stay Key" width="96" />
</p>

# Stay Key

[English](README.md) | 简体中文

Stay Key 是一个本地优先的 Chrome 密码库，运行在浏览器侧边栏中。站点账号和密码只保存在本机：没有账号体系，没有云同步，也没有遥测。

扩展界面目前为简体中文。

## 功能

- **侧边栏**——点击工具栏图标，或按 `Ctrl+Shift+Y`（macOS 为 `Command+Shift+Y`），在页面旁打开保险库。
- **当前站点**——列出与当前标签页匹配的条目，包括父域和子域。本站还没有条目时，可以直接新建并预填当前站点。
- **搜索**——按站点、账号或标签查找条目。
- **条目**——新建、编辑、删除条目，字段包括站点、账号、密码和标签。
- **导入与导出**——在扩展和 Desktop 的「设置 → 数据」中，将非空条目导出为明文 JSON，或将条目文件合并到保险库。Desktop 使用原生文件对话框。完全相同的条目会跳过，不会覆盖或删除已有条目。文件不含 PIN 码、恢复材料或保险库设置。
- **列表打码**——列表中的账号会部分打码，密码不会出现在列表里。
- **复制**——复制账号或密码。若剪贴板里仍是刚复制的内容，Stay Key 会在短暂延迟后清除它。可选 15、30 或 60 秒，默认 30 秒。
- **解锁**——6 位数字 PIN 码，或设置时自己编写的提示问题与答案。通过答案找回后需要设置新的 PIN 码。
- **失败冷却**——PIN 码或提示问题答案连续失败多次后，会暂停一段时间再试。
- **自动锁定**——空闲一段时间后自动锁定。可选 1 到 30 分钟，默认 2 分钟。系统锁屏会立即结束本次解锁。
- **主题**——浅色、深色或跟随系统。

首次启动时，Stay Key Desktop 会请你设置 6 位数字 PIN 码和提示问题，然后在本机创建加密保险库。新的 Chrome Extension 会连接 Desktop，不会创建第二份保险库；已有 Extension 保险库只会在你确认来源后迁移。

## 安全

保险库只保存在这台电脑上，并且经过加密。6 位数字 PIN 码很短，请把提示问题答案写成难以猜到的内容。Stay Key 不能防范本机上的恶意软件，也不能防范已经拿到解锁会话的人。清除剪贴板是尽力而为。项目尚未经过独立审计。卸载扩展会删除其中的数据。导出的条目文件是明文 JSON：锁定保险库不会加密这份文件，保存位置由你选择。

## 本地开发

环境要求：Node.js >=22.13.0、pnpm 12.15.0、Google Chrome 114 或更新版本。

```bash
pnpm install
pnpm dev
```

打开 `chrome://extensions`，开启**开发者模式**，点击**加载已解压的扩展程序**，选择 `apps/extension/dist/`。点击工具栏图标打开 Stay Key，或按 `Ctrl+Shift+Y`（macOS 为 `Command+Shift+Y`）。

```bash
pnpm build
```

生产构建输出到 `apps/extension/dist/`，压缩包输出到 `release/`。

`pnpm lint` 检查每个 workspace 包的 `src/` 和 `tests/`，`pnpm fmt` 格式化它们。`pnpm dev` 启动扩展开发服务。

## 尚未实现

- 浏览器自动填充
- 云端或跨设备同步
- 密码生成
- 简体中文之外的界面语言

## 贡献

在 [GitHub Issues](https://github.com/chunyangqiao/stay-key/issues) 报告问题或提出需求。提交前运行 `pnpm fmt` 和 `pnpm lint`。

## 许可证

MIT。见 [LICENSE](LICENSE)。
