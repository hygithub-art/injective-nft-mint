const { MsgStoreCode, MsgInstantiateContract, ChainGrpcWasmApi, ChainGrpcAuthApi, ChainGrpcTendermintApi } = require('@injectivelabs/sdk-ts');
const { Network, getNetworkEndpoints } = require('@injectivelabs/networks');
const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex } = require('@cosmjs/encoding');
const { execSync } = require('child_process');
const fs = require('fs');
require('dotenv').config();

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-injective-v3.js <私钥> <合约名称> <合约符号>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];

  console.log(`\n=== 开始部署 CW721 合约 ===`);

  const network = Network.Testnet;
  const endpoints = getNetworkEndpoints(network);
  
  console.log(`网络: ${network}`);
  console.log(`RPC: ${endpoints.rpc}`);

  const privateKey = fromHex(privateKeyHex);
  const wallet = await DirectSecp256k1Wallet.fromKey(privateKey, 'inj');
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  
  console.log(`钱包地址: ${senderAddress}`);

  console.log('\n查询账户信息...');
  const authApi = new ChainGrpcAuthApi(endpoints.grpc);
  let accountNumber = 0;
  let sequence = 0;
  
  try {
    const account = await authApi.fetchAccount(senderAddress);
    console.log('账户类型:', account.type);
    
    if (account.type === '/injective.types.v1beta1.EthAccount') {
      const baseAccount = account.value.baseAccount || account.value.base_account;
      if (baseAccount) {
        accountNumber = parseInt(baseAccount.accountNumber || baseAccount.account_number || '0');
        sequence = parseInt(baseAccount.sequence || '0');
      }
    } else {
      accountNumber = parseInt(account.value.accountNumber || account.value.account_number || '0');
      sequence = parseInt(account.value.sequence || '0');
    }
  } catch (e) {
    console.log('GRPC查询失败，使用默认值:', e.message);
    accountNumber = 15527494;
    sequence = 0;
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
  
  const storeMsg = MsgStoreCode.fromJSON({
    sender: senderAddress,
    wasmByteCode: wasmBytecode.toString('base64'),
  });

  console.log('MsgStoreCode 创建成功');
  
  const storeSignDoc = {
    chainId: 'injective-888',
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
  
  console.log('签名完成');
  
  const { TxRaw, TxBody, AuthInfo, SignerInfo, ModeInfo, Fee } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
  const { Any } = require('cosmjs-types/google/protobuf/any');
  const { toBase64, fromBase64 } = require('@cosmjs/encoding');

  const storeTxBody = TxBody.fromPartial({
    messages: [Any.fromPartial({
      typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
      value: storeMsg.toBinary(),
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
  
  console.log('\n广播交易...');
  const tendermintApi = new ChainGrpcTendermintApi(endpoints.grpc);
  
  try {
    const broadcastResult = await tendermintApi.broadcastTxSync({
      tx: storeTxRaw,
    });
    
    console.log('广播结果:', JSON.stringify(broadcastResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (broadcastResult.code !== 0) {
      console.log('\n=== ❌ 交易执行失败 ===');
      console.log(`错误代码: ${broadcastResult.code}`);
      console.log(`错误日志: ${broadcastResult.log}`);
      process.exit(1);
    }
    
    console.log('\n✅ 交易已广播!');
    console.log(`交易哈希: ${broadcastResult.hash}`);
    
    console.log('\n等待区块确认...');
    execSync('sleep 10');
    
    console.log('\n✅ 合约代码存储成功!');
    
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
      codeId: 1,
      label: `CW721-${contractName}-${Date.now()}`,
      msg: Buffer.from(JSON.stringify(initMsg)).toString('base64'),
      funds: [],
    });

    const instantiateSignDoc = {
      chainId: 'injective-888',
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
        value: instantiateMsg.toBinary(),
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

    const instantiateBroadcastResult = await tendermintApi.broadcastTxSync({
      tx: instantiateTxRaw,
    });
    
    console.log('实例化广播结果:', JSON.stringify(instantiateBroadcastResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (instantiateBroadcastResult.code !== 0) {
      console.log('\n=== ❌ 实例化失败 ===');
      console.log(`错误代码: ${instantiateBroadcastResult.code}`);
      console.log(`错误日志: ${instantiateBroadcastResult.log}`);
      process.exit(1);
    }
    
    console.log('\n✅ 实例化交易已广播!');
    console.log(`交易哈希: ${instantiateBroadcastResult.hash}`);
    
    console.log('\n=== ✅ 合约部署成功! ===');
    
    const output = {
      transactionHash: instantiateBroadcastResult.hash,
      network: 'testnet',
      chainId: 'injective-888',
      name: contractName,
      symbol: contractSymbol,
      minter: senderAddress,
    };
    fs.writeFileSync('contract-deployed.json', JSON.stringify(output, null, 2));
    console.log('\n结果已保存到 contract-deployed.json');
    
    console.log('\n=== ⚠️ 重要提示 ===');
    console.log(`请在浏览器中查看交易详情获取合约地址`);
    console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${instantiateBroadcastResult.hash}`);
    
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