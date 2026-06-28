const { DirectSecp256k1Wallet, Registry } = require('@cosmjs/proto-signing');
const { SigningCosmWasmClient } = require('@cosmjs/cosmwasm-stargate');
const { fromHex } = require('@cosmjs/encoding');
const { Any } = require('cosmjs-types/google/protobuf/any');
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

function injectiveAccountParser(account) {
  if (account.typeUrl === '/injective.types.v1beta1.EthAccount') {
    try {
      const decoded = Any.unpack(account, {
        typeUrl: '/injective.types.v1beta1.EthAccount',
        value: account.value,
      });
      return {
        address: decoded.address || '',
        pubkey: decoded.pubKey || null,
        accountNumber: decoded.accountNumber || 0,
        sequence: decoded.sequence || 0,
      };
    } catch (e) {
      console.log('解析 EthAccount 失败:', e.message);
      return {
        address: '',
        pubkey: null,
        accountNumber: 0,
        sequence: 0,
      };
    }
  }
  throw new Error(`Unsupported type: '${account.typeUrl}'`);
}

async function createWallet(privateKeyHex, prefix) {
  const privateKey = fromHex(privateKeyHex);
  return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v27.js <私钥> <合约名称> <合约符号>');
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

  console.log('\n创建 SigningCosmWasmClient...');
  
  let client;
  try {
    client = await SigningCosmWasmClient.connectWithSigner(network.rpcUrl, wallet, {
      accountParser: injectiveAccountParser,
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

  console.log('\n步骤 1: 上传合约代码...');
  
  try {
    const uploadFee = {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    };

    console.log('上传中...');
    const uploadResult = await client.upload(senderAddress, wasmBytecode, uploadFee, 'Upload CW721 Contract');
    
    console.log('\n上传结果:', JSON.stringify(uploadResult, null, 2));
    
    if (uploadResult.code !== 0) {
      console.log('\n=== ❌ 合约代码上传失败 ===');
      console.log(`错误日志: ${uploadResult.rawLog}`);
      process.exit(1);
    }
    
    const codeId = uploadResult.codeId;
    console.log(`\n✅ 合约代码上传成功!`);
    console.log(`代码 ID: ${codeId}`);
    
    console.log('\n步骤 2: 实例化合约...');
    const initMsg = {
      name: contractName,
      symbol: contractSymbol,
      minter: senderAddress,
      token_uri_prefix: '',
    };
    
    const instantiateFee = {
      amount: [{ denom: 'inj', amount: '200000000000000000' }],
      gas: '1000000',
    };

    const instantiateResult = await client.instantiate(
      senderAddress,
      codeId,
      initMsg,
      `CW721-${contractName}-${Date.now()}`,
      instantiateFee,
      {
        memo: `Instantiate CW721: ${contractName}`,
      }
    );
    
    console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));
    
    if (instantiateResult.code === 0) {
      console.log('\n=== ✅ 合约部署成功! ===');
      console.log(`交易哈希: ${instantiateResult.transactionHash}`);
      
      const contractAddress = instantiateResult.contractAddress;
      if (contractAddress) {
        console.log(`合约地址: ${contractAddress}`);
        
        const output = {
          contractAddress,
          transactionHash: instantiateResult.transactionHash,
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
        console.log(`查看交易: ${network.explorer}/transaction/${instantiateResult.transactionHash}`);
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