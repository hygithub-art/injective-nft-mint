# Injective NFT Mint

在 Injective 链上部署 CW721 合约并铸造 NFT 的工具脚本集合。

## 功能

- ✅ 部署 CW721 NFT 合约到 Injective 测试网
- ✅ 铸造基础 NFT
- ✅ 铸造带图片元数据的 NFT
- ✅ 支持本地图片直接编码为 NFT
- ✅ 支持 IPFS 上传（需配置 API 密钥）

## 前置要求

- Node.js >= 16.x
- npm 或 yarn
- Injective 测试网账户（需有 INJ 代币）

## 安装依赖

```bash
npm install
```

## 配置环境变量

复制 `.env.example` 为 `.env` 并配置：

```bash
cp .env.example .env
```

编辑 `.env` 文件：

```env
REST_URL=https://injective-testnet-api.polkachu.com
CONTRACT_ADDRESS=

PINATA_API_KEY=
PINATA_API_SECRET=
WEB3_STORAGE_TOKEN=
NFT_STORAGE_API_KEY=
```

## 脚本说明

### 合约部署

#### 1. 存储合约代码

```bash
node deploy-cw721-v16.js <私钥> <wasm文件路径>
```

#### 2. 实例化合约

```bash
node instantiate-cw721.js <私钥> <codeId> <合约名称> <合约符号>
```

### NFT 铸造

#### 1. 基础铸造

```bash
node mint-nft.js <私钥> <合约地址> <tokenId> [tokenUri] [owner]
```

#### 2. 带图片 URL 的铸造

```bash
node mint-with-ipfs.js <私钥> <合约地址> <tokenId> <imageUrl> [nftName] [description]
```

#### 3. 本地图片直接铸造

```bash
node mint-local-image.js <图片路径> <NFT名称> <私钥> [合约地址] [描述]
```

#### 4. IPFS 上传 + 铸造（需配置 API 密钥）

```bash
node mint-image-nft.js <图片路径> <NFT名称> <私钥> [合约地址] [描述]
```

### IPFS 上传

```bash
node upload-to-ipfs.js <图片路径> <NFT名称> [NFT描述]
```

## 获取测试网 INJ

1. 访问 [Injective 测试网水龙头](https://testnet.faucet.injective.network/)
2. 输入您的钱包地址
3. 每次可获得 1-2 INJ

## 测试网信息

- **Chain ID**: injective-888
- **RPC**: https://testnet.sentry.tm.injective.network:443
- **LCD**: https://testnet.sentry.lcd.injective.network:443
- **Explorer**: https://testnet.explorer.injective.network/

## 注意事项

⚠️ **安全警告**：
- 私钥永远不要提交到代码仓库
- API 密钥永远不要提交到代码仓库
- `.env` 文件已被 `.gitignore` 排除
- 测试网私钥可随意使用，但主网私钥请妥善保管

## 项目结构

```
.
├── deploy-cw721-v16.js      # 合约代码存储脚本
├── instantiate-cw721.js     # 合约实例化脚本
├── mint-nft.js              # 基础 NFT 铸造脚本
├── mint-with-ipfs.js        # 带图片 URL 的铸造脚本
├── mint-local-image.js      # 本地图片直接铸造脚本
├── mint-image-nft.js        # IPFS 上传 + 铸造脚本
├── upload-to-ipfs.js        # IPFS 上传工具
├── mint-image.js            # 备选铸造脚本
├── .env.example             # 环境变量模板
├── .gitignore               # Git 忽略文件
└── package.json             # 依赖配置
```

## License

MIT