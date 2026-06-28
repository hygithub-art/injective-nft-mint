const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo, SignerInfo, Fee } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgStoreCode, MsgInstantiateContract } = require('cosmjs-types/cosmwasm/wasm/v1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const { PubKey } = require('cosmjs-types/cosmos/crypto/secp256k1/keys');
const https = require('https');
const fs = require('fs');
require('dotenv').config();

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

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-final.js <私钥> <合约名称> <合约符号>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];

  console.log(`\n=== 开始部署 CW721 合约 (最终方案) ===`);
  
  const restUrl = 'https://testnet.sentry.lcd.injective.network';
  const chainId = 'injective-888';
  
  console.log(`网络: ${chainId}`);

  const wallet = await DirectSecp256k1Wallet.fromKey(fromHex(privateKeyHex), 'inj');
  const [sender] = await wallet.getAccounts();
  const senderAddress = sender.address;
  
  console.log(`钱包地址: ${senderAddress}`);

  console.log('\n查询账户信息...');
  let accountNumber, sequence, pubKeyType, pubKeyBase64;
  
  try {
    const accountInfo = await httpRequest(`${restUrl}/cosmos/auth/v1beta1/accounts/${senderAddress}`);
    if (accountInfo.account && accountInfo.account.base_account) {
      accountNumber = parseInt(accountInfo.account.base_account.account_number);
      sequence = parseInt(accountInfo.account.base_account.sequence);
      
      if (accountInfo.account.base_account.pub_key) {
        pubKeyType = accountInfo.account.base_account.pub_key['@type'];
        pubKeyBase64 = accountInfo.account.base_account.pub_key.key;
        console.log(`公钥类型: ${pubKeyType}`);
        console.log(`公钥: ${pubKeyBase64}`);
      }
      
      console.log(`账户号: ${accountNumber}`);
      console.log(`序列号: ${sequence}`);
    }
  } catch (e) {
    console.error('查询账户信息失败:', e.message);
    process.exit(1);
  }

  console.log('\n查询余额...');
  try {
    const balanceInfo = await httpRequest(`${restUrl}/cosmos/bank/v1beta1/balances/${senderAddress}`);
    if (balanceInfo && balanceInfo.balances) {
      const injBalance = balanceInfo.balances.find(b => b.denom === 'inj') || { amount: '0' };
      console.log(`余额: ${injBalance.amount} INJ`);
    }
  } catch (e) {
    console.error('查询余额失败:', e.message);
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

  const storeMsg = MsgStoreCode.fromPartial({
    sender: senderAddress,
    wasmByteCode: new Uint8Array(wasmBytecode),
  });

  const storeMsgAny = Any.fromPartial({
    typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
    value: MsgStoreCode.encode(storeMsg).finish(),
  });

  const storeTxBody = TxBody.fromPartial({
    messages: [storeMsgAny],
    memo: 'Store CW721 Contract',
    timeoutHeight: BigInt(0),
  });

  const storePubKey = PubKey.fromPartial({
    key: fromBase64(pubKeyBase64),
  });

  const storePubKeyAny = Any.fromPartial({
    typeUrl: pubKeyType,
    value: PubKey.encode(storePubKey).finish(),
  });

  const storeSignerInfo = SignerInfo.fromPartial({
    publicKey: storePubKeyAny,
    modeInfo: {
      single: { mode: 1 },
    },
    sequence: BigInt(sequence),
  });

  const storeFee = Fee.fromPartial({
    amount: [{ denom: 'inj', amount: '1000000000000000' }],
    gasLimit: BigInt(5000000),
  });

  const storeAuthInfo = AuthInfo.fromPartial({
    signerInfos: [storeSignerInfo],
    fee: storeFee,
  });

  const storeSignDoc = {
    bodyBytes: TxBody.encode(storeTxBody).finish(),
    authInfoBytes: AuthInfo.encode(storeAuthInfo).finish(),
    chainId: chainId,
    accountNumber: accountNumber,
  };

  console.log('签名交易...');
  const storeSigned = await wallet.signDirect(senderAddress, storeSignDoc);

  const storeTxRaw = TxRaw.fromPartial({
    bodyBytes: storeSignDoc.bodyBytes,
    authInfoBytes: storeSignDoc.authInfoBytes,
    signatures: [fromBase64(storeSigned.signature.signature)],
  });

  const storeTxBytes = TxRaw.encode(storeTxRaw).finish();
  const storeTxBase64 = toBase64(storeTxBytes);

  console.log('广播交易...');
  try {
    const result = await httpRequest(`${restUrl}/cosmos/tx/v1beta1/txs`, 'POST', JSON.stringify({
      tx_bytes: storeTxBase64,
      mode: 'BROADCAST_MODE_SYNC',
    }));
    
    console.log('\n存储结果:', JSON.stringify(result, null, 2));
    
    if (result.tx_response && result.tx_response.code !== 0) {
      console.log('\n=== ❌ 合约代码存储失败 ===');
      console.log(`错误日志: ${result.tx_response.raw_log}`);
      process.exit(1);
    }
    
    console.log('\n✅ 合约代码存储成功!');
    console.log(`交易哈希: ${result.tx_response.txhash}`);
    
    console.log('\n等待区块确认...');
    await new Promise(r => setTimeout(r, 10000));
    
    console.log('\n查询 codeId...');
    let codeId = 0;
    try {
      const txResult = await httpRequest(`${restUrl}/cosmos/tx/v1beta1/txs/${result.tx_response.txhash}`);
      if (txResult && txResult.tx_response && txResult.tx_response.logs) {
        const log = txResult.tx_response.logs[0];
        const events = log.events;
        const codeIdEvent = events.find(e => e.type === 'store_code');
        if (codeIdEvent && codeIdEvent.attributes) {
          const codeIdAttr = codeIdEvent.attributes.find(a => a.key === 'code_id' || a.key === 'codeId');
          if (codeIdAttr) {
            codeId = parseInt(codeIdAttr.value);
            console.log(`Code ID: ${codeId}`);
          }
        }
      }
    } catch (e) {
      console.log('查询 codeId 失败:', e.message);
      console.log('请在浏览器中查看交易获取 codeId');
      process.exit(1);
    }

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
      codeId: BigInt(codeId),
      label: `CW721-${contractName}-${Date.now()}`,
      msg: Buffer.from(JSON.stringify(initMsg)),
      funds: [],
    });

    const instantiateMsgAny = Any.fromPartial({
      typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
      value: MsgInstantiateContract.encode(instantiateMsg).finish(),
    });

    const instantiateTxBody = TxBody.fromPartial({
      messages: [instantiateMsgAny],
      memo: `Instantiate CW721: ${contractName}`,
      timeoutHeight: BigInt(0),
    });

    const instantiateSignerInfo = SignerInfo.fromPartial({
      publicKey: storePubKeyAny,
      modeInfo: {
        single: { mode: 1 },
      },
      sequence: BigInt(sequence + 1),
    });

    const instantiateFee = Fee.fromPartial({
      amount: [{ denom: 'inj', amount: '1000000000000000' }],
      gasLimit: BigInt(3000000),
    });

    const instantiateAuthInfo = AuthInfo.fromPartial({
      signerInfos: [instantiateSignerInfo],
      fee: instantiateFee,
    });

    const instantiateSignDoc = {
      bodyBytes: TxBody.encode(instantiateTxBody).finish(),
      authInfoBytes: AuthInfo.encode(instantiateAuthInfo).finish(),
      chainId: chainId,
      accountNumber: accountNumber,
    };

    console.log('签名交易...');
    const instantiateSigned = await wallet.signDirect(senderAddress, instantiateSignDoc);

    const instantiateTxRaw = TxRaw.fromPartial({
      bodyBytes: instantiateSignDoc.bodyBytes,
      authInfoBytes: instantiateSignDoc.authInfoBytes,
      signatures: [fromBase64(instantiateSigned.signature.signature)],
    });

    const instantiateTxBytes = TxRaw.encode(instantiateTxRaw).finish();
    const instantiateTxBase64 = toBase64(instantiateTxBytes);

    console.log('广播交易...');
    const instantiateResult = await httpRequest(`${restUrl}/cosmos/tx/v1beta1/txs`, 'POST', JSON.stringify({
      tx_bytes: instantiateTxBase64,
      mode: 'BROADCAST_MODE_SYNC',
    }));

    console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));

    if (instantiateResult.tx_response && instantiateResult.tx_response.code === 0) {
      console.log('\n=== ✅ 合约部署成功! ===');
      console.log(`交易哈希: ${instantiateResult.tx_response.txhash}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${instantiateResult.tx_response.txhash}`);
      
      console.log('\n等待获取合约地址...');
      await new Promise(r => setTimeout(r, 5000));
      
      try {
        const txResult = await httpRequest(`${restUrl}/cosmos/tx/v1beta1/txs/${instantiateResult.tx_response.txhash}`);
        
        if (txResult && txResult.tx_response && txResult.tx_response.logs) {
          const log = txResult.tx_response.logs[0];
          const events = log.events;
          const contractEvent = events.find(e => e.type === 'instantiate');
          if (contractEvent && contractEvent.attributes) {
            const contractAddressAttr = contractEvent.attributes.find(a => a.key === 'contract_address' || a.key === 'contractAddress');
            if (contractAddressAttr) {
              const contractAddress = contractAddressAttr.value;
              console.log(`合约地址: ${contractAddress}`);
              
              const output = {
                contractAddress,
                transactionHash: instantiateResult.tx_response.txhash,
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
              console.log(`你现在可以使用此合约地址进行 NFT 铸造`);
            }
          }
        }
      } catch (e) {
        console.log('\n⚠️  查询交易详情失败');
        console.log(`请在浏览器中查看交易详情: https://testnet.explorer.injective.network/transaction/${instantiateResult.tx_response.txhash}`);
      }
    } else {
      console.log('\n=== ❌ 合约实例化失败 ===');
      console.log(`错误日志: ${instantiateResult.tx_response ? instantiateResult.tx_response.raw_log : '未知'}`);
      process.exit(1);
    }
    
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