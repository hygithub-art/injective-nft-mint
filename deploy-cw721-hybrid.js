const { MsgBroadcasterWithPk, MsgStoreCode, MsgInstantiateContract } = require('@injectivelabs/sdk-ts');
const { Network } = require('@injectivelabs/networks');
const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex } = require('@cosmjs/encoding');
const { execSync } = require('child_process');
const fs = require('fs');
require('dotenv').config();

const NETWORKS = {
  testnet: {
    chainId: 'injective-888',
    rpcUrl: 'http://testnet.tm.injective.network:26657',
    restUrl: 'https://testnet-api.injective.network',
    prefix: 'inj',
    explorer: 'https://testnet.explorer.injective.network',
  },
};

async function createQueryClient(rpcUrl) {
  const httpClient = new HttpBatchClient(rpcUrl, { batchSize: 1 });
  const queryClient = new QueryClient(httpClient);
  return createProtobufRpcClient(queryClient);
}

function curlRpc(url, method, params) {
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  
  const cmd = `curl -s -X POST "${url}" -H "Content-Type: application/json" -d '${payload}'`;
  const result = execSync(cmd, { encoding: 'utf-8', timeout: 15000 });
  return JSON.parse(result);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-hybrid.js <私钥> <合约名称> <合约符号>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];

  const network = NETWORKS['testnet'];

  console.log(`\n=== 开始部署 CW721 合约 ===`);
  console.log(`网络: ${network.chainId}`);

  const privateKey = fromHex(privateKeyHex);
  
  const wallet = await DirectSecp256k1Wallet.fromKey(privateKey, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  console.log(`钱包地址 (CosmJS): ${senderAddress}`);

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  console.log('\n检查账户信息...');
  
  try {
    const broadcaster = new MsgBroadcasterWithPk({
      network: Network.Testnet,
      privateKey: privateKey,
    });
    
    const sdkAddress = broadcaster.getAddressFromPrivateKey();
    console.log(`SDK 生成的地址: ${sdkAddress}`);
    console.log(`地址匹配? ${sdkAddress === senderAddress ? '✅ 是' : '❌ 否'}`);
    
    if (sdkAddress !== senderAddress) {
      console.log('\n⚠️  地址不匹配！');
      console.log(`你的 Keplr 钱包地址是: ${senderAddress}`);
      console.log(`SDK 生成的地址是: ${sdkAddress}`);
      console.log('\n请选择以下方案之一：');
      console.log('方案 A: 从你的钱包地址转账一些 INJ 到 SDK 地址');
      console.log('方案 B: 在 Keplr 中添加 SDK 地址并转入资金');
      process.exit(1);
    }
    
  } catch (e) {
    console.log('SDK 地址检查失败:', e.message);
  }

  console.log('\n步骤 1: 存储合约代码...');
  
  try {
    const storeMsg = MsgStoreCode.fromJSON({
      sender: senderAddress,
      wasmByteCode: wasmBytecode.toString('base64'),
    });

    console.log('MsgStoreCode 创建成功');
    
    console.log('广播交易...');
    const broadcaster = new MsgBroadcasterWithPk({
      network: Network.Testnet,
      privateKey: privateKey,
    });
    
    const storeTx = await broadcaster.broadcast({
      msgs: [storeMsg],
      memo: 'Deploy CW721 Contract',
    });
    
    console.log('\n存储交易结果:', JSON.stringify(storeTx, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (storeTx.code !== 0) {
      console.log('\n=== ❌ 合约代码存储失败 ===');
      console.log(`错误日志: ${storeTx.rawLog}`);
      process.exit(1);
    }
    
    console.log('\n✅ 合约代码存储成功!');
    console.log(`交易哈希: ${storeTx.hash}`);
    
    const log = storeTx.log || '';
    const codeIdMatch = log.match(/"code_id":"([^"]+)"/);
    let codeId = 1;
    if (codeIdMatch) {
      codeId = parseInt(codeIdMatch[1]);
    }
    console.log(`代码 ID: ${codeId}`);
    
    console.log('\n步骤 2: 实例化合约...');
    const initMsg = {
      name: contractName,
      symbol: contractSymbol,
      minter: senderAddress,
      token_uri_prefix: '',
    };
    
    const instantiateMsg = MsgInstantiateContract.fromJSON({
      sender: senderAddress,
      admin: '',
      codeId: codeId,
      label: `CW721-${contractName}-${Date.now()}`,
      msg: Buffer.from(JSON.stringify(initMsg)).toString('base64'),
      funds: [],
    });

    console.log('MsgInstantiateContract 创建成功');
    
    console.log('广播实例化交易...');
    const instantiateTx = await broadcaster.broadcast({
      msgs: [instantiateMsg],
      memo: `Instantiate CW721: ${contractName}`,
    });
    
    console.log('\n实例化交易结果:', JSON.stringify(instantiateTx, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (instantiateTx.code === 0) {
      console.log('\n=== ✅ 合约部署成功! ===');
      console.log(`交易哈希: ${instantiateTx.hash}`);
      
      const instantiateLog = instantiateTx.log || '';
      const match = instantiateLog.match(/"contract_address":"([^"]+)"/);
      if (match) {
        const contractAddress = match[1];
        console.log(`合约地址: ${contractAddress}`);
        
        const output = {
          contractAddress,
          transactionHash: instantiateTx.hash,
          codeId: codeId,
          network: 'testnet',
          chainId: 'injective-888',
          name: contractName,
          symbol: contractSymbol,
          minter: senderAddress,
        };
        fs.writeFileSync('contract-deployed.json', JSON.stringify(output, null, 2));
        console.log('\n结果已保存到 contract-deployed.json');
        
        console.log('\n=== ⚠️ 重要提示 ===');
        console.log(`请保存合约地址: ${contractAddress}`);
        console.log(`请保存代码 ID: ${codeId}`);
        console.log(`查看交易: ${network.explorer}/transaction/${instantiateTx.hash}`);
        console.log(`你现在可以使用此合约地址进行 NFT 铸造`);
      } else {
        console.log('\n⚠️  无法从交易日志中提取合约地址');
        console.log('请在浏览器中查看交易详情获取合约地址');
      }
    } else {
      console.log('\n=== ❌ 合约实例化失败 ===');
      console.log(`错误日志: ${instantiateTx.rawLog}`);
      process.exit(1);
    }
  } catch (e) {
    console.error('\n错误:', e.message);
    console.error(e.stack);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});