const { ethers } = require('ethers');
require('dotenv').config();

const TESTNET_RPC_URL = 'https://testnet.sentry.tm.injective.network';

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node transfer-evm.js <私钥> <目标地址> <转账金额(INJ)>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const toAddress = args[1];
  const amountInj = parseFloat(args[2]);

  console.log(`\n=== 开始转账 (EVM) ===`);
  console.log(`网络: Injective Testnet`);

  const provider = new ethers.JsonRpcProvider(TESTNET_RPC_URL);
  const wallet = new ethers.Wallet(privateKeyHex, provider);
  
  const senderAddress = await wallet.getAddress();
  console.log(`发送地址 (ETH): ${senderAddress}`);

  const balance = await provider.getBalance(senderAddress);
  console.log(`账户余额: ${ethers.formatEther(balance)} ETH (INJ)`);

  const amount = ethers.parseEther(amountInj.toString());
  
  console.log(`转账金额: ${ethers.formatEther(amount)} INJ`);

  if (balance < amount) {
    console.log('\n=== ❌ 余额不足 ===');
    console.log(`需要: ${ethers.formatEther(amount)} INJ`);
    console.log(`当前: ${ethers.formatEther(balance)} INJ`);
    process.exit(1);
  }

  const gasPrice = await provider.getGasPrice();
  console.log(`Gas 价格: ${ethers.formatUnits(gasPrice, 'gwei')} gwei`);

  const gasLimit = 21000;
  const tx = {
    to: toAddress,
    value: amount,
    gasLimit: gasLimit,
    gasPrice: gasPrice,
    chainId: 888,
  };

  console.log('\n签名并发送交易...');
  const txResponse = await wallet.sendTransaction(tx);
  
  console.log(`\n✅ 交易已发送!`);
  console.log(`交易哈希: ${txResponse.hash}`);
  console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${txResponse.hash}`);

  console.log('\n等待交易确认...');
  const receipt = await txResponse.wait();
  
  console.log(`\n✅ 交易确认成功!`);
  console.log(`区块高度: ${receipt.blockNumber}`);
  console.log(`消耗 Gas: ${receipt.gasUsed.toString()}`);
}

main().catch(error => {
  console.error('\n错误:', error.message);
  console.error(error.stack);
  process.exit(1);
});