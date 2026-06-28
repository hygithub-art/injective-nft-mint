const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { fromHex, toBase64, fromBase64 } = require('@cosmjs/encoding');
const { TxRaw, TxBody, AuthInfo, SignerInfo, Fee } = require('cosmjs-types/cosmos/tx/v1beta1/tx');
const { MsgExecuteContract } = require('cosmjs-types/cosmwasm/wasm/v1/tx');
const { Any } = require('cosmjs-types/google/protobuf/any');
const { PubKey } = require('cosmjs-types/cosmos/crypto/secp256k1/keys');
const https = require('https');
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

async function uploadToIpfs(filePath) {
  const fileData = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  
  console.log(`正在上传文件: ${fileName} (${fileData.length} bytes)...`);
  
  const pinataApiKey = process.env.PINATA_API_KEY;
  const pinataApiSecret = process.env.PINATA_API_SECRET;
  const web3StorageToken = process.env.WEB3_STORAGE_TOKEN;

  if (pinataApiKey && pinataApiSecret) {
    try {
      const formData = new (require('form-data'))();
      formData.append('file', fileData, { filename: fileName });

      const response = await axios.post('https://api.pinata.cloud/pinning/pinFileToIPFS', formData, {
        headers: {
          ...formData.getHeaders(),
          pinata_api_key: pinataApiKey,
          pinata_secret_api_key: pinataApiSecret,
        },
      });

      return response.data.IpfsHash;
    } catch (pinataError) {
      console.log('Pinata 上传失败:', pinataError.message);
    }
  } else {
    console.log('未配置 Pinata API 密钥，跳过...');
  }

  if (web3StorageToken) {
    try {
      const formData = new (require('form-data'))();
      formData.append('file', fileData, { filename: fileName });

      const response = await axios.post('https://api.web3.storage/upload', formData, {
        headers: {
          ...formData.getHeaders(),
          Authorization: `Bearer ${web3StorageToken}`,
        },
      });

      return response.data.cid;
    } catch (web3StorageError) {
      console.log('web3.storage 上传失败:', web3StorageError.message);
    }
  } else {
    console.log('未配置 web3.storage Token，跳过...');
  }

  throw new Error('未配置 IPFS 上传服务，请在 .env 文件中配置 PINATA_API_KEY 和 PINATA_API_SECRET 或 WEB3_STORAGE_TOKEN');
}

async function uploadMetadataToIpfs(metadata) {
  const jsonString = JSON.stringify(metadata);
  const buffer = Buffer.from(jsonString);
  
  console.log('正在上传元数据...');
  
  const pinataApiKey = process.env.PINATA_API_KEY;
  const pinataApiSecret = process.env.PINATA_API_SECRET;
  const web3StorageToken = process.env.WEB3_STORAGE_TOKEN;

  if (pinataApiKey && pinataApiSecret) {
    try {
      const response = await axios.post('https://api.pinata.cloud/pinning/pinJSONToIPFS', metadata, {
        headers: {
          'Content-Type': 'application/json',
          pinata_api_key: pinataApiKey,
          pinata_secret_api_key: pinataApiSecret,
        },
      });

      return response.data.IpfsHash;
    } catch (pinataError) {
      console.log('Pinata 上传失败:', pinataError.message);
    }
  }

  if (web3StorageToken) {
    const formData = new (require('form-data'))();
    formData.append('file', buffer, { filename: 'metadata.json' });

    const response = await axios.post('https://api.web3.storage/upload', formData, {
      headers: {
        ...formData.getHeaders(),
        Authorization: `Bearer ${web3StorageToken}`,
      },
    });

    return response.data.cid;
  }

  throw new Error('未配置 IPFS 上传服务');
}

async function mintNft(privateKeyHex, contractAddress, tokenId, tokenUri) {
  const restUrl = process.env.REST_URL || 'https://injective-testnet-api.polkachu.com';
  const chainId = 'injective-888';

  const wallet = await DirectSecp256k1Wallet.fromKey(fromHex(privateKeyHex), 'inj');
  const [sender] = await wallet.getAccounts();
  const senderAddress = sender.address;

  const accountInfo = await httpRequest(`${restUrl}/cosmos/auth/v1beta1/accounts/${senderAddress}`);
  const accountNumber = parseInt(accountInfo.account.base_account.account_number);
  const sequence = parseInt(accountInfo.account.base_account.sequence);
  const pubKeyType = accountInfo.account.base_account.pub_key['@type'];
  const pubKeyBase64 = accountInfo.account.base_account.pub_key.key;

  const mintMsg = {
    mint: {
      token_id: tokenId,
      owner: senderAddress,
      token_uri: tokenUri,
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

  const signed = await wallet.signDirect(senderAddress, signDoc);

  const txRaw = TxRaw.fromPartial({
    bodyBytes: signDoc.bodyBytes,
    authInfoBytes: signDoc.authInfoBytes,
    signatures: [fromBase64(signed.signature.signature)],
  });

  const txBytes = TxRaw.encode(txRaw).finish();
  const txBase64 = toBase64(txBytes);

  const result = await httpRequest(`${restUrl}/cosmos/tx/v1beta1/txs`, 'POST', JSON.stringify({
    tx_bytes: txBase64,
    mode: 'BROADCAST_MODE_SYNC',
  }));

  return result;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node mint-image-nft.js <图片路径> <NFT名称> <私钥> [合约地址] [描述]');
    console.error('示例: node mint-image-nft.js ./image.jpg "My NFT" "私钥"');
    process.exit(1);
  }

  const imagePath = args[0];
  const nftName = args[1];
  const privateKeyHex = args[2];
  const contractAddress = args[3] || process.env.CONTRACT_ADDRESS || 'inj1y2vfjyw98hf3ns54463mnndvlra8ha0c372v8q';
  const description = args[4] || 'A unique NFT minted on Injective';

  console.log(`\n=== 图片 NFT 铸造流程 ===`);
  console.log(`图片路径: ${imagePath}`);
  console.log(`NFT 名称: ${nftName}`);
  console.log(`合约地址: ${contractAddress}`);
  console.log(`描述: ${description}`);

  if (!fs.existsSync(imagePath)) {
    console.error(`错误: 图片不存在: ${imagePath}`);
    process.exit(1);
  }

  console.log('\n步骤 1: 上传图片到 IPFS...');
  const imageCid = await uploadToIpfs(imagePath);
  const imageUrl = `ipfs://${imageCid}`;
  console.log(`✅ 图片上传成功!`);
  console.log(`   CID: ${imageCid}`);
  console.log(`   URL: ${imageUrl}`);
  console.log(`   可访问: https://ipfs.io/ipfs/${imageCid}`);

  console.log('\n步骤 2: 创建并上传元数据...');
  const metadata = {
    name: nftName,
    description: description,
    image: imageUrl,
    attributes: [],
    properties: {
      network: 'Injective',
      contract: contractAddress,
    },
  };
  const metadataCid = await uploadMetadataToIpfs(metadata);
  const metadataUrl = `ipfs://${metadataCid}`;
  console.log(`✅ 元数据上传成功!`);
  console.log(`   CID: ${metadataCid}`);
  console.log(`   URL: ${metadataUrl}`);
  console.log(`   可访问: https://ipfs.io/ipfs/${metadataCid}`);

  console.log('\n步骤 3: 铸造 NFT...');
  const tokenId = Date.now().toString();
  const result = await mintNft(privateKeyHex, contractAddress, tokenId, metadataUrl);

  if (result.tx_response && result.tx_response.code === 0) {
    console.log('\n=== ✅ NFT 铸造成功! ===');
    console.log(`交易哈希: ${result.tx_response.txhash}`);
    console.log(`Token ID: ${tokenId}`);
    console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${result.tx_response.txhash}`);
    
    const output = {
      tokenId,
      contractAddress,
      imageUrl,
      imageCid,
      metadataUrl,
      metadataCid,
      transactionHash: result.tx_response.txhash,
      network: 'testnet',
      chainId: 'injective-888',
    };
    fs.writeFileSync('nft-image-result.json', JSON.stringify(output, null, 2));
    console.log('\n结果已保存到 nft-image-result.json');
    
  } else {
    console.log('\n=== ❌ NFT 铸造失败 ===');
    console.log(`错误日志: ${result.tx_response ? result.tx_response.raw_log : '未知'}`);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('\n错误:', error.message);
  process.exit(1);
});