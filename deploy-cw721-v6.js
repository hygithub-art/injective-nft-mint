const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64 } = require('@cosmjs/encoding');
const { StargateClient } = require('@cosmjs/stargate');
const { execSync } = require('child_process');
const fs = require('fs');
require('dotenv').config();

const NETWORKS = {
  testnet: {
    chainId: 'injective-888',
    rpcUrl: 'http://testnet.sentry.tm.injective.network:26657',
    lcdUrl: 'https://testnet-api.injective.network',
    prefix: 'inj',
    explorer: 'https://testnet.explorer.injective.network',
  },
};

async function createWallet(privateKeyHex, prefix) {
  const privateKey = fromHex(privateKeyHex);
  return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
}

function broadcastTxWithCurl(rpcUrl, txBase64) {
  const cmd = `curl -X POST "${rpcUrl}" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"broadcast_tx_sync","params":{"tx":"${txBase64}"}}'`;
  const result = execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 15000 });
  const parsed = JSON.parse(result);
  
  if (parsed.error) {
    throw new Error(`RPC Error: ${parsed.error.message}`);
  }
  
  return parsed.result;
}

async function deployContract(privateKeyHex, network) {
  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

  console.log('\n连接到 StargateClient...');
  const client = await StargateClient.connect(network.rpcUrl);
  console.log('✅ 连接成功!');

  console.log('\n获取账户信息...');
  const account = await client.getAccount(senderAddress);
  if (!account) {
    console.log('\n⚠️  账户不存在!');
    console.log(`请先访问水龙头获取测试代币: https://faucet.injective.network/`);
    process.exit(1);
  }

  console.log(`账户序号: ${account.accountNumber}, 交易序号: ${account.sequence}`);

  const balance = await client.getBalance(senderAddress, 'inj');
  console.log(`余额: ${balance.amount} INJ`);

  const balanceNum = parseFloat(balance.amount);
  if (balanceNum < 1000000000000000000) {
    console.log('\n⚠️  余额不足! 部署合约需要至少 1 INJ');
    console.log(`测试网水龙头: https://faucet.injective.network/`);
    console.log(`请将地址 ${senderAddress} 粘贴到水龙头获取测试代币`);
    process.exit(1);
  }

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  const wasmBase64 = toBase64(wasmBytecode);
  
  const storeMsg = {
    typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
    value: {
      sender: senderAddress,
      wasm_byte_code: wasmBase64,
    },
  };

  const signDoc = {
    chainId: network.chainId,
    accountNumber: account.accountNumber,
    sequence: account.sequence,
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    },
    msgs: [storeMsg],
    memo: 'Deploy CW721 Contract',
  };

  console.log('\n签名交易...');
  const signedTx = await wallet.sign(senderAddress, signDoc);
  const txBase64 = toBase64(signedTx.signedBytes);
  
  console.log('\n广播交易 (使用 curl)...');
  const result = broadcastTxWithCurl(network.rpcUrl, txBase64);

  return { result, accountNumber: account.accountNumber, sequence: account.sequence };
}

async function instantiateContract(privateKeyHex, network, codeId, initMsg, accountNumber, sequence) {
  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;

  const initMsgBase64 = toBase64(Buffer.from(JSON.stringify(initMsg)));
  
  const instantiateMsg = {
    typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
    value: {
      sender: senderAddress,
      admin: '',
      code_id: codeId.toString(),
      label: `CW721-${initMsg.name}-${Date.now()}`,
      msg: initMsgBase64,
      funds: [],
    },
  };

  const signDoc = {
    chainId: network.chainId,
    accountNumber,
    sequence: sequence + 1,
    fee: {
      amount: [{ denom: 'inj', amount: '200000000000000000' }],
      gas: '1000000',
    },
    msgs: [instantiateMsg],
    memo: `Instantiate CW721: ${initMsg.name}`,
  };

  const signedTx = await wallet.sign(senderAddress, signDoc);
  const txBase64 = toBase64(signedTx.signedBytes);
  
  return broadcastTxWithCurl(network.rpcUrl, txBase64);
}

async function getCodeId(network) {
  try {
    const result = execSync(`curl -s "${network.lcdUrl}/cosmwasm/wasm/v1/codes"`, { encoding: 'utf-8', timeout: 10000 });
    const parsed = JSON.parse(result);
    if (parsed.codes && parsed.codes.length > 0) {
      const codes = parsed.codes.map(c => parseInt(c.code_id));
      return Math.max(...codes);
    }
    return 1;
  } catch (e) {
    return 1;
  }
}

async function getContractAddress(network, txHash) {
  try {
    const result = execSync(`curl -s "${network.lcdUrl}/cosmos/tx/v1beta1/txs/${txHash}"`, { encoding: 'utf-8', timeout: 15000 });
    const parsed = JSON.parse(result);
    if (parsed.tx_response && parsed.tx_response.logs) {
      for (const log of parsed.tx_response.logs) {
        if (log.events) {
          for (const event of log.events) {
            if (event.type === 'instantiate') {
              for (const attr of event.attributes) {
                if (attr.key === 'contract_address') {
                  return attr.value;
                }
              }
            }
          }
        }
      }
    }
  } catch (e) {
    console.log('获取合约地址失败:', e.message);
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-v6.js <私钥> <合约名称> <合约符号> [testnet]');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractName = args[1];
  const contractSymbol = args[2];
  const networkName = args[3] || 'testnet';

  const network = NETWORKS[networkName];
  if (!network) {
    console.error(`未知网络: ${networkName}`);
    process.exit(1);
  }

  console.log(`\n=== 开始部署 CW721 合约 ===`);
  console.log(`网络: ${network.chainId}`);

  const wallet = await createWallet(privateKeyHex, network.prefix);
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  console.log(`钱包地址: ${senderAddress}`);

  if (networkName === 'testnet') {
    console.log(`\n💧 测试网水龙头: https://faucet.injective.network/`);
    console.log(`请确保地址 ${senderAddress} 有足够的测试 INJ`);
  }

  console.log('\n步骤 1: 存储合约代码...');
  const { result: storeResult, accountNumber, sequence } = await deployContract(privateKeyHex, network);

  console.log('\n存储结果:', JSON.stringify(storeResult, null, 2));

  if (storeResult.code !== 0) {
    console.log('\n=== ❌ 合约代码存储失败 ===');
    console.log(`错误信息: ${storeResult.raw_log}`);
    process.exit(1);
  }

  console.log('\n✅ 合约代码存储成功!');
  
  console.log('\n等待区块确认...');
  execSync('sleep 8');

  const codeId = await getCodeId(network);
  console.log(`\n获取到代码ID: ${codeId}`);

  console.log('\n步骤 2: 实例化合约...');
  const initMsg = {
    name: contractName,
    symbol: contractSymbol,
    minter: senderAddress,
    token_uri_prefix: '',
  };

  const instantiateResult = await instantiateContract(privateKeyHex, network, codeId, initMsg, accountNumber, sequence);

  console.log('\n实例化结果:', JSON.stringify(instantiateResult, null, 2));

  if (instantiateResult.code === 0) {
    console.log('\n=== ✅ 合约部署成功! ===');
    console.log(`交易哈希: ${instantiateResult.hash}`);
    console.log(`查看交易: ${network.explorer}/transaction/${instantiateResult.hash}`);
    
    console.log('\n等待获取合约地址...');
    execSync('sleep 5');
    
    const contractAddress = await getContractAddress(network, instantiateResult.hash);
    if (contractAddress) {
      console.log(`合约地址: ${contractAddress}`);
      
      const output = {
        contractAddress,
        transactionHash: instantiateResult.hash,
        network: networkName,
        chainId: network.chainId,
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
    console.log(`错误信息: ${instantiateResult.raw_log}`);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});