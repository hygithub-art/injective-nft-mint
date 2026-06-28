const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo, SignerInfo, Fee } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgExecuteContract } = require('cosmjs-types/cosmwasm/wasm/v1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const { PubKey } = require('cosmjs-types/cosmos/crypto/secp256k1/keys');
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

async function queryContract(contractAddress, queryMsg) {
  const restUrl = 'https://testnet.sentry.lcd.injective.network';
  const queryData = Buffer.from(JSON.stringify(queryMsg)).toString('base64');
  
  const url = `${restUrl}/cosmwasm/wasm/v1/contract/${contractAddress}/smart/${queryData}`;
  const result = await httpRequest(url);
  
  if (result.data && typeof result.data === 'object') {
    return result.data;
  } else if (result.data && typeof result.data === 'string') {
    return JSON.parse(Buffer.from(result.data, 'base64').toString());
  }
  
  return result;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node mint-nft.js <私钥> <合约地址> <tokenId> [tokenUri] [owner]');
    console.error('示例: node mint-nft.js "私钥" "inj1xxx..." "1" "https://example.com/token1.json"');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const contractAddress = args[1];
  const tokenId = args[2];
  const tokenUri = args[3] || '';
  const owner = args[4] || '';

  console.log(`\n=== 铸造 NFT ===`);
  
  const restUrl = 'https://testnet.sentry.lcd.injective.network';
  const chainId = 'injective-888';
  
  console.log(`网络: ${chainId}`);

  const wallet = await DirectSecp256k1Wallet.fromKey(fromHex(privateKeyHex), 'inj');
  const [sender] = await wallet.getAccounts();
  const senderAddress = sender.address;
  
  console.log(`钱包地址: ${senderAddress}`);
  console.log(`合约地址: ${contractAddress}`);
  console.log(`Token ID: ${tokenId}`);
  console.log(`Token URI: ${tokenUri}`);
  if (owner) {
    console.log(`所有者: ${owner}`);
  }

  console.log('\n查询账户信息...');
  let accountNumber, sequence, pubKeyType, pubKeyBase64;
  
  try {
    const accountInfo = await httpRequest(`${restUrl}/cosmos/auth/v1beta1/accounts/${senderAddress}`);
    if (accountInfo.account && accountInfo.account.base_account) {
      accountNumber = parseInt(accountInfo.account.base_account.account_number);
      sequence = parseInt(accountInfo.account.base_account.sequence);
      
      if (accountInfo.account.base_account.pub_key) {
        pubKeyType = accountInfo.account.base_account.pub_key['@type'];
        pubKeyBase64 = accountInfo.account.base_account.pub_key.key;
      }
      
      console.log(`账户号: ${accountNumber}`);
      console.log(`序列号: ${sequence}`);
    }
  } catch (e) {
    console.error('查询账户信息失败:', e.message);
    process.exit(1);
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

  console.log('\n查询合约信息...');
  try {
    const contractInfo = await queryContract(contractAddress, { contract_info: {} });
    console.log(`合约名称: ${contractInfo.name}`);
    console.log(`合约符号: ${contractInfo.symbol}`);
  } catch (e) {
    console.error('查询合约失败:', e.message);
  }

  console.log('\n构建 mint 消息...');
  
  const mintMsg = {
    mint: {
      token_id: tokenId,
      owner: owner || senderAddress,
      ...(tokenUri && { token_uri: tokenUri }),
    },
  };

  const executeMsg = MsgExecuteContract.fromPartial({
    sender: senderAddress,
    contract: contractAddress,
    msg: Buffer.from(JSON.stringify(mintMsg)),
    funds: [],
  });

  const executeMsgAny = Any.fromPartial({
    typeUrl: '/cosmwasm.wasm.v1.MsgExecuteContract',
    value: MsgExecuteContract.encode(executeMsg).finish(),
  });

  const txBody = TxBody.fromPartial({
    messages: [executeMsgAny],
    memo: `Mint NFT: ${tokenId}`,
    timeoutHeight: BigInt(0),
  });

  const storePubKey = PubKey.fromPartial({
    key: fromBase64(pubKeyBase64),
  });

  const storePubKeyAny = Any.fromPartial({
    typeUrl: pubKeyType,
    value: PubKey.encode(storePubKey).finish(),
  });

  const signerInfo = SignerInfo.fromPartial({
    publicKey: storePubKeyAny,
    modeInfo: {
      single: { mode: 1 },
    },
    sequence: BigInt(sequence),
  });

  const fee = Fee.fromPartial({
    amount: [{ denom: 'inj', amount: '500000000000000' }],
    gasLimit: BigInt(1000000),
  });

  const authInfo = AuthInfo.fromPartial({
    signerInfos: [signerInfo],
    fee: fee,
  });

  const signDoc = {
    bodyBytes: TxBody.encode(txBody).finish(),
    authInfoBytes: AuthInfo.encode(authInfo).finish(),
    chainId: chainId,
    accountNumber: accountNumber,
  };

  console.log('签名交易...');
  const signed = await wallet.signDirect(senderAddress, signDoc);

  const txRaw = TxRaw.fromPartial({
    bodyBytes: signDoc.bodyBytes,
    authInfoBytes: signDoc.authInfoBytes,
    signatures: [fromBase64(signed.signature.signature)],
  });

  const txBytes = TxRaw.encode(txRaw).finish();
  const txBase64 = toBase64(txBytes);

  console.log('广播交易...');
  try {
    const result = await httpRequest(`${restUrl}/cosmos/tx/v1beta1/txs`, 'POST', JSON.stringify({
      tx_bytes: txBase64,
      mode: 'BROADCAST_MODE_SYNC',
    }));

    console.log('\n铸造结果:', JSON.stringify(result, null, 2));

    if (result.tx_response && result.tx_response.code === 0) {
      console.log('\n=== ✅ NFT 铸造成功! ===');
      console.log(`交易哈希: ${result.tx_response.txhash}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${result.tx_response.txhash}`);
      
      console.log('\n等待确认...');
      await new Promise(r => setTimeout(r, 5000));
      
      console.log('\n查询 NFT 信息...');
      try {
        const tokenInfo = await queryContract(contractAddress, {
          nft_info: { token_id: tokenId },
        });
        console.log('NFT 信息:', JSON.stringify(tokenInfo, null, 2));
        
        const ownerOf = await queryContract(contractAddress, {
          owner_of: { token_id: tokenId },
        });
        console.log('所有者:', ownerOf);
      } catch (e) {
        console.log('查询 NFT 信息失败:', e.message);
      }
      
      const output = {
        tokenId,
        contractAddress,
        owner: owner || senderAddress,
        tokenUri,
        transactionHash: result.tx_response.txhash,
        network: 'testnet',
        chainId: 'injective-888',
      };
      fs.writeFileSync('nft-minted.json', JSON.stringify(output, null, 2));
      console.log('\n结果已保存到 nft-minted.json');
      
    } else {
      console.log('\n=== ❌ NFT 铸造失败 ===');
      console.log(`错误日志: ${result.tx_response ? result.tx_response.raw_log : '未知'}`);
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