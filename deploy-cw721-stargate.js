const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { SigningCosmWasmClient } = require('@cosmjs/cosmwasm-stargate');
const { fromHex, toBase64 } = require('@cosmjs/encoding');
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
    console.error('用法: node deploy-cw721-stargate.js <私钥> <合约名称> <合约符号>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];

  console.log(`\n=== 开始部署 CW721 合约 (Stargate) ===`);
  
  const rpcUrl = 'https://testnet.sentry.tm.injective.network';
  const restUrl = 'https://testnet.sentry.lcd.injective.network';
  const chainId = 'injective-888';
  const prefix = 'inj';
  
  console.log(`网络: ${chainId}`);

  const wallet = await DirectSecp256k1Wallet.fromKey(fromHex(privateKeyHex), prefix);
  const [sender] = await wallet.getAccounts();
  const senderAddress = sender.address;
  
  console.log(`钱包地址: ${senderAddress}`);

  console.log('\n查询账户信息...');
  try {
    const accountInfo = await httpRequest(`${restUrl}/cosmos/auth/v1beta1/accounts/${senderAddress}`);
    if (accountInfo.account && accountInfo.account.base_account) {
      console.log(`账户号: ${accountInfo.account.base_account.account_number}`);
      console.log(`序列号: ${accountInfo.account.base_account.sequence}`);
    }
  } catch (e) {
    console.error('查询账户信息失败:', e.message);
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

  console.log('\n创建 SigningCosmWasmClient...');
  const client = await SigningCosmWasmClient.connectWithSigner(rpcUrl, wallet, {
    prefix: prefix,
  });

  console.log('\n步骤 1: 存储合约代码...');
  
  try {
    const storeResult = await client.upload(
      senderAddress,
      wasmBytecode,
      'auto',
      {
        memo: 'Upload CW721 Contract',
        gasLimit: 2000000,
      }
    );
    
    console.log('\n存储结果:', JSON.stringify(storeResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (storeResult.code !== undefined && storeResult.code !== 0) {
      console.log('\n=== ❌ 合约代码存储失败 ===');
      console.log(`错误日志: ${storeResult.rawLog}`);
      process.exit(1);
    }
    
    console.log('\n✅ 合约代码存储成功!');
    console.log(`交易哈希: ${storeResult.transactionHash}`);
    console.log(`Code ID: ${storeResult.codeId}`);

    console.log('\n步骤 2: 实例化合约...');
    
    const initMsg = {
      name: contractName,
      symbol: contractSymbol,
      minter: senderAddress,
      token_uri_prefix: '',
    };
    
    const instantiateResult = await client.instantiate(
      senderAddress,
      storeResult.codeId,
      initMsg,
      `CW721-${contractName}-${Date.now()}`,
      'auto',
      {
        memo: `Instantiate CW721: ${contractName}`,
        gasLimit: 2000000,
        admin: '',
      }
    );
    
    console.log('\n实例化结果:', JSON.stringify(instantiateResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (instantiateResult.code !== undefined && instantiateResult.code !== 0) {
      console.log('\n=== ❌ 合约实例化失败 ===');
      console.log(`错误日志: ${instantiateResult.rawLog}`);
      process.exit(1);
    }
    
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`交易哈希: ${instantiateResult.transactionHash}`);
    console.log(`合约地址: ${instantiateResult.contractAddress}`);
    console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${instantiateResult.transactionHash}`);
    
    const output = {
      contractAddress: instantiateResult.contractAddress,
      transactionHash: instantiateResult.transactionHash,
      network: 'testnet',
      chainId: 'injective-888',
      name: contractName,
      symbol: contractSymbol,
      minter: senderAddress,
    };
    fs.writeFileSync('contract-deployed.json', JSON.stringify(output, null, 2));
    console.log('\n结果已保存到 contract-deployed.json');
    
    console.log('\n=== ⚠️ 重要提示 ===');
    console.log(`请保存合约地址: ${instantiateResult.contractAddress}`);
    console.log(`你现在可以使用此合约地址进行 NFT 铸造`);
    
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