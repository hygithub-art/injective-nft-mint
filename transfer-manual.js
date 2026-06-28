const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgSend } = require('cosmjs-types/cosmos/bank/v1beta1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const { PubKey } = require('cosmjs-types/cosmos/crypto/secp256k1/keys');
const https = require('https');
const http = require('http');
require('dotenv').config();

const NETWORK = {
  chainId: 'injective-888',
  rpcUrl: 'https://testnet.sentry.tm.injective.network',
  restUrl: 'https://testnet.sentry.lcd.injective.network',
  prefix: 'inj',
};

async function httpRequest(url, method = 'GET', data = null) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const isHttps = urlObj.protocol === 'https:';
    const lib = isHttps ? https : http;
    
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: method,
      headers: {
        'Content-Type': 'application/json',
      },
    };

    if (data) {
      options.headers['Content-Length'] = Buffer.byteLength(data);
    }

    const req = lib.request(options, (res) => {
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
    console.error('用法: node transfer-manual.js <私钥> <目标地址> <转账金额(INJ)>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const toAddress = args[1];
  const amountInj = parseFloat(args[2]);

  console.log(`\n=== 开始转账 (手动构建) ===`);
  console.log(`网络: ${NETWORK.chainId}`);

  const privateKey = fromHex(privateKeyHex);
  const wallet = await DirectSecp256k1Wallet.fromKey(privateKey, NETWORK.prefix);
  
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  
  console.log(`发送地址: ${senderAddress}`);
  console.log(`目标地址: ${toAddress}`);
  console.log(`转账金额: ${amountInj} INJ`);

  console.log('\n查询账户信息...');
  let accountNumber = 0;
  let sequence = 0;
  
  try {
    const accountInfo = await httpRequest(`${NETWORK.restUrl}/cosmos/auth/v1beta1/accounts/${senderAddress}`);
    console.log('账户信息:', JSON.stringify(accountInfo, null, 2));
    
    if (accountInfo.account) {
      if (accountInfo.account.base_account) {
        accountNumber = parseInt(accountInfo.account.base_account.account_number);
        sequence = parseInt(accountInfo.account.base_account.sequence);
      } else if (accountInfo.account.account_number) {
        accountNumber = parseInt(accountInfo.account.account_number);
        sequence = parseInt(accountInfo.account.sequence);
      }
    }
    console.log(`账户号: ${accountNumber}`);
    console.log(`序列号: ${sequence}`);
  } catch (e) {
    console.error('查询账户信息失败:', e.message);
    process.exit(1);
  }

  const amount = Math.floor(amountInj * 1e18).toString();

  console.log('\n创建转账消息...');
  const sendMsg = MsgSend.fromPartial({
    fromAddress: senderAddress,
    toAddress: toAddress,
    amount: [{ denom: 'inj', amount: amount }],
  });

  const signDoc = {
    chainId: NETWORK.chainId,
    accountNumber: accountNumber,
    sequence: sequence,
    fee: {
      amount: [{ denom: 'inj', amount: '50000000000000000' }],
      gas: '100000',
    },
    msgs: [{
      typeUrl: '/cosmos.bank.v1beta1.MsgSend',
      value: sendMsg,
    }],
    memo: 'Transfer INJ',
  };

  console.log('\n签名交易...');
  const signed = await wallet.signDirect(senderAddress, signDoc);
  
  const txBody = TxBody.fromPartial({
    messages: [Any.fromPartial({
      typeUrl: '/cosmos.bank.v1beta1.MsgSend',
      value: MsgSend.encode(sendMsg).finish(),
    })],
    memo: 'Transfer INJ',
    timeoutHeight: BigInt(0),
  });

  const pubKeyBytes = signed.signature.pub_key.value;
  
  const pubKey = PubKey.fromPartial({
    key: pubKeyBytes,
  });
  
  const authInfo = AuthInfo.fromPartial({
    signerInfos: [{
      publicKey: Any.fromPartial({
        typeUrl: '/cosmos.crypto.secp256k1.PubKey',
        value: PubKey.encode(pubKey).finish(),
      }),
      modeInfo: {
        single: { mode: 1 },
      },
      sequence: BigInt(sequence),
    }],
    fee: {
      amount: [{ denom: 'inj', amount: '50000000000000000' }],
      gasLimit: BigInt(100000),
    },
  });

  const signatureBytes = fromBase64(signed.signature.signature);

  const txRaw = TxRaw.fromPartial({
    bodyBytes: TxBody.encode(txBody).finish(),
    authInfoBytes: AuthInfo.encode(authInfo).finish(),
    signatures: [signatureBytes],
  });

  const txBytes = TxRaw.encode(txRaw).finish();
  const txBase64 = toBase64(txBytes);
  
  console.log('\n交易大小:', txBase64.length, '字符');
  
  console.log('\n广播交易...');
  try {
    const broadcastResult = await httpRequest(`${NETWORK.restUrl}/cosmos/tx/v1beta1/txs`, 'POST', JSON.stringify({
      tx_bytes: txBase64,
      mode: 'BROADCAST_MODE_SYNC',
    }));
    
    console.log('\n广播结果:', JSON.stringify(broadcastResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (broadcastResult.tx_response) {
      const txResponse = broadcastResult.tx_response;
      
      if (txResponse.code === 0) {
        console.log('\n✅ 转账成功!');
        console.log(`交易哈希: ${txResponse.txhash}`);
        console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${txResponse.txhash}`);
      } else {
        console.log('\n=== ❌ 转账失败 ===');
        console.log(`错误代码: ${txResponse.code}`);
        console.log(`错误日志: ${txResponse.raw_log}`);
        process.exit(1);
      }
    } else {
      console.log('\n=== ❌ 广播失败 ===');
      console.log(JSON.stringify(broadcastResult));
      process.exit(1);
    }
  } catch (e) {
    console.error('\n广播错误:', e.message);
    console.error(e.stack);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});