const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64 } = require('@cosmjs/encoding');
const { CosmWasmClient } = require('@cosmjs/cosmwasm-stargate');
const { execSync } = require('child_process');
const fs = require('fs');
require('dotenv').config();

const NETWORKS = {
  testnet: {
    chainId: 'injective-888',
    rpcUrl: 'http://testnet.sentry.tm.injective.network:26657',
    prefix: 'inj',
    explorer: 'https://testnet.explorer.injective.network',
  },
};

function curlWithRetry(cmd, maxRetries = 5) {
  for (let i = 0; i < maxRetries; i++) {
    try {
      return execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 15000 });
    } catch (e) {
      console.log(`curl调用失败 (${i+1}/${maxRetries}): ${e.message}`);
      if (i < maxRetries - 1) {
        execSync('sleep 2');
      }
    }
  }
  throw new Error('curl调用失败，已达到最大重试次数');
}

function rpcCall(rpcUrl, method, params, maxRetries = 5) {
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  
  const cmd = `curl -X POST "${rpcUrl}" -H "Content-Type: application/json" -d '${payload}'`;
  const result = curlWithRetry(cmd, maxRetries);
  const parsed = JSON.parse(result);
  
  if (parsed.error) {
    throw new Error(`RPC Error: ${parsed.error.message}`);
  }
  
  return parsed.result;
}

async function createWallet(privateKeyHex, prefix) {
  const privateKey = fromHex(privateKeyHex);
  return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
}

function broadcastTx(rpcUrl, txBase64) {
  return rpcCall(rpcUrl, 'broadcast_tx_sync', { tx: txBase64 });
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v12.js <私钥> <合约名称> <合约符号> [testnet]');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];
  const networkName = args[3] || 'testnet';

  const network = NETWORKS[networkName];
  if (!network) {
    console.error(`未知网络: ${networkName}`);
    process.exit(1);
  }

  console.log(`\n=== 开始部署 CW721 合约 ===`);
  console.log(`网络: ${network.chainId}`);

  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  console.log(`钱包地址: ${senderAddress}`);

  if (networkName === 'testnet') {
    console.log(`\n💧 测试网水龙头: https://faucet.injective.network/`);
    console.log(`请确保地址 ${senderAddress} 有足够的测试 INJ`);
  }

  console.log('\n连接到 CosmWasmClient...');
  let client;
  try {
    client = await CosmWasmClient.connect(network.rpcUrl);
    console.log('✅ 连接成功!');
  } catch (e) {
    console.log('❌ CosmWasmClient连接失败:', e.message);
    console.log('将尝试直接使用curl广播交易');
  }

  console.log('\n获取账户信息...');
  let accountNumber = 0;
  let sequence = 0;
  
  if (client) {
    try {
      const account = await client.getAccount(senderAddress);
      if (account) {
        accountNumber = account.accountNumber;
        sequence = account.sequence;
        console.log(`账户序号: ${accountNumber}, 交易序号: ${sequence}`);
        
        const balance = await client.getBalance(senderAddress, 'inj');
        console.log(`余额: ${balance.amount} INJ`);
        
        const balanceNum = parseFloat(balance.amount);
        if (balanceNum < 1000000000000000000) {
          console.log('\n⚠️  余额不足! 部署合约需要至少 1 INJ');
          console.log(`测试网水龙头: https://faucet.injective.network/`);
          console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试代币`);
          process.exit(1);
        }
      } else {
        console.log('\n⚠️  账户不存在!');
        console.log(`请先访问水龙头获取测试代币: https://faucet.injective.network/`);
        process.exit(1);
      }
    } catch (e) {
      console.log('获取账户信息失败:', e.message);
      console.log('使用默认值 (可能会失败)');
    }
  }

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  if (!client) {
    console.log('\n无法连接到网络，无法部署合约');
    console.log('请检查网络连接或尝试其他RPC端点');
    process.exit(1);
  }

  const signingClient = await CosmWasmClient.connectWithSigner(network.rpcUrl, wallet);

  console.log('\n步骤 1: 存储合约代码...');
  
  const storeResult = await signingClient.storeCode(senderAddress, wasmBytecode, 'auto', 'Deploy CW721 Contract');
  
  console.log('\n存储结果:', JSON.stringify(storeResult, null, 2));
  
  if (!storeResult.code || storeResult.code !== 0) {
    console.log('\n=== ❌ 合约代码存储失败 ===');
    console.log(`错误信息: ${storeResult.rawLog || storeResult.raw_log}`);
    process.exit(1);
  }

  console.log('\n✅ 合约代码存储成功!');
  
  console.log('\n等待区块确认...');
  execSync('sleep 8');

  console.log('\n步骤 2: 实例化合约...');
  const initMsg = {
    name: contractName,
    symbol: contractSymbol,
    minter: senderAddress,
    token_uri_prefix: '',
  };

  const instantiateResult = await signingClient.instantiate(
    senderAddress,
    1,
    initMsg,
    `CW721-${contractName}-${Date.now()}`,
    'auto',
    { memo: `Instantiate CW721: ${contractName}` }
  );

  console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));

  if (instantiateResult.code === 0) {
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`交易哈希: ${instantiateResult.transactionHash || instantiateResult.hash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${instantiateResult.transactionHash || instantiateResult.hash}`);
    
    console.log('\n等待获取合约地址...');
    execSync('sleep 5');
    
    try {
      const txResult = rpcCall(network.rpcUrl, 'tx', { hash: instantiateResult.transactionHash || instantiateResult.hash, prove: false });
      
      if (txResult && txResult.tx_result && txResult.tx_result.log) {
        const log = txResult.tx_result.log;
        const match = log.match(/"contract_address":"([^"]+)"/);
        if (match) {
          const contractAddress = match[1];
          console.log(`合约地址: ${contractAddress}`);
          
          const output = {
            contractAddress,
            transactionHash: instantiateResult.transactionHash || instantiateResult.hash,
            network: networkName,
            chainId: network.chainId,
            name: contractName,
            symbol: contractSymbol,
            minter: senderAddress,
          };
          fs.writeFileSync('contract-deployed.json', JSON.stringify(output, null, 2));
          console.log('\n结果已保存到 contract-deployed.json');
          
          console.log('\n=== ⚠️ 重要提示 ===');
          console.log(`请保存合约地址: ${contractAddress}`);
          console.log(`你现在可以使用此合约地址进行 NFT 铸造`);
        } else {
          console.log('\n⚠️  无法从交易日志中提取合约地址');
          console.log('请在浏览器中查看交易详情获取合约地址');
        }
      }
    } catch (e) {
      console.log('\n⚠️  查询交易详情失败');
      console.log(`请在浏览器中查看交易详情: ${network.explorer}/transaction/${instantiateResult.transactionHash || instantiateResult.hash}`);
    }
  } else {
    console.log('\n=== ❌ 合约实例化失败 ===');
    console.log(`错误信息: ${instantiateResult.rawLog || instantiateResult.raw_log}`);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});