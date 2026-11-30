# 同步信封与解锁会话分别演化

当前 `PersistedVault v1` 不因桌面端同步需求而改变；它被包裹在独立的 `SyncEnvelope v1` 中。信封至少保存同步修订号、认证修订号、协议版本和完整保险库对象，使 Node 服务可以执行结构校验、比较并交换与原子版本提交。保险库格式、同步协议格式和产品版本保持独立。

协议边界对未知语义一律拒绝，不猜测其含义。`SyncEnvelope v1` 顶层使用严格校验，未知信封字段返回 `invalid-envelope` 的 `unknown-field`；包裹的 `PersistedVault` 在协议边界执行深度严格校验，同一保险库格式版本下的未知字段同样返回 `unknown-field`，即使 `core` 的磁盘读取仍保持宽松。未知 `protocolVersion` 返回 `protocol-incompatible`，并携带支持版本与收到的版本；未知 `vault.version` 返回 `vault-version-incompatible`，提示客户端升级而不是把数据当作损坏；缺失、非整数或小于 1 的版本仍属于 `invalid-envelope`。

PIN 码或恢复材料变更会提升认证修订号。其他客户端收到该变化后立即清除自身解锁会话，并要求使用新 PIN 码重新解锁。Desktop 解锁后的数据加密密钥只保存在进程内存；Chrome Extension 解锁后的密钥只保存在 `chrome.storage.session`，不得进入本地持久缓存、日志或偏好文件。

`core` 的 `createVaultSession` 通过注入的会话存储和时钟管理恢复、活动时限和锁定。Chrome Extension 的适配器仅在 `chrome.storage.session` 保存 DEK 和活动时间（解锁时间、最后活动时间）。解锁时间用于区分延迟的锁定通知；侧栏与后台串行化会话访问，保险库操作在执行前重新检查会话是否有效。失败次数和冷却期限继续由 `createVaultService` 写入原有的保险库字段，不属于解锁会话。

Desktop 使用 Electron safeStorage/系统凭据存储保护每个配对客户端的服务凭据；在平台凭据存储不可用时，配对必须失败，不得回退成普通明文文件。撤销配对能让服务拒绝后续请求，但无法保证改写当前离线客户端的缓存；Extension 下次连接时会删除已撤销凭据与缓存。保险库整体重置也发送清理事件，使客户端清除缓存和解锁会话。

考虑过的方案：把同步修订号加入加密保险库 schema；让服务直接比较密文变化来判断认证材料变更；为 Desktop 持久化 DEK；以普通文件保存配对凭据。

后果：服务可以看见信封、版本、保险库设置和恢复问题等非秘密元数据，但绝不应获得 PIN、恢复答案、DEK、条目或密码明文。客户端会话失效是显式协议行为，不依赖服务推断密码学元数据的变化。
