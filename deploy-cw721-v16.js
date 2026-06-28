const { DirectSecp256k1Wallet, Registry } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgStoreCode, MsgInstantiateContract } = require('cosmjs-types/cosmwasm/wasm/v1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const https = require('https');
const fs = require('fs');
require('dotenv').config();

const NETWORKS = {
  testnet: {
    chainId: 'injective-888',
    rpcUrl: 'https://testnet.sentry.tm.injective.network',
    restUrl: 'https://testnet.sentry.lcd.injective.network',
    prefix: 'inj',
    explorer: 'https://testnet.explorer.injective.network',
  },
};

function parseRpcUrl(url) {
  const parsed = new URL(url);
  return {
    hostname: parsed.hostname,
    port: parseInt(parsed.port) || 80,
    path: parsed.pathname,
  };
}

function rpcCall(url, method, params) {
  const { hostname, port, path } = parseRpcUrl(url);
  
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    });
    
    const req = https.request({
      hostname,
      port,
      path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) {
            reject(new Error(`RPC Error: ${parsed.error.message}`));
          } else {
            resolve(parsed.result);
          }
        } catch (e) {
          reject(new Error(`JSON解析失败: ${e.message}`));
        }
      });
    });
    
    req.on('error', (e) => {
      reject(new Error(`请求失败: ${e.message}`));
    });
    
    req.write(payload);
    req.end();
  });
}

async function rpcCallWithRetry(url, method, params, maxRetries = 5) {
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await rpcCall(url, method, params);
    } catch (e) {
      console.log(`RPC调用失败 (${i+1}/${maxRetries}): ${e.message}`);
      if (i < maxRetries - 1) {
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }
  throw new Error('RPC调用失败，已达到最大重试次数');
}

async function createWallet(privateKeyHex, prefix) {
  const privateKey = fromHex(privateKeyHex);
  return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
}

async function httpRequest(url, method = 'GET', data = null) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || 443,
      path: urlObj.pathname + urlObj.search,
      method: method,
      headers: {
        'Content-Type': 'application/json',
      },
    };

    if (data) {
      options.headers['Content-Length'] = Buffer.byteLength(data);
    }

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(JSON.parse(body));
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${body}`));
        }
      });
    });

    req.on('error', reject);
    
    if (data) {
      req.write(data);
    }
    
    req.end();
  });
}

async function queryAccount(network, address) {
  console.log(`查询账户: ${address}`);
  
  try {
    const accountInfo = await httpRequest(`${network.restUrl}/cosmos/auth/v1beta1/accounts/${address}`);
    if (accountInfo.account && accountInfo.account.base_account) {
      return {
        accountNumber: parseInt(accountInfo.account.base_account.account_number),
        sequence: parseInt(accountInfo.account.base_account.sequence),
      };
    }
  } catch (e) {
    console.log(`REST查询失败: ${e.message}`);
  }
  
  throw new Error('无法获取账户信息');
}

async function queryBalance(network, address) {
  console.log(`查询余额: ${address}`);
  
  try {
    const balanceInfo = await httpRequest(`${network.restUrl}/cosmos/bank/v1beta1/balances/${address}`);
    if (balanceInfo && balanceInfo.balances) {
      const injBalance = balanceInfo.balances.find(b => b.denom === 'inj') || { amount: '0' };
      return injBalance.amount;
    }
  } catch (e) {
    console.log(`REST查询余额失败: ${e.message}`);
  }
  
  return '0';
}

async function broadcastTx(network, txBase64) {
  try {
    const result = await httpRequest(`${network.restUrl}/cosmos/tx/v1beta1/txs`, 'POST', JSON.stringify({
      tx_bytes: txBase64,
      mode: 'BROADCAST_MODE_SYNC',
    }));
    return result.tx_response || result;
  } catch (e) {
    throw new Error(`广播失败: ${e.message}`);
  }
}

function createCosmWasmRegistry() {
  const registry = new Registry();
  registry.register('/cosmwasm.wasm.v1.MsgStoreCode', MsgStoreCode);
  registry.register('/cosmwasm.wasm.v1.MsgInstantiateContract', MsgInstantiateContract);
  return registry;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v16.js <私钥> <合约名称> <合约符号> [testnet]');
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

  console.log('\n获取账户信息...');
  let accountNumber = 0;
  let sequence = 0;
  
  try {
    const accountInfo = await queryAccount(network, senderAddress);
    accountNumber = accountInfo.accountNumber;
    sequence = accountInfo.sequence;
    console.log(`账户序号: ${accountNumber}, 交易序号: ${sequence}`);
  } catch (e) {
    console.log('警告: 查询账户信息失败，使用默认值');
  }

  console.log('\n查询余额...');
  const balance = await queryBalance(network, senderAddress);
  console.log(`余额: ${balance} INJ`);

  const balanceNum = parseFloat(balance);
  if (balanceNum < 500000000000000000) {
    console.log('\n⚠️  余额不足! 部署合约需要至少 0.5 INJ');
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

  const registry = createCosmWasmRegistry();

  console.log('\n步骤 1: 创建存储合约代码的交易...');
  
  const storeMsg = {
    typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
    value: MsgStoreCode.fromPartial({
      sender: senderAddress,
      wasmByteCode: wasmBytecode,
    }),
  };

  const storeSignDoc = {
    chainId: network.chainId,
    accountNumber,
    sequence,
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    },
    msgs: [storeMsg],
    memo: 'Deploy CW721 Contract',
  };

  console.log('\n签名交易...');
  const storeSigned = await wallet.signDirect(senderAddress, storeSignDoc);
  
  const storeTxBody = TxBody.fromPartial({
    messages: storeSignDoc.msgs.map(msg => Any.fromPartial({
      typeUrl: msg.typeUrl,
      value: msg.typeUrl === '/cosmwasm.wasm.v1.MsgStoreCode' 
        ? MsgStoreCode.encode(msg.value).finish()
        : MsgInstantiateContract.encode(msg.value).finish(),
    })),
    memo: storeSignDoc.memo,
    timeoutHeight: BigInt(0),
  });
  
  const storeAuthInfo = AuthInfo.fromPartial({
    signerInfos: [{
      publicKey: Any.fromPartial({
        typeUrl: '/cosmos.crypto.secp256k1.PubKey',
        value: storeSigned.signature.pub_key.value,
      }),
      modeInfo: {
        single: { mode: 1 },
      },
      sequence: BigInt(storeSignDoc.sequence),
    }],
    fee: {
      amount: storeSignDoc.fee.amount.map(a => ({ denom: a.denom, amount: a.amount })),
      gasLimit: BigInt(storeSignDoc.fee.gas),
    },
  });
  
  const storeTxRaw = TxRaw.fromPartial({
    bodyBytes: TxBody.encode(storeTxBody).finish(),
    authInfoBytes: AuthInfo.encode(storeAuthInfo).finish(),
    signatures: [fromBase64(storeSigned.signature.signature)],
  });
  
  const storeTxBytes = TxRaw.encode(storeTxRaw).finish();
  const storeTxBase64 = toBase64(storeTxBytes);
  
  console.log('\n广播交易...');
  const storeResult = await broadcastTx(network, storeTxBase64);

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
  await new Promise(r => setTimeout(r, 8000));

  console.log('\n步骤 2: 实例化合约...');
  const initMsg = {
    name: contractName,
    symbol: contractSymbol,
    minter: senderAddress,
    token_uri_prefix: '',
  };
  
  const instantiateMsg = {
    typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
    value: MsgInstantiateContract.fromPartial({
      sender: senderAddress,
      admin: '',
      codeId: 1,
      label: `CW721-${contractName}-${Date.now()}`,
      msg: Buffer.from(JSON.stringify(initMsg)),
      funds: [],
    }),
  };

  const instantiateSignDoc = {
    chainId: network.chainId,
    accountNumber,
    sequence: sequence + 1,
    fee: {
      amount: [{ denom: 'inj', amount: '200000000000000000' }],
      gas: '1000000',
    },
    msgs: [instantiateMsg],
    memo: `Instantiate CW721: ${contractName}`,
  };

  const instantiateSigned = await wallet.signDirect(senderAddress, instantiateSignDoc);
  
  const instantiateTxBody = TxBody.fromPartial({
    messages: instantiateSignDoc.msgs.map(msg => Any.fromPartial({
      typeUrl: msg.typeUrl,
      value: msg.typeUrl === '/cosmwasm.wasm.v1.MsgStoreCode' 
        ? MsgStoreCode.encode(msg.value).finish()
        : MsgInstantiateContract.encode(msg.value).finish(),
    })),
    memo: instantiateSignDoc.memo,
    timeoutHeight: BigInt(0),
  });
  
  const instantiateAuthInfo = AuthInfo.fromPartial({
    signerInfos: [{
      publicKey: Any.fromPartial({
        typeUrl: '/cosmos.crypto.secp256k1.PubKey',
        value: instantiateSigned.signature.pub_key.value,
      }),
      modeInfo: {
        single: { mode: 1 },
      },
      sequence: BigInt(instantiateSignDoc.sequence),
    }],
    fee: {
      amount: instantiateSignDoc.fee.amount.map(a => ({ denom: a.denom, amount: a.amount })),
      gasLimit: BigInt(instantiateSignDoc.fee.gas),
    },
  });
  
  const instantiateTxRaw = TxRaw.fromPartial({
    bodyBytes: TxBody.encode(instantiateTxBody).finish(),
    authInfoBytes: AuthInfo.encode(instantiateAuthInfo).finish(),
    signatures: [fromBase64(instantiateSigned.signature.signature)],
  });
  
  const instantiateTxBytes = TxRaw.encode(instantiateTxRaw).finish();
  const instantiateTxBase64 = toBase64(instantiateTxBytes);
  
  const instantiateResult = await broadcastTx(network, instantiateTxBase64);

  console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));

  if (instantiateResult.code === 0) {
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`交易哈希: ${instantiateResult.hash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${instantiateResult.hash}`);
    
    console.log('\n等待获取合约地址...');
    await new Promise(r => setTimeout(r, 5000));
    
    try {
      const txResult = await rpcCallWithRetry(network.rpcUrl, 'tx', { hash: instantiateResult.hash, prove: false });
      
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