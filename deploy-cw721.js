const { DirectSecp256k1HdWallet, DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { SigningStargateClient } = require('@cosmjs/stargate');
const { fromHex } = require('@cosmjs/encoding');
const axios = require('axios');
const fs = require('fs');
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

async function createWallet(keyOrMnemonic, prefix) {
  if (keyOrMnemonic.split(' ').length === 12 || keyOrMnemonic.split(' ').length === 24) {
    return DirectSecp256k1HdWallet.fromMnemonic(keyOrMnemonic, { prefix });
  } else {
    const privateKey = fromHex(keyOrMnemonic);
    return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
  }
}

async function downloadWasmBytecode() {
  const wasmFilePath = 'cw721-base.wasm';
  
  if (fs.existsSync(wasmFilePath)) {
    console.log('CW721 wasm 文件已存在');
    return fs.readFileSync(wasmFilePath);
  }

  console.log('\n⚠️  无法自动下载 CW721 合约字节码');
  console.log('请手动下载以下文件并放在项目目录中:');
  console.log('https://github.com/CosmWasm/cw-nfts/releases/download/v0.16.0/cw721_base.wasm');
  console.log('或');
  console.log('https://raw.githubusercontent.com/CosmWasm/cw-nfts/main/contracts/cw721-base/target/wasm32-unknown-unknown/release/cw721_base.wasm');
  console.log('\n下载后请将文件命名为: cw721-base.wasm');
  
  process.exit(1);
}

async function deployContract(wallet, network, wasmBytecode, initMsg) {
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

  console.log(`\n=== 部署信息 ===`);
  console.log(`网络: ${network.chainId}`);
  console.log(`部署者: ${senderAddress}`);
  console.log(`合约名称: ${initMsg.name}`);
  console.log(`合约符号: ${initMsg.symbol}`);

  const client = await SigningStargateClient.connectWithSigner(network.rpcUrl, wallet);

  const balance = await client.getBalance(senderAddress, 'inj');
  console.log(`\n余额: ${balance.amount} INJ`);

  const balanceNum = parseFloat(balance.amount);
  if (balanceNum < 1000000000000000000) {
    console.log('\n⚠️  余额不足! 部署合约需要至少 1 INJ');
    console.log(`测试网水龙头: https://faucet.injective.network/`);
    console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试代币`);
    process.exit(1);
  }

  console.log('\n正在部署 CW721 合约...');

  const broadcastResult = await client.deploy(
    senderAddress,
    wasmBytecode,
    initMsg,
    'auto',
    `Deploy CW721: ${initMsg.name}`
  );

  return broadcastResult;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721.js <私钥/助记词> <合约名称> <合约符号> [testnet/mainnet]');
    console.error('示例: node deploy-cw721.js "your-private-key" "My NFT" "MNFT" testnet');
    process.exit(1);
  }

  const keyOrMnemonic = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];
  const networkName = args[3] || 'testnet';

  const network = NETWORKS[networkName];
  if (!network) {
    console.error(`未知网络: ${networkName}，可选值: testnet, mainnet`);
    process.exit(1);
  }

  console.log(`\n=== 开始部署 CW721 合约 ===`);
  console.log(`网络: ${network.chainId}`);

  console.log('\n步骤 1: 创建钱包...');
  const wallet = await createWallet(keyOrMnemonic, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  console.log(`钱包地址: ${senderAddress}`);

  if (networkName === 'testnet') {
    console.log(`\n💧 测试网水龙头: https://faucet.injective.network/`);
    console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试 INJ`);
  }

  console.log('\n步骤 2: 加载 CW721 合约字节码...');
  const wasmBytecode = await downloadWasmBytecode();
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  console.log('\n步骤 3: 准备初始化参数...');
  const initMsg = {
    name: contractName,
    symbol: contractSymbol,
    minter: senderAddress,
    token_uri_prefix: '',
  };

  console.log('\n步骤 4: 部署合约...');
  const result = await deployContract(wallet, network, wasmBytecode, initMsg);

  if (result.code === 0) {
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`合约地址: ${result.contractAddress}`);
    console.log(`交易哈希: ${result.transactionHash}`);
    console.log(`区块高度: ${result.height}`);
    
    console.log(`查看交易: ${network.explorer}/transaction/${result.transactionHash}`);
    console.log(`查看合约: ${network.explorer}/contract/${result.contractAddress}`);

    const output = {
      contractAddress: result.contractAddress,
      transactionHash: result.transactionHash,
      network: networkName,
      chainId: network.chainId,
      name: contractName,
      symbol: contractSymbol,
      minter: senderAddress,
    };
    fs.writeFileSync('contract-deployed.json', JSON.stringify(output, null, 2));
    console.log('\n结果已保存到 contract-deployed.json');
    
    console.log('\n=== ⚠️ 重要提示 ===');
    console.log(`请保存合约地址: ${result.contractAddress}`);
    console.log(`你现在可以使用此合约地址进行 NFT 铸造`);
    console.log(`示例: node mint-image.js ./image.png "My NFT" "your-key" "${result.contractAddress}" "" "1" "desc" ${networkName}`);
  } else {
    console.log('\n=== ❌ 合约部署失败 ===');
    console.log(`错误码: ${result.code}`);
    console.log(`错误日志: ${result.rawLog}`);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  process.exit(1);
});