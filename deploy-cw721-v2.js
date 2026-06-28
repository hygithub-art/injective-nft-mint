const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64 } = require('@cosmjs/encoding');
const axios = require('axios');
const fs = require('fs');
require('dotenv').config();

const NETWORKS = {
  testnet: {
    chainId: 'injective-888',
    rpcUrl: 'http://15.204.65.64:26657',
    prefix: 'inj',
    explorer: 'https://testnet.explorer.injective.network',
  },
};

async function createWallet(privateKeyHex, prefix) {
  const privateKey = fromHex(privateKeyHex);
  return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
}

async function getSequence(wallet, rpcUrl) {
  const accounts = await wallet.getAccounts();
  const address = accounts[0].address;
  
  const response = await axios.post(rpcUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'cosmos.auth.v1beta1.Query/Account',
    params: { address },
  }, { headers: { 'Content-Type': 'application/json' } });
  
  const accountData = response.data.result;
  const base64Data = accountData.account.value;
  const decoded = Buffer.from(base64Data, 'base64').toString('utf-8');
  const account = JSON.parse(decoded);
  
  return {
    accountNumber: parseInt(account.account_number),
    sequence: parseInt(account.sequence),
  };
}

async function getBalance(address, rpcUrl) {
  const response = await axios.post(rpcUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'cosmos.bank.v1beta1.Query/AllBalances',
    params: { address },
  }, { headers: { 'Content-Type': 'application/json' } });
  
  const balances = response.data.result.balances;
  const injBalance = balances.find(b => b.denom === 'inj') || { amount: '0' };
  return injBalance.amount;
}

async function broadcastTx(rpcUrl, txBytes) {
  const response = await axios.post(rpcUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'broadcast_tx_sync',
    params: {
      tx: toBase64(txBytes),
    },
  }, { headers: { 'Content-Type': 'application/json' } });
  
  return response.data.result;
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
  const balance = await getBalance(senderAddress, network.rpcUrl);
  console.log(`余额: ${balance} INJ`);

  const balanceNum = parseFloat(balance);
  if (balanceNum < 1000000000000000000) {
    console.log('\n⚠️  余额不足! 部署合约需要至少 1 INJ');
    console.log(`测试网水龙头: https://faucet.injective.network/`);
    console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试代币`);
    process.exit(1);
  }

  const seqInfo = await getSequence(wallet, network.rpcUrl);
  console.log(`账户序号: ${seqInfo.accountNumber}, 交易序号: ${seqInfo.sequence}`);

  const initMsgBase64 = toBase64(Buffer.from(JSON.stringify(initMsg)));
  
  const wasmMsg = {
    typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
    value: {
      sender: senderAddress,
      admin: '',
      code_id: '0',
      label: `CW721-${initMsg.name}-${Date.now()}`,
      msg: initMsgBase64,
      funds: [],
    },
  };

  const wasmStoreMsg = {
    typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
    value: {
      sender: senderAddress,
      wasm_byte_code: toBase64(wasmBytecode),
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
    msgs: [wasmStoreMsg],
    memo: `Deploy CW721: ${initMsg.name}`,
  };

  console.log('\n签名交易...');
  const signedTx = await wallet.sign(senderAddress, signDoc);
  
  console.log('\n广播交易...');
  const result = await broadcastTx(network.rpcUrl, signedTx.signedBytes);

  return result;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v2.js <私钥> <合约名称> <合约符号> [testnet]');
    console.error('示例: node deploy-cw721-v2.js "your-private-key" "My NFT" "MNFT" testnet');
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

  const initMsg = {
    name: contractName,
    symbol: contractSymbol,
    minter: senderAddress,
    token_uri_prefix: '',
  };

  console.log('\n部署合约...');
  const result = await deployContract(privateKeyHex, network, wasmBytecode, initMsg);

  console.log('\n交易结果:', JSON.stringify(result, null, 2));

  if (result.code === 0) {
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`交易哈希: ${result.hash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${result.hash}`);
  } else {
    console.log('\n=== ❌ 合约部署失败 ===');
    console.log(`错误码: ${result.code}`);
    console.log(`错误信息: ${result.raw_log}`);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});