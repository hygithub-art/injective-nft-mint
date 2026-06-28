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

function queryAccountInfo(rpcUrl, address) {
  console.log(`查询账户: ${address}`);
  
  const methods = [
    'cosmos.auth.v1beta1.Query/Account',
    'cosmos.auth.v1beta1.Account',
    'auth/accounts',
  ];
  
  for (const method of methods) {
    try {
      if (method === 'auth/accounts') {
        const result = rpcCall(rpcUrl, 'abci_query', {
          path: '/cosmos.auth.v1beta1.Query/Account',
          data: Buffer.from(Buffer.from(JSON.stringify({ address })).toString('base64')).toString('hex'),
        });
        
        if (result.response && result.response.value) {
          const decoded = Buffer.from(result.response.value, 'base64').toString('utf-8');
          const account = JSON.parse(decoded);
          return {
            accountNumber: parseInt(account.account_number),
            sequence: parseInt(account.sequence),
          };
        }
      } else {
        const result = rpcCall(rpcUrl, method, { address });
        if (result && result.account) {
          const base64Data = result.account.value;
          const decoded = Buffer.from(base64Data, 'base64').toString('utf-8');
          const account = JSON.parse(decoded);
          return {
            accountNumber: parseInt(account.account_number),
            sequence: parseInt(account.sequence),
          };
        }
      }
    } catch (e) {
      console.log(`方法 ${method} 失败: ${e.message}`);
    }
  }
  
  throw new Error('无法获取账户信息');
}

function broadcastTx(rpcUrl, txBase64) {
  return rpcCall(rpcUrl, 'broadcast_tx_sync', { tx: txBase64 });
}

async function deployContract(privateKeyHex, network) {
  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

  console.log('\n查询账户信息...');
  
  let accountInfo;
  try {
    accountInfo = queryAccountInfo(network.rpcUrl, senderAddress);
    console.log(`账户序号: ${accountInfo.accountNumber}, 交易序号: ${accountInfo.sequence}`);
  } catch (e) {
    console.log('警告: 查询账户信息失败');
    console.log('使用默认账户序号和交易序号 (可能会失败)');
    accountInfo = {
      accountNumber: 0,
      sequence: 0,
    };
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

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v8.js <私钥> <合约名称> <合约符号> [testnet]');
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
    console.log(`如果没有测试代币，请访问水龙头获取`);
  }

  console.log('\n步骤 1: 存储合约代码...');
  const { result: storeResult, accountNumber, sequence } = await deployContract(privateKeyHex, network);

  console.log('\n存储结果:', JSON.stringify(storeResult, null, 2));

  if (storeResult.code !== 0) {
    console.log('\n=== ❌ 合约代码存储失败 ===');
    console.log(`错误信息: ${storeResult.raw_log}`);
    
    if (storeResult.raw_log && storeResult.raw_log.includes('insufficient funds')) {
      console.log('\n💡 提示: 余额不足，请访问水龙头获取测试 INJ');
      console.log(`水龙头地址: https://faucet.injective.network/`);
      console.log(`你的钱包地址: ${senderAddress}`);
    }
    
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

  const instantiateResult = await instantiateContract(privateKeyHex, network, 1, initMsg, accountNumber, sequence);

  console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));

  if (instantiateResult.code === 0) {
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`交易哈希: ${instantiateResult.hash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${instantiateResult.hash}`);
    
    console.log('\n等待获取合约地址...');
    execSync('sleep 5');
    
    try {
      const txResult = rpcCall(network.rpcUrl, 'tx', { hash: instantiateResult.hash, prove: false });
      
      if (txResult && txResult.tx_result && txResult.tx_result.log) {
        const log = txResult.tx_result.log;
        const match = log.match(/"contract_address":"([^"]+)"/);
        if (match) {
          const contractAddress = match[1];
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
          console.log('\n⚠️  无法从交易日志中提取合约地址');
          console.log('请在浏览器中查看交易详情获取合约地址');
        }
      }
    } catch (e) {
      console.log('\n⚠️  查询交易详情失败');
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