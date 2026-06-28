const { IndexerGrpcWeb3GwApi } = require('@injectivelabs/sdk-ts');
const { Network, getNetworkEndpoints } = require('@injectivelabs/networks');
const { ethers } = require('ethers');
require('dotenv').config();

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node transfer-web3-evm.js <私钥> <目标地址> <转账金额(INJ)>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const toAddress = args[1];
  const amountInj = parseFloat(args[2]);

  console.log(`\n=== 开始转账 (Web3 Gateway) ===`);
  console.log(`网络: ${Network.Testnet}`);

  const endpoints = getNetworkEndpoints(Network.Testnet);
  console.log(`Web3 Gateway: ${endpoints.web3gw}`);

  const wallet = new ethers.Wallet(privateKeyHex);
  const ethereumAddress = await wallet.getAddress();
  
  console.log(`以太坊地址: ${ethereumAddress}`);

  const amount = ethers.parseEther(amountInj.toString());
  
  console.log(`转账金额: ${ethers.formatEther(amount)} INJ`);

  const transactionApi = new IndexerGrpcWeb3GwApi(endpoints.web3gw);

  const web3Msg = {
    type: 2,
    payload: {
      to: toAddress,
      value: amount.toString(),
      data: '0x',
      nonce: 0,
      gasLimit: '21000',
      gasPrice: '2500000000',
      chainId: 888,
    },
  };

  try {
    console.log('\n准备交易...');
    const txResponse = await transactionApi.prepareTxRequest({
      memo: 'Transfer INJ',
      message: [web3Msg],
      address: ethereumAddress,
      chainId: 888,
    });

    console.log('交易准备成功');
    console.log('待签名数据:', txResponse.txRaw);

    const txRawBase64 = txResponse.txRaw;
    const txRawBytes = Buffer.from(txRawBase64, 'base64');
    
    console.log('\n签名交易...');
    const signature = await wallet.signTransaction({
      to: toAddress,
      value: amount,
      nonce: txResponse.nonce,
      gasLimit: 21000,
      gasPrice: ethers.parseUnits('25', 'gwei'),
      chainId: 888,
    });

    console.log('签名成功');

    console.log('\n广播交易...');
    const broadcastResult = await transactionApi.broadcastTx({
      txRaw: txRawBase64,
      signature: signature,
    });

    console.log('\n交易结果:', JSON.stringify(broadcastResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (broadcastResult.code === 0) {
      console.log('\n✅ 转账成功!');
      console.log(`交易哈希: ${broadcastResult.hash}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${broadcastResult.hash}`);
    } else {
      console.log('\n=== ❌ 转账失败 ===');
      console.log(`错误日志: ${broadcastResult.rawLog}`);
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