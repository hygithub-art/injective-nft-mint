const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64 } = require('@cosmjs/encoding');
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

async function createWallet(privateKeyHex, prefix) {
  const privateKey = fromHex(privateKeyHex);
  return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
}

function rpcCall(rpcUrl, method, params) {
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  
  const cmd = `curl -X POST "${rpcUrl}" -H "Content-Type: application/json" -d '${payload}'`;
  const result = execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] });
  const parsed = JSON.parse(result);
  
  if (parsed.error) {
    throw new Error(`RPC Error: ${parsed.error.message}`);
  }
  
  return parsed.result;
}

function getBalance(address, rpcUrl) {
  try {
    const result = rpcCall(rpcUrl, 'cosmos.bank.v1beta1.Query/AllBalances', { address });
    if (result && result.balances) {
      const injBalance = result.balances.find(b => b.denom === 'inj') || { amount: '0' };
      return injBalance.amount;
    }
    return '0';
  } catch (e) {
    console.log('获取余额失败:', e.message);
    return '0';
  }
}

function getAccount(address, rpcUrl) {
  const result = rpcCall(rpcUrl, 'cosmos.auth.v1beta1.Query/Account', { address });
  const base64Data = result.account.value;
  const decoded = Buffer.from(base64Data, 'base64').toString('utf-8');
  const account = JSON.parse(decoded);
  return {
    accountNumber: parseInt(account.account_number),
    sequence: parseInt(account.sequence),
  };
}

function broadcastTx(rpcUrl, txBase64) {
  const result = rpcCall(rpcUrl, 'broadcast_tx_sync', { tx: txBase64 });
  return result;
}

async function deployContract(privateKeyHex, network, wasmBytecode, initMsg) {
  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

  console.log(`\n=== 部署信息 ===`);
  console.log(`网络: ${network.chainId}`);
  console.log(`部署者: ${senderAddress}`);
  console.log(`合约名称: ${initMsg.name}`);
  console.log(`合约符号: ${initMsg.symbol}`);

  console.log('\n获取账户信息...');
  const balance = getBalance(senderAddress, network.rpcUrl);
  console.log(`余额: ${balance} INJ`);

  const balanceNum = parseFloat(balance);
  if (balanceNum < 1000000000000000000) {
    console.log('\n⚠️  余额不足! 部署合约需要至少 1 INJ');
    console.log(`测试网水龙头: https://faucet.injective.network/`);
    console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试代币`);
    process.exit(1);
  }

  const seqInfo = getAccount(senderAddress, network.rpcUrl);
  console.log(`账户序号: ${seqInfo.accountNumber}, 交易序号: ${seqInfo.sequence}`);

  const wasmBase64 = toBase64(wasmBytecode);
  
  const storeMsg = {
    typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
    value: {
      sender: senderAddress,
      wasm_byte_code: wasmBase64,
    },
  };

  const signDoc = {
    chainId: network.chainId,
    accountNumber: seqInfo.accountNumber,
    sequence: seqInfo.sequence,
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    },
    msgs: [storeMsg],
    memo: `Deploy CW721: ${initMsg.name}`,
  };

  console.log('\n签名交易...');
  const signedTx = await wallet.sign(senderAddress, signDoc);
  const txBase64 = toBase64(signedTx.signedBytes);
  
  console.log('\n广播交易...');
  const result = broadcastTx(network.rpcUrl, txBase64);

  return result;
}

async function instantiateContract(privateKeyHex, network, codeId, initMsg) {
  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

  const seqInfo = getAccount(senderAddress, network.rpcUrl);
  
  const initMsgBase64 = toBase64(Buffer.from(JSON.stringify(initMsg)));
  
  const instantiateMsg = {
    typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
    value: {
      sender: senderAddress,
      admin: '',
      code_id: codeId.toString(),
      label: `CW721-${initMsg.name}-${Date.now()}`,
      msg: initMsgBase64,
      funds: [],
    },
  };

  const signDoc = {
    chainId: network.chainId,
    accountNumber: seqInfo.accountNumber,
    sequence: seqInfo.sequence + 1,
    fee: {
      amount: [{ denom: 'inj', amount: '200000000000000000' }],
      gas: '1000000',
    },
    msgs: [instantiateMsg],
    memo: `Instantiate CW721: ${initMsg.name}`,
  };

  const signedTx = await wallet.sign(senderAddress, signDoc);
  const txBase64 = toBase64(signedTx.signedBytes);
  
  return broadcastTx(network.rpcUrl, txBase64);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v3.js <私钥> <合约名称> <合约符号> [testnet]');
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
    console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试 INJ`);
  }

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  console.log('\n步骤 1: 存储合约代码...');
  const storeResult = await deployContract(privateKeyHex, network, wasmBytecode, { name: contractName, symbol: contractSymbol });

  console.log('\n存储结果:', JSON.stringify(storeResult, null, 2));

  if (storeResult.code !== 0) {
    console.log('\n=== ❌ 合约代码存储失败 ===');
    console.log(`错误信息: ${storeResult.raw_log}`);
    process.exit(1);
  }

  console.log('\n✅ 合约代码存储成功!');
  
  console.log('\n等待区块确认...');
  await new Promise(resolve => setTimeout(resolve, 5000));

  const codeId = 1;

  console.log('\n步骤 2: 实例化合约...');
  const initMsg = {
    name: contractName,
    symbol: contractSymbol,
    minter: senderAddress,
    token_uri_prefix: '',
  };

  const instantiateResult = await instantiateContract(privateKeyHex, network, codeId, initMsg);

  console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));

  if (instantiateResult.code === 0) {
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`交易哈希: ${instantiateResult.hash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${instantiateResult.hash}`);
    
    const output = {
      transactionHash: instantiateResult.hash,
      network: networkName,
      chainId: network.chainId,
      name: contractName,
      symbol: contractSymbol,
      minter: senderAddress,
    };
    fs.writeFileSync('contract-deployed.json', JSON.stringify(output, null, 2));
    console.log('\n结果已保存到 contract-deployed.json');
  } else {
    console.log('\n=== ❌ 合约实例化失败 ===');
    console.log(`错误信息: ${instantiateResult.raw_log}`);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});