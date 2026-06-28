const { MsgBroadcasterWithPk, MsgSend, PrivateKey } = require('@injectivelabs/sdk-ts');
const { Network, getNetworkEndpoints } = require('@injectivelabs/networks');
const { ChainGrpcAuthApi } = require('@injectivelabs/sdk-ts');
const https = require('https');
const http = require('http');
require('dotenv').config();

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
    console.error('用法: node transfer-sdk-fixed.js <私钥> <目标地址> <转账金额(INJ)>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const toAddress = args[1];
  const amountInj = parseFloat(args[2]);

  console.log(`\n=== 开始转账 (Injective SDK) ===`);
  console.log(`网络: ${Network.Testnet}`);

  const endpoints = getNetworkEndpoints(Network.Testnet);

  const balanceAddress = 'inj15jde742x9p3luj6cn3q2gq7h5wxcdde94hx6vq';
  console.log(`使用有余额的地址查询账户信息: ${balanceAddress}`);

  console.log('\n查询账户信息...');
  let accountDetails = null;
  
  try {
    const accountInfo = await httpRequest(`${endpoints.rest}/cosmos/auth/v1beta1/accounts/${balanceAddress}`);
    if (accountInfo.account && accountInfo.account.base_account) {
      accountDetails = {
        accountNumber: parseInt(accountInfo.account.base_account.account_number),
        sequence: parseInt(accountInfo.account.base_account.sequence),
        address: accountInfo.account.base_account.address,
      };
      console.log(`账户号: ${accountDetails.accountNumber}`);
      console.log(`序列号: ${accountDetails.sequence}`);
      console.log(`地址: ${accountDetails.address}`);
    }
  } catch (e) {
    console.error('查询账户信息失败:', e.message);
    process.exit(1);
  }

  const broadcaster = new MsgBroadcasterWithPk({
    network: Network.Testnet,
    privateKey: privateKeyHex,
  });

  const amount = Math.floor(amountInj * 1e18).toString();
  
  console.log(`转账金额: ${amount} wei`);

  const sendMsg = MsgSend.fromJSON({
    srcInjectiveAddress: balanceAddress,
    dstInjectiveAddress: toAddress,
    amount: [
      {
        denom: 'inj',
        amount: amount,
      },
    ],
  });

  console.log('MsgSend 创建成功');
  console.log(`发送地址: ${sendMsg.params.srcInjectiveAddress}`);
  console.log(`目标地址: ${sendMsg.params.dstInjectiveAddress}`);
  
  try {
    console.log('\n广播交易...');
    const tx = await broadcaster.broadcast({
      msgs: [sendMsg],
      memo: 'Transfer INJ',
    }, accountDetails);
    
    console.log('\n交易结果:', JSON.stringify(tx, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (tx.code === 0) {
      console.log('\n✅ 转账成功!');
      console.log(`交易哈希: ${tx.hash}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${tx.hash}`);
    } else {
      console.log('\n=== ❌ 转账失败 ===');
      console.log(`错误日志: ${tx.rawLog}`);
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