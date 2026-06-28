const { DirectSecp256k1Wallet } = require('@cosmjs/proto-signing');
const { StargateClient, SigningStargateClient, assertIsDeliverTxSuccess } = require('@cosmjs/stargate');
const { fromHex, toHex } = require('@cosmjs/encoding');
const { Any } = require('cosmjs-types/google/protobuf/any');
require('dotenv').config();

const NETWORK = {
  chainId: 'injective-888',
  rpcUrl: 'https://testnet.sentry.tm.injective.network',
  prefix: 'inj',
  gasPrice: { amount: '50000000000000000', denom: 'inj' },
};

function parseEthAccount(any) {
  if (any.typeUrl === '/injective.types.v1beta1.EthAccount') {
    const account = JSON.parse(Buffer.from(any.value).toString('utf-8'));
    return {
      address: account.base_account?.address || '',
      pubkey: account.base_account?.pub_key ? Any.fromJSON(account.base_account.pub_key) : null,
      accountNumber: account.base_account?.account_number ? BigInt(account.base_account.account_number) : BigInt(0),
      sequence: account.base_account?.sequence ? BigInt(account.base_account.sequence) : BigInt(0),
    };
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node transfer-cosmjs-eth.js <私钥> <目标地址> <转账金额(INJ)>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const toAddress = args[1];
  const amountInj = parseFloat(args[2]);

  console.log(`\n=== 开始转账 (CosmJS + EthAccount) ===`);
  console.log(`网络: ${NETWORK.chainId}`);

  const privateKey = fromHex(privateKeyHex);
  const wallet = await DirectSecp256k1Wallet.fromKey(privateKey, NETWORK.prefix);
  
  const accounts = await wallet.getAccounts();
  const senderAddress = accounts[0].address;
  
  console.log(`发送地址: ${senderAddress}`);
  console.log(`目标地址: ${toAddress}`);
  console.log(`转账金额: ${amountInj} INJ`);

  const client = await StargateClient.connect(NETWORK.rpcUrl);
  
  const balance = await client.getAllBalances(senderAddress);
  console.log(`账户余额:`, balance);

  const amount = Math.floor(amountInj * 1e18).toString();

  const customAccountParser = (any) => {
    const ethAccount = parseEthAccount(any);
    if (ethAccount) return ethAccount;
    throw new Error(`Unsupported type: '${any.typeUrl}'`);
  };

  const signingClient = await SigningStargateClient.connectWithSigner(
    NETWORK.rpcUrl,
    wallet,
    {
      gasPrice: {
        amount: NETWORK.gasPrice.amount,
        denom: NETWORK.gasPrice.denom,
      },
      accountParser: customAccountParser,
    }
  );

  console.log('\n创建转账消息...');
  const msg = {
    typeUrl: '/cosmos.bank.v1beta1.MsgSend',
    value: {
      fromAddress: senderAddress,
      toAddress: toAddress,
      amount: [{ denom: 'inj', amount: amount }],
    },
  };

  console.log('\n签名并广播交易...');
  try {
    const txResult = await signingClient.signAndBroadcast(
      senderAddress,
      [msg],
      'auto',
      'Transfer INJ'
    );
    
    console.log('\n交易结果:', JSON.stringify(txResult, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      return value;
    }, 2));
    
    if (txResult.code === 0) {
      console.log('\n✅ 转账成功!');
      console.log(`交易哈希: ${txResult.transactionHash}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${txResult.transactionHash}`);
    } else {
      console.log('\n=== ❌ 转账失败 ===');
      console.log(`错误日志: ${txResult.rawLog}`);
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