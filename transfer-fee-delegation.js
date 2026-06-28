const { MsgSend, MsgBroadcasterWithPk } = require('@injectivelabs/sdk-ts');
const { Network, getNetworkEndpoints } = require('@injectivelabs/networks');
const { PrivateKey } = require('@injectivelabs/sdk-ts');
require('dotenv').config();

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node transfer-fee-delegation.js <私钥> <目标地址> <转账金额(INJ)>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const toAddress = args[1];
  const amountInj = parseFloat(args[2]);

  console.log(`\n=== 开始转账 (Fee Delegation) ===`);
  console.log(`网络: ${Network.Testnet}`);

  const privateKey = PrivateKey.fromHex(privateKeyHex);
  const ethereumAddress = privateKey.toHex();
  
  console.log(`以太坊地址: ${ethereumAddress}`);

  const amount = Math.floor(amountInj * 1e18).toString();
  
  console.log(`转账金额: ${amount} wei`);

  const sendMsg = MsgSend.fromJSON({
    srcInjectiveAddress: 'inj15jde742x9p3luj6cn3q2gq7h5wxcdde94hx6vq',
    dstInjectiveAddress: toAddress,
    amount: [
      {
        denom: 'inj',
        amount: amount,
      },
    ],
  });

  console.log('MsgSend 创建成功');
  console.log(`发送地址: ${sendMsg.params.srcInjectiveAddress}`);
  console.log(`目标地址: ${sendMsg.params.dstInjectiveAddress}`);
  
  const broadcaster = new MsgBroadcasterWithPk({
    network: Network.Testnet,
    privateKey: privateKeyHex,
    evmChainId: 888,
  });

  try {
    console.log('\n广播交易 (Fee Delegation)...');
    const tx = await broadcaster.broadcastWithFeeDelegation({
      msgs: [sendMsg],
      memo: 'Transfer INJ',
    });
    
    console.log('\n交易结果:', JSON.stringify(tx, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (tx.code === 0) {
      console.log('\n✅ 转账成功!');
      console.log(`交易哈希: ${tx.hash}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${tx.hash}`);
    } else {
      console.log('\n=== ❌ 转账失败 ===');
      console.log(`错误日志: ${tx.rawLog}`);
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