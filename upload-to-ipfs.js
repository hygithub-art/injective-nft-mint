const axios = require('axios');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

async function uploadFileToNftStorage(filePath) {
  const apiKey = process.env.NFT_STORAGE_API_KEY;
  if (!apiKey) {
    throw new Error('NFT_STORAGE_API_KEY 未在 .env 文件中设置');
  }

  const fileData = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  
  const formData = new (require('form-data'))();
  formData.append('file', fileData, { filename: fileName });

  const response = await axios.post('https://api.nft.storage/upload', formData, {
    headers: {
      ...formData.getHeaders(),
      Authorization: `Bearer ${apiKey}`,
    },
  });

  return response.data.value.cid;
}

async function uploadMetadataToNftStorage(metadata) {
  const apiKey = process.env.NFT_STORAGE_API_KEY;
  if (!apiKey) {
    throw new Error('NFT_STORAGE_API_KEY 未在 .env 文件中设置');
  }

  const jsonString = JSON.stringify(metadata);
  const buffer = Buffer.from(jsonString);
  
  const formData = new (require('form-data'))();
  formData.append('file', buffer, { filename: 'metadata.json' });

  const response = await axios.post('https://api.nft.storage/upload', formData, {
    headers: {
      ...formData.getHeaders(),
      Authorization: `Bearer ${apiKey}`,
    },
  });

  return response.data.value.cid;
}

async function uploadToPinata(filePath) {
  const apiKey = process.env.PINATA_API_KEY;
  const apiSecret = process.env.PINATA_API_SECRET;
  
  if (!apiKey || !apiSecret) {
    throw new Error('PINATA_API_KEY 或 PINATA_API_SECRET 未在 .env 文件中设置');
  }

  const fileData = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  
  const formData = new (require('form-data'))();
  formData.append('file', fileData, { filename: fileName });

  const response = await axios.post('https://api.pinata.cloud/pinning/pinFileToIPFS', formData, {
    headers: {
      ...formData.getHeaders(),
      pinata_api_key: apiKey,
      pinata_secret_api_key: apiSecret,
    },
  });

  return response.data.IpfsHash;
}

async function uploadMetadataToPinata(metadata) {
  const apiKey = process.env.PINATA_API_KEY;
  const apiSecret = process.env.PINATA_API_SECRET;
  
  if (!apiKey || !apiSecret) {
    throw new Error('PINATA_API_KEY 或 PINATA_API_SECRET 未在 .env 文件中设置');
  }

  const response = await axios.post('https://api.pinata.cloud/pinning/pinJSONToIPFS', metadata, {
    headers: {
      'Content-Type': 'application/json',
      pinata_api_key: apiKey,
      pinata_secret_api_key: apiSecret,
    },
  });

  return response.data.IpfsHash;
}

async function main() {
  const args = process.argv.slice(2);
  
  if (args.length < 2) {
    console.error('用法: node upload-to-ipfs.js <图片路径> <NFT名称> [NFT描述]');
    process.exit(1);
  }

  const imagePath = args[0];
  const nftName = args[1];
  const nftDescription = args[2] || 'A unique NFT minted on Injective';

  console.log('正在上传图片到 IPFS...');
  
  let imageCid;
  try {
    imageCid = await uploadFileToNftStorage(imagePath);
    console.log(`图片上传成功! CID: ${imageCid}`);
  } catch (nftStorageError) {
    console.log('nft.storage 上传失败，尝试使用 Pinata...');
    try {
      imageCid = await uploadToPinata(imagePath);
      console.log(`图片上传成功! CID: ${imageCid}`);
    } catch (pinataError) {
      console.error('IPFS 上传失败:', pinataError.message);
      process.exit(1);
    }
  }

  const imageUrl = `ipfs://${imageCid}`;
  
  const metadata = {
    name: nftName,
    description: nftDescription,
    image: imageUrl,
    attributes: [],
  };

  console.log('正在上传元数据到 IPFS...');
  
  let metadataCid;
  try {
    metadataCid = await uploadMetadataToNftStorage(metadata);
    console.log(`元数据上传成功! CID: ${metadataCid}`);
  } catch (nftStorageError) {
    console.log('nft.storage 上传失败，尝试使用 Pinata...');
    try {
      metadataCid = await uploadMetadataToPinata(metadata);
      console.log(`元数据上传成功! CID: ${metadataCid}`);
    } catch (pinataError) {
      console.error('元数据上传失败:', pinataError.message);
      process.exit(1);
    }
  }

  const metadataUrl = `ipfs://${metadataCid}`;

  console.log('\n=== 上传结果 ===');
  console.log(`图片 IPFS URL: ${imageUrl}`);
  console.log(`元数据 IPFS URL: ${metadataUrl}`);
  console.log(`图片可访问地址: https://ipfs.io/ipfs/${imageCid}`);
  console.log(`元数据可访问地址: https://ipfs.io/ipfs/${metadataCid}`);

  const result = {
    imageCid,
    imageUrl,
    metadataCid,
    metadataUrl,
  };

  fs.writeFileSync('ipfs-result.json', JSON.stringify(result, null, 2));
  console.log('\n结果已保存到 ipfs-result.json');
}

main().catch(console.error);