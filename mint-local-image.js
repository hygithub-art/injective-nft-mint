const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo, SignerInfo, Fee } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgExecuteContract } = require('cosmjs-types/cosmwasm/wasm/v1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const { PubKey } = require('cosmjs-types/cosmos/crypto/secp256k1/keys');
const https = require('https');
const fs = require('fs');
const path = require('path');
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
    console.error('用法: node mint-local-image.js <图片路径> <NFT名称> <私钥> [合约地址] [描述]');
    console.error('示例: node mint-local-image.js ./image.jpg "My NFT" "私钥" "inj1xxx..." "描述"');
    process.exit(1);
  }

  const imagePath = args[0];
  const nftName = args[1];
  const privateKeyHex = args[2];
  const contractAddress = args[3] || 'inj1y2vfjyw98hf3ns54463mnndvlra8ha0c372v8q';
  const description = args[4] || 'A unique NFT minted on Injective';

  console.log(`\n=== 本地图片 NFT 铸造 ===`);
  console.log(`图片路径: ${imagePath}`);
  console.log(`NFT 名称: ${nftName}`);
  console.log(`合约地址: ${contractAddress}`);
  console.log(`描述: ${description}`);

  if (!fs.existsSync(imagePath)) {
    console.error(`错误: 图片不存在: ${imagePath}`);
    process.exit(1);
  }

  const imageExt = path.extname(imagePath).toLowerCase();
  const mimeType = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
  }[imageExt] || 'image/jpeg';

  console.log(`\n步骤 1: 读取并编码图片...`);
  const imageBuffer = fs.readFileSync(imagePath);
  const imageBase64 = imageBuffer.toString('base64');
  const imageDataUrl = `data:${mimeType};base64,${imageBase64}`;
  console.log(`✅ 图片已编码`);
  console.log(`   文件大小: ${imageBuffer.length} bytes`);
  console.log(`   MIME 类型: ${mimeType}`);
  console.log(`   Base64 大小: ${imageBase64.length} bytes`);

  console.log(`\n步骤 2: 构建 NFT 元数据...`);
  const metadata = {
    name: nftName,
    description: description,
    image: imageDataUrl,
    attributes: [],
    properties: {
      network: 'Injective',
      contract: contractAddress,
      image_size: imageBuffer.length,
      image_type: mimeType,
    },
  };

  const metadataBase64 = Buffer.from(JSON.stringify(metadata)).toString('base64');
  const metadataUrl = `data:application/json;base64,${metadataBase64}`;
  console.log(`✅ 元数据已构建`);
  console.log(`   元数据大小: ${metadataBase64.length} bytes`);

  console.log(`\n步骤 3: 准备铸造交易...`);
  const restUrl = 'https://injective-testnet-api.polkachu.com';
  const chainId = 'injective-888';

  const wallet = await DirectSecp256k1Wallet.fromKey(fromHex(privateKeyHex), 'inj');
  const [sender] = await wallet.getAccounts();
  const senderAddress = sender.address;
  
  console.log(`钱包地址: ${senderAddress}`);

  let accountNumber, sequence, pubKeyType, pubKeyBase64;
  
  try {
    const accountInfo = await httpRequest(`${restUrl}/cosmos/auth/v1beta1/accounts/${senderAddress}`);
    if (accountInfo.account && accountInfo.account.base_account) {
      accountNumber = parseInt(accountInfo.account.base_account.account_number);
      sequence = parseInt(accountInfo.account.base_account.sequence);
      pubKeyType = accountInfo.account.base_account.pub_key['@type'];
      pubKeyBase64 = accountInfo.account.base_account.pub_key.key;
      
      console.log(`账户号: ${accountNumber}`);
      console.log(`序列号: ${sequence}`);
    }
  } catch (e) {
    console.error('查询账户信息失败:', e.message);
    process.exit(1);
  }

  try {
    const balanceInfo = await httpRequest(`${restUrl}/cosmos/bank/v1beta1/balances/${senderAddress}`);
    if (balanceInfo && balanceInfo.balances) {
      const injBalance = balanceInfo.balances.find(b => b.denom === 'inj') || { amount: '0' };
      console.log(`余额: ${parseFloat(injBalance.amount) / 1e18} INJ`);
    }
  } catch (e) {
    console.error('查询余额失败:', e.message);
  }

  const tokenId = Date.now().toString();
  
  const mintMsg = {
    mint: {
      token_id: tokenId,
      owner: senderAddress,
      token_uri: metadataUrl,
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
    gasLimit: BigInt(2000000),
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

  console.log('\n步骤 4: 签名交易...');
  const signed = await wallet.signDirect(senderAddress, signDoc);

  const txRaw = TxRaw.fromPartial({
    bodyBytes: signDoc.bodyBytes,
    authInfoBytes: signDoc.authInfoBytes,
    signatures: [fromBase64(signed.signature.signature)],
  });

  const txBytes = TxRaw.encode(txRaw).finish();
  const txBase64 = toBase64(txBytes);

  console.log('\n步骤 5: 广播交易...');
  try {
    const result = await httpRequest(`${restUrl}/cosmos/tx/v1beta1/txs`, 'POST', JSON.stringify({
      tx_bytes: txBase64,
      mode: 'BROADCAST_MODE_SYNC',
    }));

    if (result.tx_response && result.tx_response.code === 0) {
      console.log('\n=== ✅ 图片 NFT 铸造成功! ===');
      console.log(`交易哈希: ${result.tx_response.txhash}`);
      console.log(`Token ID: ${tokenId}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${result.tx_response.txhash}`);
      
      const output = {
        tokenId,
        contractAddress,
        nftName,
        description,
        imageFile: imagePath,
        imageType: mimeType,
        imageSize: imageBuffer.length,
        metadata,
        transactionHash: result.tx_response.txhash,
        network: 'testnet',
        chainId: 'injective-888',
      };
      fs.writeFileSync('nft-local-image-result.json', JSON.stringify(output, null, 2));
      console.log('\n结果已保存到 nft-local-image-result.json');
      
      console.log('\n=== 🎉 恭喜! ===');
      console.log(`您的图片 "${nftName}" 已成功铸造为 NFT!`);
      console.log(`图片已作为 Base64 编码存储在 NFT 元数据中`);
      console.log(`您可以查看元数据文件来获取完整的图片数据`);
      
    } else {
      console.log('\n=== ❌ NFT 铸造失败 ===');
      console.log(`错误日志: ${result.tx_response ? result.tx_response.raw_log : '未知'}`);
      process.exit(1);
    }
    
  } catch (e) {
    console.error('\n错误:', e.message);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  process.exit(1);
});