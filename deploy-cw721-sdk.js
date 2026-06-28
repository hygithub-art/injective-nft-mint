const { MsgBroadcasterWithPk, MsgStoreCode, MsgInstantiateContract } = require('@injectivelabs/sdk-ts');
const { Network, getNetworkEndpoints } = require('@injectivelabs/networks');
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
    console.error('用法: node deploy-cw721-sdk.js <私钥> <合约名称> <合约符号>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];

  console.log(`\n=== 开始部署 CW721 合约 (Injective SDK) ===`);
  console.log(`网络: ${Network.Testnet}`);

  const endpoints = getNetworkEndpoints(Network.Testnet);
  
  const balanceAddress = 'inj15jde742x9p3luj6cn3q2gq7h5wxcdde94hx6vq';
  
  console.log(`使用地址: ${balanceAddress}`);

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
    }
  } catch (e) {
    console.error('查询账户信息失败:', e.message);
    process.exit(1);
  }

  console.log('\n查询余额...');
  try {
    const balanceInfo = await httpRequest(`${endpoints.rest}/cosmos/bank/v1beta1/balances/${balanceAddress}`);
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

  const broadcaster = new MsgBroadcasterWithPk({
    network: Network.Testnet,
    privateKey: privateKeyHex,
  });

  console.log('\n步骤 1: 存储合约代码...');
  
  const storeMsg = new MsgStoreCode({
    sender: balanceAddress,
    wasmByteCode: wasmBytecode,
  });

  try {
    console.log('广播存储交易...');
    const storeTx = await broadcaster.broadcast({
      msgs: [storeMsg],
      memo: 'Store CW721 Contract',
    }, accountDetails);
    
    console.log('\n存储结果:', JSON.stringify(storeTx, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (storeTx.code !== 0) {
      console.log('\n=== ❌ 合约代码存储失败 ===');
      console.log(`错误日志: ${storeTx.rawLog}`);
      process.exit(1);
    }
    
    console.log('\n✅ 合约代码存储成功!');
    console.log(`交易哈希: ${storeTx.hash}`);
    
    console.log('\n等待区块确认...');
    await new Promise(r => setTimeout(r, 8000));
    
    console.log('\n查询 codeId...');
    let codeId = 0;
    try {
      const txResult = await httpRequest(`${endpoints.rest}/cosmos/tx/v1beta1/txs/${storeTx.hash}`);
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
      console.log('查询 codeId 失败，使用默认值:', e.message);
      codeId = 1;
    }

    console.log('\n步骤 2: 实例化合约...');
    
    const initMsg = {
      name: contractName,
      symbol: contractSymbol,
      minter: balanceAddress,
      token_uri_prefix: '',
    };
    
    const instantiateMsg = MsgInstantiateContract.fromJSON({
      sender: balanceAddress,
      admin: '',
      codeId: codeId.toString(),
      label: `CW721-${contractName}-${Date.now()}`,
      msg: Buffer.from(JSON.stringify(initMsg)).toString('base64'),
      funds: [],
    });

    accountDetails.sequence += 1;
    
    console.log('广播实例化交易...');
    const instantiateTx = await broadcaster.broadcast({
      msgs: [instantiateMsg],
      memo: `Instantiate CW721: ${contractName}`,
    }, accountDetails);
    
    console.log('\n实例化结果:', JSON.stringify(instantiateTx, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (instantiateTx.code === 0) {
      console.log('\n=== ✅ 合约部署成功! ===');
      console.log(`交易哈希: ${instantiateTx.hash}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${instantiateTx.hash}`);
      
      console.log('\n等待获取合约地址...');
      await new Promise(r => setTimeout(r, 5000));
      
      try {
        const txResult = await httpRequest(`${endpoints.rest}/cosmos/tx/v1beta1/txs/${instantiateTx.hash}`);
        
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
                transactionHash: instantiateTx.hash,
                network: 'testnet',
                chainId: 'injective-888',
                name: contractName,
                symbol: contractSymbol,
                minter: balanceAddress,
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
        console.log(`请在浏览器中查看交易详情: https://testnet.explorer.injective.network/transaction/${instantiateTx.hash}`);
      }
    } else {
      console.log('\n=== ❌ 合约实例化失败 ===');
      console.log(`错误日志: ${instantiateTx.rawLog}`);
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