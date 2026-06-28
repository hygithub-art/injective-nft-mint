const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { SigningStargateClient, AminoTypes, makeCosmoshubPath } = require('@cosmjs/stargate');
const { cosmwasmTypes } = require('@cosmjs/cosmwasm-stargate');
const { fromHex, toBase64 } = require('@cosmjs/encoding');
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
    console.error('用法: node deploy-cw721-v25.js <私钥> <合约名称> <合约符号>');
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

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  console.log('\n创建 SigningStargateClient...');
  
  let client;
  try {
    client = await SigningStargateClient.connectWithSigner(network.rpcUrl, wallet, {
      aminoTypes: new AminoTypes({
        ...cosmwasmTypes,
      }),
    });
    console.log('✅ 连接成功!');
  } catch (e) {
    console.log('❌ 连接失败:', e.message);
    process.exit(1);
  }

  console.log('\n查询余额...');
  let balance;
  try {
    balance = await client.getBalance(senderAddress, 'inj');
    console.log(`余额: ${balance.amount} INJ`);
    
    const balanceNum = parseFloat(balance.amount);
    if (balanceNum < 1000000000000000000) {
      console.log('\n⚠️  余额不足! 部署合约需要至少 1 INJ');
      console.log(`测试网水龙头: https://faucet.injective.network/`);
      console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试代币`);
      process.exit(1);
    }
  } catch (e) {
    console.log('查询余额失败:', e.message);
    process.exit(1);
  }

  console.log('\n步骤 1: 存储合约代码...');
  
  try {
    console.log('构建交易...');
    
    const storeMsg = {
      typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
      value: {
        sender: senderAddress,
        wasmByteCode: wasmBytecode,
      },
    };

    const fee = {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    };

    console.log('签名交易...');
    
    const signed = await wallet.sign(senderAddress, {
      chainId: network.chainId,
      accountNumber: 0,
      sequence: 0,
      fee,
      msgs: [storeMsg],
      memo: 'Deploy CW721 Contract',
    });

    console.log('签名完成');
    console.log('签名类型:', typeof signed.signature);
    console.log('签名长度:', signed.signature ? signed.signature.length : 0);
    
    console.log('广播交易...');
    
    const txBytes = toBase64(signed.signedTx);
    
    console.log('交易大小:', txBytes.length);
    
    const result = curlRpc(network.rpcUrl, 'broadcast_tx_async', { tx: txBytes });
    console.log('结果:', JSON.stringify(result, null, 2));
    
    if (result.error) {
      console.log('\n=== ❌ 广播失败 ===');
      console.log(`错误代码: ${result.error.code}`);
      console.log(`错误信息: ${result.error.message}`);
      if (result.error.data) {
        console.log(`错误详情: ${result.error.data}`);
      }
      process.exit(1);
    }
    
    console.log('\n✅ 交易已广播!');
    console.log(`交易哈希: ${result.result.hash}`);
    
    console.log('\n等待区块确认...');
    execSync('sleep 10');
    
  } catch (e) {
    console.error('\n错误:', e.message);
    console.error(e.stack);
    process.exit(1);
  }
  
  console.log('\n✅ 合约代码存储成功!');
  
  console.log('\n步骤 2: 实例化合约...');
  const initMsg = {
    name: contractName,
    symbol: contractSymbol,
    minter: senderAddress,
    token_uri_prefix: '',
  };
  
  try {
    const instantiateMsg = {
      typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
      value: {
        sender: senderAddress,
        admin: '',
        codeId: 1,
        label: `CW721-${contractName}-${Date.now()}`,
        msg: Buffer.from(JSON.stringify(initMsg)).toString('base64'),
        funds: [],
      },
    };

    const fee = {
      amount: [{ denom: 'inj', amount: '200000000000000000' }],
      gas: '1000000',
    };

    const signed = await wallet.sign(senderAddress, {
      chainId: network.chainId,
      accountNumber: 0,
      sequence: 1,
      fee,
      msgs: [instantiateMsg],
      memo: `Instantiate CW721: ${contractName}`,
    });

    const txBytes = toBase64(signed.signedTx);
    
    const result = curlRpc(network.rpcUrl, 'broadcast_tx_async', { tx: txBytes });
    console.log('实例化结果:', JSON.stringify(result, null, 2));
    
    if (result.error) {
      console.log('\n=== ❌ 实例化失败 ===');
      console.log(`错误代码: ${result.error.code}`);
      console.log(`错误信息: ${result.error.message}`);
      if (result.error.data) {
        console.log(`错误详情: ${result.error.data}`);
      }
      process.exit(1);
    }
    
    const instantiateTxHash = result.result.hash;
    console.log('\n✅ 实例化交易已广播!');
    console.log(`交易哈希: ${instantiateTxHash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${instantiateTxHash}`);
    
    console.log('\n等待获取合约地址...');
    execSync('sleep 8');
    
    try {
      const txResult = curlRpc(network.rpcUrl, 'tx', { hash: instantiateTxHash, prove: false });
      
      if (txResult.result && txResult.result.tx_result && txResult.result.tx_result.code === 0) {
        console.log('\n=== ✅ 合约部署成功! ===');
        
        const log = txResult.result.tx_result.log;
        const match = log.match(/"contract_address":"([^"]+)"/);
        if (match) {
          const contractAddress = match[1];
          console.log(`合约地址: ${contractAddress}`);
          
          const output = {
            contractAddress,
            transactionHash: instantiateTxHash,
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
      } else {
        console.log('\n=== ❌ 合约实例化失败 ===');
        if (txResult.result && txResult.result.tx_result) {
          console.log(`错误日志: ${txResult.result.tx_result.log}`);
        }
        process.exit(1);
      }
    } catch (e) {
      console.log('\n⚠️  查询交易详情失败');
      console.log(`请在浏览器中查看交易详情: ${network.explorer}/transaction/${instantiateTxHash}`);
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