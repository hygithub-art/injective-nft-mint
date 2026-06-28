const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgStoreCode, MsgInstantiateContract } = require('cosmjs-types/cosmwasm/wasm/v1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const https = require('https');
const http = require('http');
const fs = require('fs');
require('dotenv').config();

const NETWORKS = {
  testnet: {
    chainId: 'injective-888',
    rpcUrl: 'http://testnet.tm.injective.network:26657',
    restUrl: 'https://testnet.sentry.lcd.injective.network',
    prefix: 'inj',
    explorer: 'https://testnet.explorer.injective.network',
  },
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

async function fetchAccountInfo(restUrl, address) {
  const url = `${restUrl}/cosmos/auth/v1beta1/accounts/${address}`;
  return await httpRequest(url);
}

async function broadcastTx(restUrl, txBase64) {
  const url = `${restUrl}/cosmos/tx/v1beta1/txs`;
  const data = JSON.stringify({
    tx_bytes: txBase64,
    mode: 'BROADCAST_MODE_SYNC',
  });
  return await httpRequest(url, 'POST', data);
}

async function createWallet(privateKeyHex, prefix) {
  const privateKey = fromHex(privateKeyHex);
  return DirectSecp256k1Wallet.fromKey(privateKey, prefix);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node deploy-cw721-http.js <私钥> <合约名称> <合约符号>');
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

  console.log('\n查询账户信息...');
  let accountNumber = 15527494;
  let sequence = 1;
  
  try {
    const accountInfo = await fetchAccountInfo(network.restUrl, senderAddress);
    if (accountInfo.account && accountInfo.account.base_account) {
      accountNumber = parseInt(accountInfo.account.base_account.account_number);
      sequence = parseInt(accountInfo.account.base_account.sequence);
      console.log(`账户号: ${accountNumber}`);
      console.log(`序列号: ${sequence}`);
    }
  } catch (e) {
    console.log('查询账户信息失败，使用默认值:', e.message);
  }

  console.log('\n加载 CW721 合约字节码...');
  const wasmFilePath = 'cw721-base.wasm';
  if (!fs.existsSync(wasmFilePath)) {
    console.error(`文件不存在: ${wasmFilePath}`);
    process.exit(1);
  }
  const wasmBytecode = fs.readFileSync(wasmFilePath);
  console.log(`字节码大小: ${(wasmBytecode.length / 1024).toFixed(2)} KB`);

  console.log('\n步骤 1: 创建存储合约代码的交易...');
  
  const storeMsg = MsgStoreCode.fromPartial({
    sender: senderAddress,
    wasmByteCode: wasmBytecode,
  });

  const storeSignDoc = {
    chainId: network.chainId,
    accountNumber: accountNumber,
    sequence: sequence,
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gas: '2000000',
    },
    msgs: [{
      typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
      value: storeMsg,
    }],
    memo: 'Deploy CW721 Contract',
  };

  console.log('签名交易...');
  const storeSigned = await wallet.signDirect(senderAddress, storeSignDoc);
  
  console.log('签名内容长度:', storeSigned.signature.signature.length);
  
  const storeTxBody = TxBody.fromPartial({
    messages: [Any.fromPartial({
      typeUrl: '/cosmwasm.wasm.v1.MsgStoreCode',
      value: MsgStoreCode.encode(storeMsg).finish(),
    })],
    memo: 'Deploy CW721 Contract',
    timeoutHeight: BigInt(0),
  });

  const pubKeyBytes = storeSigned.signature.pub_key.value;
  
  const storeAuthInfo = AuthInfo.fromPartial({
    signerInfos: [{
      publicKey: Any.fromPartial({
        typeUrl: '/cosmos.crypto.secp256k1.PubKey',
        value: pubKeyBytes,
      }),
      modeInfo: {
        single: { mode: 1 },
      },
      sequence: BigInt(sequence),
    }],
    fee: {
      amount: [{ denom: 'inj', amount: '500000000000000000' }],
      gasLimit: BigInt(2000000),
    },
  });

  const signatureBytes = fromBase64(storeSigned.signature.signature);

  const storeTxRaw = TxRaw.fromPartial({
    bodyBytes: TxBody.encode(storeTxBody).finish(),
    authInfoBytes: AuthInfo.encode(storeAuthInfo).finish(),
    signatures: [signatureBytes],
  });

  const storeTxBase64 = toBase64(TxRaw.encode(storeTxRaw).finish());
  
  console.log('\n交易大小:', storeTxBase64.length, '字符');
  
  console.log('\n广播交易...');
  try {
    const broadcastResult = await broadcastTx(network.restUrl, storeTxBase64);
    
    console.log('广播结果:', JSON.stringify(broadcastResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (broadcastResult.tx_response && broadcastResult.tx_response.code !== 0) {
      console.log('\n=== ❌ 交易执行失败 ===');
      console.log(`错误代码: ${broadcastResult.tx_response.code}`);
      console.log(`错误日志: ${broadcastResult.tx_response.raw_log}`);
      process.exit(1);
    }
    
    if (broadcastResult.tx_response) {
      const txHash = broadcastResult.tx_response.txhash;
      console.log('\n✅ 交易已广播!');
      console.log(`交易哈希: ${txHash}`);
      console.log(`查看交易: ${network.explorer}/transaction/${txHash}`);
      
      console.log('\n等待区块确认 (10秒)...');
      await new Promise(resolve => setTimeout(resolve, 10000));
      
      console.log('\n查询交易结果...');
      let codeId = 1;
      
      try {
        const txResultUrl = `${network.restUrl}/cosmos/tx/v1beta1/txs/${txHash}`;
        const txResult = await httpRequest(txResultUrl);
        
        if (txResult.tx_response && txResult.tx_response.code === 0) {
          console.log('\n✅ 合约代码存储成功!');
          
          const logs = txResult.tx_response.logs || '';
          const codeIdMatch = logs.match(/"code_id":"([^"]+)"/);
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
          
          const instantiateMsg = MsgInstantiateContract.fromPartial({
            sender: senderAddress,
            admin: '',
            codeId: codeId,
            label: `CW721-${contractName}-${Date.now()}`,
            msg: Buffer.from(JSON.stringify(initMsg)),
            funds: [],
          });

          const instantiateSignDoc = {
            chainId: network.chainId,
            accountNumber: accountNumber,
            sequence: sequence + 1,
            fee: {
              amount: [{ denom: 'inj', amount: '200000000000000000' }],
              gas: '1000000',
            },
            msgs: [{
              typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
              value: instantiateMsg,
            }],
            memo: `Instantiate CW721: ${contractName}`,
          };

          const instantiateSigned = await wallet.signDirect(senderAddress, instantiateSignDoc);
          
          const instantiateTxBody = TxBody.fromPartial({
            messages: [Any.fromPartial({
              typeUrl: '/cosmwasm.wasm.v1.MsgInstantiateContract',
              value: MsgInstantiateContract.encode(instantiateMsg).finish(),
            })],
            memo: `Instantiate CW721: ${contractName}`,
            timeoutHeight: BigInt(0),
          });

          const instantiateAuthInfo = AuthInfo.fromPartial({
            signerInfos: [{
              publicKey: Any.fromPartial({
                typeUrl: '/cosmos.crypto.secp256k1.PubKey',
                value: instantiateSigned.signature.pub_key.value,
              }),
              modeInfo: {
                single: { mode: 1 },
              },
              sequence: BigInt(sequence + 1),
            }],
            fee: {
              amount: [{ denom: 'inj', amount: '200000000000000000' }],
              gasLimit: BigInt(1000000),
            },
          });

          const instantiateSignatureBytes = fromBase64(instantiateSigned.signature.signature);

          const instantiateTxRaw = TxRaw.fromPartial({
            bodyBytes: TxBody.encode(instantiateTxBody).finish(),
            authInfoBytes: AuthInfo.encode(instantiateAuthInfo).finish(),
            signatures: [instantiateSignatureBytes],
          });

          const instantiateTxBase64 = toBase64(TxRaw.encode(instantiateTxRaw).finish());
          
          console.log('\n广播实例化交易...');
          const instantiateBroadcastResult = await broadcastTx(network.restUrl, instantiateTxBase64);
          
          console.log('实例化结果:', JSON.stringify(instantiateBroadcastResult, (key, value) => {
            if (typeof value === 'bigint') return value.toString();
            return value;
          }, 2));
          
          if (instantiateBroadcastResult.tx_response && instantiateBroadcastResult.tx_response.code !== 0) {
            console.log('\n=== ❌ 实例化失败 ===');
            console.log(`错误代码: ${instantiateBroadcastResult.tx_response.code}`);
            console.log(`错误日志: ${instantiateBroadcastResult.tx_response.raw_log}`);
            process.exit(1);
          }
          
          if (instantiateBroadcastResult.tx_response) {
            const instantiateTxHash = instantiateBroadcastResult.tx_response.txhash;
            console.log('\n✅ 实例化交易已广播!');
            console.log(`交易哈希: ${instantiateTxHash}`);
            console.log(`查看交易: ${network.explorer}/transaction/${instantiateTxHash}`);
            
            console.log('\n等待获取合约地址 (8秒)...');
            await new Promise(resolve => setTimeout(resolve, 8000));
            
            try {
              const instantiateTxResultUrl = `${network.restUrl}/cosmos/tx/v1beta1/txs/${instantiateTxHash}`;
              const instantiateTxResult = await httpRequest(instantiateTxResultUrl);
              
              if (instantiateTxResult.tx_response && instantiateTxResult.tx_response.code === 0) {
                console.log('\n=== ✅ 合约部署成功! ===');
                
                const instantiateLogs = instantiateTxResult.tx_response.logs || '';
                console.log('交易日志:', instantiateLogs);
                
                const match = instantiateLogs.match(/"contract_address":"([^"]+)"/);
                if (match) {
                  const contractAddress = match[1];
                  console.log(`合约地址: ${contractAddress}`);
                  
                  const output = {
                    contractAddress,
                    transactionHash: instantiateTxHash,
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
                  console.log(`你现在可以使用此合约地址进行 NFT 铸造`);
                } else {
                  console.log('\n⚠️  无法从交易日志中提取合约地址');
                  console.log('请在浏览器中查看交易详情获取合约地址');
                }
              } else {
                console.log('\n=== ❌ 合约实例化失败 ===');
                if (instantiateTxResult.tx_response) {
                  console.log(`错误日志: ${instantiateTxResult.tx_response.raw_log}`);
                }
                process.exit(1);
              }
            } catch (e) {
              console.log('\n⚠️  查询交易详情失败');
              console.log(`请在浏览器中查看交易详情: ${network.explorer}/transaction/${instantiateTxHash}`);
            }
          } else {
            console.log('\n=== ❌ 广播失败 ===');
            console.log(JSON.stringify(instantiateBroadcastResult));
            process.exit(1);
          }
        } else {
          console.log('\n=== ❌ 交易执行失败 ===');
          if (txResult.tx_response) {
            console.log(`错误日志: ${txResult.tx_response.raw_log}`);
          }
          process.exit(1);
        }
      } catch (e) {
        console.log('\n⚠️  查询交易详情失败:', e.message);
        console.log(`请在浏览器中查看交易详情: ${network.explorer}/transaction/${txHash}`);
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