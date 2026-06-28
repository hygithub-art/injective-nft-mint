const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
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

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v32.js <私钥> <合约名称> <合约符号>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];

  const network = NETWORKS['testnet'];

  console.log(`\n=== 开始部署 CW721 合约 ===`);
  console.log(`网络: ${network.chainId}`);

  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  console.log(`钱包地址: ${senderAddress}`);

  const accountNumber = 15527494;
  let sequence = 0;

  console.log('\n查询账户序列号...');
  try {
    const queryResult = curlRpc(network.rpcUrl, 'abci_query', {
      path: '/cosmos.auth.v1beta1.Query/Account',
      data: Buffer.from(JSON.stringify({ address: senderAddress })).toString('base64'),
      prove: false,
    });
    
    if (queryResult.result && queryResult.result.response && queryResult.result.response.value) {
      const valueBytes = fromBase64(queryResult.result.response.value);
      const accountAny = Any.decode(valueBytes);
      
      console.log('账户类型:', accountAny.typeUrl);
      
      if (accountAny.typeUrl === '/injective.types.v1beta1.EthAccount') {
        let offset = 0;
        while (offset < accountAny.value.length) {
          const fieldNum = (accountAny.value[offset] >> 3) & 0x1F;
          const wireType = accountAny.value[offset] & 0x07;
          offset++;
          
          if (wireType === 0) {
            let value = 0;
            let shift = 0;
            while (offset < accountAny.value.length) {
              const byte = accountAny.value[offset];
              offset++;
              value |= (byte & 0x7F) << shift;
              if (!(byte & 0x80)) break;
              shift += 7;
            }
            if (fieldNum === 1) {
              const baseAccBytes = accountAny.value.slice(offset);
              offset += baseAccBytes.length;
              
              let baseOffset = 0;
              while (baseOffset < baseAccBytes.length) {
                const baseFieldNum = (baseAccBytes[baseOffset] >> 3) & 0x1F;
                const baseWireType = baseAccBytes[baseOffset] & 0x07;
                baseOffset++;
                
                if (baseWireType === 0) {
                  let value = 0;
                  let shift = 0;
                  while (baseOffset < baseAccBytes.length) {
                    const byte = baseAccBytes[baseOffset];
                    baseOffset++;
                    value |= (byte & 0x7F) << shift;
                    if (!(byte & 0x80)) break;
                    shift += 7;
                  }
                  if (baseFieldNum === 4) {
                    sequence = value;
                    break;
                  }
                } else {
                  baseOffset++;
                }
              }
              break;
            }
          } else if (wireType === 2) {
            let length = 0;
            let shift = 0;
            while (offset < accountAny.value.length) {
              const byte = accountAny.value[offset];
              offset++;
              length |= (byte & 0x7F) << shift;
              if (!(byte & 0x80)) break;
              shift += 7;
            }
            offset += length;
          } else {
            offset++;
          }
        }
      }
    }
  } catch (e) {
    console.log('查询序列号失败，使用默认值:', e.message);
  }
  
  console.log(`账户号: ${accountNumber}`);
  console.log(`序列号: ${sequence}`);

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  console.log('\n步骤 1: 创建存储合约代码的交易...');
  
  const storeMsg = MsgStoreCode.fromPartial({
    sender: senderAddress,
    wasmByteCode: wasmBytecode,
  });

  const storeSignDoc = {
    chainId: network.chainId,
    accountNumber: accountNumber,
    sequence: sequence,
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    },
    msgs: [{
      typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
      value: storeMsg,
    }],
    memo: 'Deploy CW721 Contract',
  };

  console.log('签名交易...');
  const storeSigned = await wallet.signDirect(senderAddress, storeSignDoc);
  
  console.log('签名内容长度:', storeSigned.signature.signature.length);
  
  const storeTxBody = TxBody.fromPartial({
    messages: [Any.fromPartial({
      typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
      value: MsgStoreCode.encode(storeMsg).finish(),
    })],
    memo: 'Deploy CW721 Contract',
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
      sequence: BigInt(sequence),
    }],
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gasLimit: BigInt(2000000),
    },
  });

  const signatureBytes = fromBase64(storeSigned.signature.signature);

  const storeTxRaw = TxRaw.fromPartial({
    bodyBytes: TxBody.encode(storeTxBody).finish(),
    authInfoBytes: AuthInfo.encode(storeAuthInfo).finish(),
    signatures: [signatureBytes],
  });

  const storeTxBase64 = toBase64(TxRaw.encode(storeTxRaw).finish());
  
  console.log('\n交易大小:', storeTxBase64.length, '字符');
  
  const txBytes = TxRaw.encode(storeTxRaw).finish();
  console.log('交易字节数:', txBytes.length);
  
  console.log('\n广播交易 (sync)...');
  const syncResult = curlRpc(network.rpcUrl, 'broadcast_tx_sync', { tx: storeTxBase64 });
  console.log('Sync结果:', JSON.stringify(syncResult, (key, value) => {
    if (typeof value === 'bigint') return value.toString();
    return value;
  }, 2));
  
  if (syncResult.error) {
    console.log('\n=== ❌ 广播失败 ===');
    console.log(`错误代码: ${syncResult.error.code}`);
    console.log(`错误信息: ${syncResult.error.message}`);
    if (syncResult.error.data) {
      console.log(`错误详情: ${syncResult.error.data}`);
    }
    process.exit(1);
  }
  
  if (syncResult.result && syncResult.result.code !== 0) {
    console.log('\n=== ❌ 交易执行失败 ===');
    console.log(`错误代码: ${syncResult.result.code}`);
    console.log(`错误日志: ${syncResult.result.log}`);
    process.exit(1);
  }
  
  const txHash = syncResult.result.hash;
  console.log('\n✅ 交易已广播!');
  console.log(`交易哈希: ${txHash}`);
  console.log(`查看交易: ${network.explorer}/transaction/${txHash}`);
  
  console.log('\n等待区块确认...');
  execSync('sleep 10');
  
  console.log('\n检查交易状态...');
  try {
    const txResult = curlRpc(network.rpcUrl, 'tx', { hash: txHash, prove: false });
    
    if (txResult.result && txResult.result.tx_result && txResult.result.tx_result.code !== 0) {
      console.log('\n=== ❌ 交易执行失败 ===');
      console.log(`错误日志: ${txResult.result.tx_result.log}`);
      process.exit(1);
    }
    
    console.log('\n交易日志:', txResult.result ? txResult.result.tx_result.log : '未找到');
    
    const log = txResult.result ? txResult.result.tx_result.log : '';
    const codeIdMatch = log.match(/"code_id":"([^"]+)"/);
    let codeId = 1;
    if (codeIdMatch) {
      codeId = parseInt(codeIdMatch[1]);
    }
    console.log(`代码 ID: ${codeId}`);
    
    console.log('\n✅ 合约代码存储成功!');
    
    console.log('\n步骤 2: 实例化合约...');
    const initMsg = {
      name: contractName,
      symbol: contractSymbol,
      minter: senderAddress,
      token_uri_prefix: '',
    };
    
    const instantiateMsg = MsgInstantiateContract.fromPartial({
      sender: senderAddress,
      admin: '',
      codeId: codeId,
      label: `CW721-${contractName}-${Date.now()}`,
      msg: Buffer.from(JSON.stringify(initMsg)),
      funds: [],
    });

    const instantiateSignDoc = {
      chainId: network.chainId,
      accountNumber: accountNumber,
      sequence: sequence + 1,
      fee: {
        amount: [{ denom: 'inj', amount: '200000000000000000' }],
        gas: '1000000',
      },
      msgs: [{
        typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
        value: instantiateMsg,
      }],
      memo: `Instantiate CW721: ${contractName}`,
    };

    const instantiateSigned = await wallet.signDirect(senderAddress, instantiateSignDoc);
    
    const instantiateTxBody = TxBody.fromPartial({
      messages: [Any.fromPartial({
        typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
        value: MsgInstantiateContract.encode(instantiateMsg).finish(),
      })],
      memo: `Instantiate CW721: ${contractName}`,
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
        sequence: BigInt(sequence + 1),
      }],
      fee: {
        amount: [{ denom: 'inj', amount: '200000000000000000' }],
        gasLimit: BigInt(1000000),
      },
    });

    const instantiateSignatureBytes = fromBase64(instantiateSigned.signature.signature);

    const instantiateTxRaw = TxRaw.fromPartial({
      bodyBytes: TxBody.encode(instantiateTxBody).finish(),
      authInfoBytes: AuthInfo.encode(instantiateAuthInfo).finish(),
      signatures: [instantiateSignatureBytes],
    });

    const instantiateTxBase64 = toBase64(TxRaw.encode(instantiateTxRaw).finish());
    
    console.log('\n广播实例化交易 (sync)...');
    const instantiateSyncResult = curlRpc(network.rpcUrl, 'broadcast_tx_sync', { tx: instantiateTxBase64 });
    console.log('Sync结果:', JSON.stringify(instantiateSyncResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (instantiateSyncResult.error) {
      console.log('\n=== ❌ 实例化广播失败 ===');
      console.log(`错误代码: ${instantiateSyncResult.error.code}`);
      console.log(`错误信息: ${instantiateSyncResult.error.message}`);
      if (instantiateSyncResult.error.data) {
        console.log(`错误详情: ${instantiateSyncResult.error.data}`);
      }
      process.exit(1);
    }
    
    if (instantiateSyncResult.result && instantiateSyncResult.result.code !== 0) {
      console.log('\n=== ❌ 实例化失败 ===');
      console.log(`错误代码: ${instantiateSyncResult.result.code}`);
      console.log(`错误日志: ${instantiateSyncResult.result.log}`);
      process.exit(1);
    }
    
    const instantiateTxHash = instantiateSyncResult.result.hash;
    console.log('\n✅ 实例化交易已广播!');
    console.log(`交易哈希: ${instantiateTxHash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${instantiateTxHash}`);
    
    console.log('\n等待获取合约地址...');
    execSync('sleep 8');
    
    try {
      const instantiateTxResult = curlRpc(network.rpcUrl, 'tx', { hash: instantiateTxHash, prove: false });
      
      if (instantiateTxResult.result && instantiateTxResult.result.tx_result && instantiateTxResult.result.tx_result.code === 0) {
        console.log('\n=== ✅ 合约部署成功! ===');
        
        const txLog = instantiateTxResult.result.tx_result.log;
        console.log('交易日志:', txLog);
        
        const match = txLog.match(/"contract_address":"([^"]+)"/);
        if (match) {
          const contractAddress = match[1];
          console.log(`合约地址: ${contractAddress}`);
          
          const output = {
            contractAddress,
            transactionHash: instantiateTxHash,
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
    
  } catch (e) {
    console.log('\n⚠️  查询交易详情失败');
    console.log(`请在浏览器中查看交易详情: ${network.explorer}/transaction/${txHash}`);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});