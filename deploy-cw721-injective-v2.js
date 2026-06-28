const { TxClient, ChainGrpcWasmApi, getInjectiveSignerAddress } = require('@injectivelabs/sdk-ts');
const { Network, getNetworkEndpoints } = require('@injectivelabs/networks');
const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex } = require('@cosmjs/encoding');
const fs = require('fs');
require('dotenv').config();

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-injective-v2.js <私钥> <合约名称> <合约符号>');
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
  const injectiveAddress = accounts[0].address;
  
  console.log(`钱包地址: ${injectiveAddress}`);

  console.log('\n创建 TxClient...');
  const txClient = await TxClient.create({
    network,
    privateKey,
  });

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  console.log('\n步骤 1: 存储合约代码...');
  
  try {
    const storeTx = await txClient.cosmwasm.storeCode({
      sender: injectiveAddress,
      wasmByteCode: wasmBytecode,
    });
    
    console.log('\n存储交易已发送!');
    console.log(`交易哈希: ${storeTx.hash}`);
    
    console.log('\n等待交易确认...');
    const storeResult = await storeTx.wait();
    
    console.log('\n存储结果:', JSON.stringify(storeResult, null, 2));
    
    if (storeResult.code !== 0) {
      console.log('\n=== ❌ 合约代码存储失败 ===');
      console.log(`错误日志: ${storeResult.rawLog}`);
      process.exit(1);
    }
    
    console.log('\n✅ 合约代码存储成功!');
    
    console.log('\n步骤 2: 实例化合约...');
    const initMsg = {
      name: contractName,
      symbol: contractSymbol,
      minter: injectiveAddress,
      token_uri_prefix: '',
    };
    
    const instantiateTx = await txClient.cosmwasm.instantiate({
      sender: injectiveAddress,
      codeId: 1,
      label: `CW721-${contractName}-${Date.now()}`,
      msg: initMsg,
      funds: [],
      admin: '',
    });
    
    console.log('\n实例化交易已发送!');
    console.log(`交易哈希: ${instantiateTx.hash}`);
    
    console.log('\n等待交易确认...');
    const instantiateResult = await instantiateTx.wait();
    
    console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));
    
    if (instantiateResult.code === 0) {
      console.log('\n=== ✅ 合约部署成功! ===');
      console.log(`交易哈希: ${instantiateTx.hash}`);
      
      const contractAddress = instantiateResult.contractAddress;
      if (contractAddress) {
        console.log(`合约地址: ${contractAddress}`);
        
        const output = {
          contractAddress,
          transactionHash: instantiateTx.hash,
          network: 'testnet',
          chainId: 'injective-888',
          name: contractName,
          symbol: contractSymbol,
          minter: injectiveAddress,
        };
        fs.writeFileSync('contract-deployed.json', JSON.stringify(output, null, 2));
        console.log('\n结果已保存到 contract-deployed.json');
        
        console.log('\n=== ⚠️ 重要提示 ===');
        console.log(`请保存合约地址: ${contractAddress}`);
        console.log(`你现在可以使用此合约地址进行 NFT 铸造`);
      }
    } else {
      console.log('\n=== ❌ 合约实例化失败 ===');
      console.log(`错误日志: ${instantiateResult.rawLog}`);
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