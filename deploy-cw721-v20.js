const { DirectSecp256k1Wallet, Registry } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo, SignerInfo, ModeInfo, Fee } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgStoreCode, MsgInstantiateContract } = require('cosmjs-types/cosmwasm/wasm/v1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const http = require('http');
const fs = require('fs');
require('dotenv').config();

const NETWORKS = {
  testnet: {
    chainId: 'injective-888',
    rpcUrl: 'http://testnet.tm.injective.network:26657',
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
    
    const req = http.request({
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

async function broadcastTx(network, txBase64) {
  return await rpcCallWithRetry(network.rpcUrl, 'broadcast_tx_sync', { tx: txBase64 });
}

function encodeTx(body, authInfo, signatures) {
  const txBodyBytes = TxBody.encode(body).finish();
  const authInfoBytes = AuthInfo.encode(authInfo).finish();
  
  const txRaw = TxRaw.fromPartial({
    bodyBytes: txBodyBytes,
    authInfoBytes: authInfoBytes,
    signatures: signatures.map(s => typeof s === 'string' ? fromBase64(s) : s),
  });
  
  return toBase64(TxRaw.encode(txRaw).finish());
}

function createMsgStoreCode(sender, wasmBytecode) {
  const msg = MsgStoreCode.fromPartial({
    sender: sender,
    wasmByteCode: wasmBytecode,
  });
  
  return Any.fromPartial({
    typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
    value: MsgStoreCode.encode(msg).finish(),
  });
}

function createMsgInstantiateContract(sender, codeId, label, initMsg, admin = '') {
  const msg = MsgInstantiateContract.fromPartial({
    sender: sender,
    admin: admin,
    codeId: codeId,
    label: label,
    msg: Buffer.from(JSON.stringify(initMsg)),
    funds: [],
  });
  
  return Any.fromPartial({
    typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
    value: MsgInstantiateContract.encode(msg).finish(),
  });
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v20.js <私钥> <合约名称> <合约符号> [testnet]');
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

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  console.log('\n步骤 1: 创建存储合约代码的交易...');
  
  const storeMsg = createMsgStoreCode(senderAddress, wasmBytecode);
  
  const storeTxBody = TxBody.fromPartial({
    messages: [storeMsg],
    memo: 'Deploy CW721 Contract',
    timeoutHeight: BigInt(0),
  });

  const storeFee = Fee.fromPartial({
    amount: [{ denom: 'inj', amount: '500000000000000000' }],
    gasLimit: BigInt(2000000),
  });

  const storeSignDoc = {
    chainId: network.chainId,
    accountNumber: 0,
    sequence: 0,
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    },
    msgs: [{ typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode', value: MsgStoreCode.decode(storeMsg.value) }],
    memo: 'Deploy CW721 Contract',
  };

  console.log('\n签名交易...');
  const storeSigned = await wallet.signDirect(senderAddress, storeSignDoc);
  
  const storeSignerInfo = SignerInfo.fromPartial({
    publicKey: Any.fromPartial({
      typeUrl: '/cosmos.crypto.secp256k1.PubKey',
      value: storeSigned.signature.pub_key.value,
    }),
    modeInfo: ModeInfo.fromPartial({
      single: { mode: 1 },
    }),
    sequence: BigInt(0),
  });

  const storeAuthInfo = AuthInfo.fromPartial({
    signerInfos: [storeSignerInfo],
    fee: storeFee,
  });

  const storeTxBase64 = encodeTx(storeTxBody, storeAuthInfo, [storeSigned.signature.signature]);
  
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
    
    if (storeResult.raw_log && storeResult.raw_log.includes('account sequence mismatch')) {
      console.log('\n💡 提示: 账户序列号不匹配');
      console.log('这可能是因为你的账户已经有交易记录');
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
  
  const instantiateMsg = createMsgInstantiateContract(
    senderAddress,
    1,
    `CW721-${contractName}-${Date.now()}`,
    initMsg,
    ''
  );

  const instantiateTxBody = TxBody.fromPartial({
    messages: [instantiateMsg],
    memo: `Instantiate CW721: ${contractName}`,
    timeoutHeight: BigInt(0),
  });

  const instantiateFee = Fee.fromPartial({
    amount: [{ denom: 'inj', amount: '200000000000000000' }],
    gasLimit: BigInt(1000000),
  });

  const instantiateSignDoc = {
    chainId: network.chainId,
    accountNumber: 0,
    sequence: 1,
    fee: {
      amount: [{ denom: 'inj', amount: '200000000000000000' }],
      gas: '1000000',
    },
    msgs: [{ typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract', value: MsgInstantiateContract.decode(instantiateMsg.value) }],
    memo: `Instantiate CW721: ${contractName}`,
  };

  const instantiateSigned = await wallet.signDirect(senderAddress, instantiateSignDoc);
  
  const instantiateSignerInfo = SignerInfo.fromPartial({
    publicKey: Any.fromPartial({
      typeUrl: '/cosmos.crypto.secp256k1.PubKey',
      value: instantiateSigned.signature.pub_key.value,
    }),
    modeInfo: ModeInfo.fromPartial({
      single: { mode: 1 },
    }),
    sequence: BigInt(1),
  });

  const instantiateAuthInfo = AuthInfo.fromPartial({
    signerInfos: [instantiateSignerInfo],
    fee: instantiateFee,
  });

  const instantiateTxBase64 = encodeTx(instantiateTxBody, instantiateAuthInfo, [instantiateSigned.signature.signature]);
  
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