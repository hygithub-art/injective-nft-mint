const { DirectSecp256k1Wallet, Registry } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo, SignerInfo, ModeInfo, Fee } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgStoreCode, MsgInstantiateContract } = require('cosmjs-types/cosmwasm/wasm/v1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const { execSync } = require('child_process');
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

async function createWallet(privateKeyHex, prefix) {
  const privateKey = fromHex(privateKeyHex);
  return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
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

function buildTx(messages, memo, feeAmount, gasLimit, sequence, publicKey, signature) {
  const txBody = TxBody.fromPartial({
    messages: messages,
    memo: memo,
    timeoutHeight: BigInt(0),
  });

  const authInfoFee = Fee.fromPartial({
    amount: feeAmount,
    gasLimit: BigInt(gasLimit),
  });

  const signerInfo = SignerInfo.fromPartial({
    publicKey: Any.fromPartial({
      typeUrl: '/cosmos.crypto.secp256k1.PubKey',
      value: publicKey.value,
    }),
    modeInfo: ModeInfo.fromPartial({
      single: { mode: 1 },
    }),
    sequence: BigInt(sequence),
  });

  const authInfo = AuthInfo.fromPartial({
    signerInfos: [signerInfo],
    fee: authInfoFee,
  });

  const txRaw = TxRaw.fromPartial({
    bodyBytes: TxBody.encode(txBody).finish(),
    authInfoBytes: AuthInfo.encode(authInfo).finish(),
    signatures: [fromBase64(signature)],
  });

  return toBase64(TxRaw.encode(txRaw).finish());
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v23.js <私钥> <合约名称> <合约符号> [testnet]');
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

  console.log('签名交易...');
  const storeSigned = await wallet.signDirect(senderAddress, storeSignDoc);
  
  console.log('交易哈希:', storeSigned.signature.signature);
  
  const storeTxBase64 = buildTx(
    [storeMsg],
    'Deploy CW721 Contract',
    [{ denom: 'inj', amount: '500000000000000000' }],
    '2000000',
    0,
    storeSigned.signature.pub_key,
    storeSigned.signature.signature
  );
  
  console.log('\n广播交易 (async)...');
  const asyncResult = curlRpc(network.rpcUrl, 'broadcast_tx_async', { tx: storeTxBase64 });
  console.log('Async结果:', JSON.stringify(asyncResult, null, 2));
  
  if (asyncResult.error) {
    console.log('\n=== ❌ 广播失败 ===');
    console.log(`错误代码: ${asyncResult.error.code}`);
    console.log(`错误信息: ${asyncResult.error.message}`);
    if (asyncResult.error.data) {
      console.log(`错误详情: ${asyncResult.error.data}`);
    }
    process.exit(1);
  }
  
  const txHash = asyncResult.result.hash;
  console.log('\n✅ 交易已广播!');
  console.log(`交易哈希: ${txHash}`);
  console.log(`查看交易: ${network.explorer}/transaction/${txHash}`);
  
  console.log('\n等待区块确认...');
  execSync('sleep 10');
  
  console.log('\n检查交易状态...');
  let txResult;
  try {
    txResult = curlRpc(network.rpcUrl, 'tx', { hash: txHash, prove: false });
    console.log('交易结果:', JSON.stringify(txResult, null, 2));
    
    if (txResult.result && txResult.result.tx_result && txResult.result.tx_result.code !== 0) {
      console.log('\n=== ❌ 交易执行失败 ===');
      console.log(`错误日志: ${txResult.result.tx_result.log}`);
      process.exit(1);
    }
  } catch (e) {
    console.log('查询交易失败:', e.message);
    console.log('请在浏览器中手动查看交易状态');
  }
  
  console.log('\n✅ 合约代码存储成功!');
  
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
  
  const instantiateTxBase64 = buildTx(
    [instantiateMsg],
    `Instantiate CW721: ${contractName}`,
    [{ denom: 'inj', amount: '200000000000000000' }],
    '1000000',
    1,
    instantiateSigned.signature.pub_key,
    instantiateSigned.signature.signature
  );
  
  console.log('\n广播实例化交易...');
  const instantiateAsyncResult = curlRpc(network.rpcUrl, 'broadcast_tx_async', { tx: instantiateTxBase64 });
  console.log('Async结果:', JSON.stringify(instantiateAsyncResult, null, 2));
  
  if (instantiateAsyncResult.error) {
    console.log('\n=== ❌ 实例化广播失败 ===');
    console.log(`错误代码: ${instantiateAsyncResult.error.code}`);
    console.log(`错误信息: ${instantiateAsyncResult.error.message}`);
    if (instantiateAsyncResult.error.data) {
      console.log(`错误详情: ${instantiateAsyncResult.error.data}`);
    }
    process.exit(1);
  }
  
  const instantiateTxHash = instantiateAsyncResult.result.hash;
  console.log('\n✅ 实例化交易已广播!');
  console.log(`交易哈希: ${instantiateTxHash}`);
  console.log(`查看交易: ${network.explorer}/transaction/${instantiateTxHash}`);
  
  console.log('\n等待获取合约地址...');
  execSync('sleep 8');
  
  try {
    const instantiateTxResult = curlRpc(network.rpcUrl, 'tx', { hash: instantiateTxHash, prove: false });
    
    if (instantiateTxResult.result && instantiateTxResult.result.tx_result && instantiateTxResult.result.tx_result.code === 0) {
      console.log('\n=== ✅ 合约部署成功! ===');
      
      const log = instantiateTxResult.result.tx_result.log;
      const match = log.match(/"contract_address":"([^"]+)"/);
      if (match) {
        const contractAddress = match[1];
        console.log(`合约地址: ${contractAddress}`);
        
        const output = {
          contractAddress,
          transactionHash: instantiateTxHash,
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
    } else {
      console.log('\n=== ❌ 合约实例化失败 ===');
      if (instantiateTxResult.result && instantiateTxResult.result.tx_result) {
        console.log(`错误日志: ${instantiateTxResult.result.tx_result.log}`);
      }
      process.exit(1);
    }
  } catch (e) {
    console.log('\n⚠️  查询交易详情失败');
    console.log(`请在浏览器中查看交易详情: ${network.explorer}/transaction/${instantiateTxHash}`);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});