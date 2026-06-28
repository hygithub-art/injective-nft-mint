const { MsgBroadcasterWithPk, MsgStoreCode, MsgInstantiateContract } = require('@injectivelabs/sdk-ts');
const { Network } = require('@injectivelabs/networks');
const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex } = require('@cosmjs/encoding');
const fs = require('fs');
require('dotenv').config();

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-injective-v5.js <私钥> <合约名称> <合约符号>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];

  console.log(`\n=== 开始部署 CW721 合约 ===`);
  console.log(`网络: ${Network.Testnet}`);

  const privateKey = fromHex(privateKeyHex);
  
  const wallet = await DirectSecp256k1Wallet.fromKey(privateKey, 'inj');
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  console.log(`钱包地址: ${senderAddress}`);

  console.log('\n创建 MsgBroadcasterWithPk...');
  const broadcaster = new MsgBroadcasterWithPk({
    network: Network.Testnet,
    privateKey: privateKey,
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
    const storeMsg = MsgStoreCode.fromJSON({
      sender: senderAddress,
      wasmByteCode: wasmBytecode.toString('base64'),
    });

    console.log('MsgStoreCode 创建成功');
    
    console.log('广播交易...');
    const storeTx = await broadcaster.broadcast({
      msgs: [storeMsg],
      memo: 'Deploy CW721 Contract',
    });
    
    console.log('\n存储交易结果:', JSON.stringify(storeTx, (key, value) => {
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
    
    const log = storeTx.log || '';
    const codeIdMatch = log.match(/"code_id":"([^"]+)"/);
    let codeId = 1;
    if (codeIdMatch) {
      codeId = parseInt(codeIdMatch[1]);
    }
    console.log(`代码 ID: ${codeId}`);
    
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
      codeId: codeId,
      label: `CW721-${contractName}-${Date.now()}`,
      msg: Buffer.from(JSON.stringify(initMsg)).toString('base64'),
      funds: [],
    });

    console.log('MsgInstantiateContract 创建成功');
    
    console.log('广播实例化交易...');
    const instantiateTx = await broadcaster.broadcast({
      msgs: [instantiateMsg],
      memo: `Instantiate CW721: ${contractName}`,
    });
    
    console.log('\n实例化交易结果:', JSON.stringify(instantiateTx, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (instantiateTx.code === 0) {
      console.log('\n=== ✅ 合约部署成功! ===');
      console.log(`交易哈希: ${instantiateTx.hash}`);
      
      const instantiateLog = instantiateTx.log || '';
      const match = instantiateLog.match(/"contract_address":"([^"]+)"/);
      if (match) {
        const contractAddress = match[1];
        console.log(`合约地址: ${contractAddress}`);
        
        const output = {
          contractAddress,
          transactionHash: instantiateTx.hash,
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
        console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${instantiateTx.hash}`);
        console.log(`你现在可以使用此合约地址进行 NFT 铸造`);
      } else {
        console.log('\n⚠️  无法从交易日志中提取合约地址');
        console.log('请在浏览器中查看交易详情获取合约地址');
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