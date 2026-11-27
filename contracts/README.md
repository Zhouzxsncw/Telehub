# TeleHub 契约

浏览器与平台服务器 A 的 v2 消息和资源类型统一定义在 [`lib/contract/types.ts`](../lib/contract/types.ts)，错误码定义在 [`lib/contract/codes.ts`](../lib/contract/codes.ts)。

新增或修改消息时先更新类型，再同步 `docs/backend-contract.md` 与 mock 实现。所有消息使用 `Envelope`，控制面只允许浏览器连接 A。
