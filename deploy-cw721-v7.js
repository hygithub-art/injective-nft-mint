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

function curlRpc(rpcUrl, method, params) {
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  
  const cmd = `curl -X POST "${rpcUrl}" -H "Content-Type: application/json" -d '${payload}'`;
  const result = execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 15000 });
  const parsed = JSON.parse(result);
  
  if (parsed.error) {
    throw new Error(`RPC Error: ${parsed.error.message}`);
  }
  
  return parsed.result;
}

function queryAccount(rpcUrl, address) {
  const queryData = Buffer.from(JSON.stringify({ address })).toString('base64');
  const queryHex = Buffer.from(queryData).toString('hex');
  
  const result = curlRpc(rpcUrl, 'abci_query', {
    path: '/cosmos.auth.v1beta1.Query/Account',
    data: queryHex,
  });
  
  if (result.response && result.response.value) {
    const valueBase64 = result.response.value;
    const decoded = Buffer.from(valueBase64, 'base64').toString('utf-8');
    const account = JSON.parse(decoded);
    return {
      accountNumber: parseInt(account.account_number),
      sequence: parseInt(account.sequence),
    };
  }
  
  throw new Error('无法获取账户信息');
}

function queryBalance(rpcUrl, address) {
  const queryData = Buffer.from(JSON.stringify({ address })).toString('base64');
  const queryHex = Buffer.from(queryData).toString('hex');
  
  try {
    const result = curlRpc(rpcUrl, 'abci_query', {
      path: '/cosmos.bank.v1beta1.Query/AllBalances',
      data: queryHex,
    });
    
    if (result.response && result.response.value) {
      const valueBase64 = result.response.value;
      const decoded = Buffer.from(valueBase64, 'base64').toString('utf-8');
      const balance = JSON.parse(decoded);
      if (balance.balances) {
        const injBalance = balance.balances.find(b => b.denom === 'inj') || { amount: '0' };
        return injBalance.amount;
      }
    }
  } catch (e) {
    console.log('abci_query查询余额失败:', e.message);
  }
  
  return '0';
}

function broadcastTx(rpcUrl, txBase64) {
  return curlRpc(rpcUrl, 'broadcast_tx_sync', { tx: txBase64 });
}

async function deployContract(privateKeyHex, network) {
  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

  console.log('\n查询账户信息...');
  
  let accountInfo;
  try {
    accountInfo = queryAccount(network.rpcUrl, senderAddress);
    console.log(`账户序号: ${accountInfo.accountNumber}, 交易序号: ${accountInfo.sequence}`);
  } catch (e) {
    console.log('查询账户失败:', e.message);
    console.log('\n⚠️  可能账户尚未创建或RPC端点不支持此查询');
    console.log(`请先访问水龙头创建账户: https://faucet.injective.network/`);
    process.exit(1);
  }

  const balance = queryBalance(network.rpcUrl, senderAddress);
  console.log(`余额: ${balance} INJ`);

  const balanceNum = parseFloat(balance);
  if (balanceNum < 1000000000000000000) {
    console.log('\n⚠️  余额不足! 部署合约需要至少 1 INJ');
    console.log(`测试网水龙头: https://faucet.injective.network/`);
    console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试代币`);
    process.exit(1);
  }

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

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
    accountNumber: accountInfo.accountNumber,
    sequence: accountInfo.sequence,
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    },
    msgs: [storeMsg],
    memo: 'Deploy CW721 Contract',
  };

  console.log('\n签名交易...');
  const signedTx = await wallet.sign(senderAddress, signDoc);
  const txBase64 = toBase64(signedTx.signedBytes);
  
  console.log('\n广播交易...');
  const result = broadcastTx(network.rpcUrl, txBase64);

  return { result, accountNumber: accountInfo.accountNumber, sequence: accountInfo.sequence };
}

async function instantiateContract(privateKeyHex, network, codeId, initMsg, accountNumber, sequence) {
  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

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
    accountNumber,
    sequence: sequence + 1,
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

function queryCodeCount(rpcUrl) {
  try {
    const queryData = Buffer.from(JSON.stringify({})).toString('base64');
    const queryHex = Buffer.from(queryData).toString('hex');
    
    const result = curlRpc(rpcUrl, 'abci_query', {
      path: '/cosmwasm.wasm.v1.Query/Codes',
      data: queryHex,
    });
    
    if (result.response && result.response.value) {
      const valueBase64 = result.response.value;
      const decoded = Buffer.from(valueBase64, 'base64').toString('utf-8');
      const codes = JSON.parse(decoded);
      if (codes.codes && codes.codes.length > 0) {
        const ids = codes.codes.map(c => parseInt(c.code_id));
        return Math.max(...ids);
      }
    }
  } catch (e) {
    console.log('查询代码数量失败:', e.message);
  }
  return 1;
}

function queryTx(rpcUrl, txHash) {
  try {
    const result = curlRpc(rpcUrl, 'tx', { hash: txHash, prove: false });
    return result;
  } catch (e) {
    console.log('查询交易失败:', e.message);
    return null;
  }
}

function extractContractAddress(txResult) {
  if (!txResult || !txResult.tx_result || !txResult.tx_result.log) {
    return null;
  }
  
  const log = txResult.tx_result.log;
  const match = log.match(/"contract_address":"([^"]+)"/);
  if (match) {
    return match[1];
  }
  
  return null;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v7.js <私钥> <合约名称> <合约符号> [testnet]');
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

  console.log('\n步骤 1: 存储合约代码...');
  const { result: storeResult, accountNumber, sequence } = await deployContract(privateKeyHex, network);

  console.log('\n存储结果:', JSON.stringify(storeResult, null, 2));

  if (storeResult.code !== 0) {
    console.log('\n=== ❌ 合约代码存储失败 ===');
    console.log(`错误信息: ${storeResult.raw_log}`);
    process.exit(1);
  }

  console.log('\n✅ 合约代码存储成功!');
  
  console.log('\n等待区块确认...');
  execSync('sleep 8');

  const codeId = queryCodeCount(network.rpcUrl);
  console.log(`\n获取到代码ID: ${codeId}`);

  console.log('\n步骤 2: 实例化合约...');
  const initMsg = {
    name: contractName,
    symbol: contractSymbol,
    minter: senderAddress,
    token_uri_prefix: '',
  };

  const instantiateResult = await instantiateContract(privateKeyHex, network, codeId, initMsg, accountNumber, sequence);

  console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));

  if (instantiateResult.code === 0) {
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`交易哈希: ${instantiateResult.hash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${instantiateResult.hash}`);
    
    console.log('\n等待获取合约地址...');
    execSync('sleep 5');
    
    const txResult = queryTx(network.rpcUrl, instantiateResult.hash);
    const contractAddress = extractContractAddress(txResult);
    
    if (contractAddress) {
      console.log(`合约地址: ${contractAddress}`);
      
      const output = {
        contractAddress,
        transactionHash: instantiateResult.hash,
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
      console.log('\n⚠️  无法从交易结果中提取合约地址');
      console.log(`请在浏览器中查看交易详情: ${network.explorer}/transaction/${instantiateResult.hash}`);
    }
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