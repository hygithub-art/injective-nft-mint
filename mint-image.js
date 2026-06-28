const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { DirectSecp256k1HdWallet, DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { SigningStargateClient } = require('@cosmjs/stargate');
const { fromHex } = require('@cosmjs/encoding');
require('dotenv').config();

const NETWORKS = {
  testnet: {
    chainId: 'injective-888',
    rpcUrl: 'http://testnet.sentry.tm.injective.network:26657',
    prefix: 'inj',
    explorer: 'https://testnet.explorer.injective.network',
  },
  mainnet: {
    chainId: 'injective-1',
    rpcUrl: 'https://k8s.mainnet.injective.network:443',
    prefix: 'inj',
    explorer: 'https://explorer.injective.network',
  },
};

async function uploadToIPFS(filePath) {
  const apiKey = process.env.NFT_STORAGE_API_KEY;
  
  if (!apiKey) {
    throw new Error('NFT_STORAGE_API_KEY 未在 .env 文件中设置，请配置后重试');
  }

  const fileData = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  
  const formData = new (require('form-data'))();
  formData.append('file', fileData, { filename: fileName });

  const response = await axios.post('https://api.nft.storage/upload', formData, {
    headers: {
      ...formData.getHeaders(),
      Authorization: `Bearer ${apiKey}`,
    },
  });

  return response.data.value.cid;
}

async function uploadMetadataToIPFS(metadata) {
  const apiKey = process.env.NFT_STORAGE_API_KEY;
  
  if (!apiKey) {
    throw new Error('NFT_STORAGE_API_KEY 未在 .env 文件中设置，请配置后重试');
  }

  const jsonString = JSON.stringify(metadata);
  const buffer = Buffer.from(jsonString);
  
  const formData = new (require('form-data'))();
  formData.append('file', buffer, { filename: 'metadata.json' });

  const response = await axios.post('https://api.nft.storage/upload', formData, {
    headers: {
      ...formData.getHeaders(),
      Authorization: `Bearer ${apiKey}`,
    },
  });

  return response.data.value.cid;
}

async function createWallet(keyOrMnemonic, prefix) {
  if (keyOrMnemonic.split(' ').length === 12 || keyOrMnemonic.split(' ').length === 24) {
    return DirectSecp256k1HdWallet.fromMnemonic(keyOrMnemonic, { prefix });
  } else {
    const privateKey = fromHex(keyOrMnemonic);
    return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
  }
}

async function mintNFT(wallet, network, contractAddress, recipientAddress, tokenId, tokenUri) {
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

  console.log(`\n=== 交易信息 ===`);
  console.log(`网络: ${network.chainId}`);
  console.log(`发送者: ${senderAddress}`);
  console.log(`接收者: ${recipientAddress}`);
  console.log(`合约: ${contractAddress}`);
  console.log(`Token ID: ${tokenId}`);
  console.log(`Token URI: ${tokenUri}`);

  const client = await SigningStargateClient.connectWithSigner(network.rpcUrl, wallet);

  const balance = await client.getBalance(senderAddress, 'inj');
  console.log(`\n余额: ${balance.amount} INJ`);

  const executeMsg = {
    mint: {
      token_id: tokenId,
      owner: recipientAddress,
      token_uri: tokenUri,
    },
  };

  console.log('\n正在广播交易...');

  const broadcastResult = await client.execute(
    senderAddress,
    contractAddress,
    executeMsg,
    'auto',
    'Minting NFT',
    []
  );

  return broadcastResult;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node mint-image.js <图片路径> <NFT名称> <私钥/助记词>');
    console.error('可选参数: <合约地址> <接收者地址> <Token ID> <描述> [testnet/mainnet]');
    console.error('示例: node mint-image.js ./image.png "My NFT" "key" "inj1xxx" "" "1" "desc" testnet');
    process.exit(1);
  }

  const imagePath = args[0];
  const nftName = args[1];
  const keyOrMnemonic = args[2];
  const contractAddress = args[3] || process.env.CW721_CONTRACT_ADDRESS;
  const recipientAddress = args[4];
  const tokenId = args[5] || Date.now().toString();
  const description = args[6] || 'A unique NFT minted on Injective';
  const networkName = args[7] || 'testnet';

  const network = NETWORKS[networkName];
  if (!network) {
    console.error(`未知网络: ${networkName}，可选值: testnet, mainnet`);
    process.exit(1);
  }

  if (!contractAddress) {
    console.error('请提供合约地址或在 .env 文件中设置 CW721_CONTRACT_ADDRESS');
    process.exit(1);
  }

  if (!fs.existsSync(imagePath)) {
    console.error(`图片不存在: ${imagePath}`);
    process.exit(1);
  }

  console.log(`\n=== 开始铸造 NFT ===`);
  console.log(`网络: ${network.chainId}`);

  console.log('\n步骤 1: 上传图片到 IPFS ===');
  const imageCid = await uploadToIPFS(imagePath);
  const imageUrl = `ipfs://${imageCid}`;
  console.log(`图片上传成功! CID: ${imageCid}`);
  console.log(`图片 URL: ${imageUrl}`);

  console.log('\n步骤 2: 上传元数据到 IPFS ===');
  const metadata = {
    name: nftName,
    description: description,
    image: imageUrl,
    attributes: [],
  };
  const metadataCid = await uploadMetadataToIPFS(metadata);
  const metadataUrl = `ipfs://${metadataCid}`;
  console.log(`元数据上传成功! CID: ${metadataCid}`);
  console.log(`元数据 URL: ${metadataUrl}`);

  console.log('\n步骤 3: 创建钱包 ===');
  const wallet = await createWallet(keyOrMnemonic, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  console.log(`钱包地址: ${senderAddress}`);

  const finalRecipient = recipientAddress || senderAddress;

  console.log('\n步骤 4: 铸造 NFT ===');
  const result = await mintNFT(wallet, network, contractAddress, finalRecipient, tokenId, metadataUrl);

  if (result.code === 0) {
    console.log('\n=== ✅ NFT 铸造成功! ===');
    console.log(`交易哈希: ${result.transactionHash}`);
    console.log(`区块高度: ${result.height}`);
    console.log(`查看交易: ${network.explorer}/transaction/${result.transactionHash}`);
    console.log(`查看 NFT: ${network.explorer}/nft/${contractAddress}/${tokenId}`);

    const output = {
      transactionHash: result.transactionHash,
      contractAddress,
      tokenId,
      imageUrl,
      metadataUrl,
      recipient: finalRecipient,
      network: networkName,
    };
    fs.writeFileSync('mint-result.json', JSON.stringify(output, null, 2));
    console.log('\n结果已保存到 mint-result.json');
  } else {
    console.log('\n=== ❌ NFT 铸造失败 ===');
    console.log(`错误码: ${result.code}`);
    console.log(`错误日志: ${result.rawLog}`);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  process.exit(1);
});