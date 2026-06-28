## Injective 测试网部署 CW721 合约指南

### 问题分析

你的私钥在不同的库中产生了不同的地址：

| 库 | 地址 |
|---|---|
| Injective SDK | `inj15xthdya7yvcqp47ydzdu3uyn2sd7m7x5z3v6p4` |
| CosmJS | `inj15jde742x9p3luj6cn3q2gq7h5wxcdde94hx6vq` |

**好消息**: `inj15jde742x9p3luj6cn3q2gq7h5wxcdde94hx6vq` 是你在 Injective 测试网上通过 Keplr 钱包使用的地址，这个地址应该有测试网 INJ 代币。

**坏消息**: Injective SDK 生成的地址 `inj15xthdya7yvcqp47ydzdu3uyn2sd7m7x5z3v6p4` 没有代币。

### 解决方案

你有两个选择：

#### 方案 A: 使用 CosmJS 直接发送交易（推荐）

继续使用我们之前创建的脚本 `deploy-cw721-v3.js`，它使用 CosmJS 的 `DirectSecp256k1Wallet`，地址是 `inj15jde742x9p3luj6cn3q2gq7h5wxcdde94hx6vq`，这个地址有测试网代币。

#### 方案 B: 获取 Injective SDK 地址的代币

如果你坚持使用 Injective SDK，需要：
1. 在 Keplr 钱包中手动添加 Injective SDK 生成的地址 `inj15xthdya7yvcqp47ydzdu3uyn2sd7m7x5z3v6p4`
2. 从你当前的测试网钱包转账 INJ 到这个地址
3. 然后使用 Injective SDK 部署合约

### 推荐行动

请告诉我你想使用哪个方案？
- **方案 A**: 我会帮你修复并运行 `deploy-cw721-v3.js`
- **方案 B**: 我会帮你从 Keplr 转账并配置 Injective SDK