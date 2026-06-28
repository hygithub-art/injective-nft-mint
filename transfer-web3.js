const { MsgSend } = require('@injectivelabs/sdk-ts');
const { Network, getNetworkEndpoints } = require('@injectivelabs/networks');
const { IndexerGrpcWeb3GwApi } = require('@injectivelabs/sdk-ts');
const { PrivateKey } = require('@injectivelabs/sdk-ts');
const { toHex } = require('@injectivelabs/utils');
require('dotenv').config();

async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.error('用法: node transfer-web3.js <私钥> <目标地址> <转账金额(INJ)>');
    process.exit(1);
  }

  const privateKeyHex = args[0];
  const toAddress = args[1];
  const amountInj = parseFloat(args[2]);

  console.log(`\n=== 开始转账 (Web3 Gateway) ===`);
  console.log(`网络: ${Network.Testnet}`);

  const endpoints = getNetworkEndpoints(Network.Testnet);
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

  const web3Msg = sendMsg.toWeb3();
  
  console.log('Web3 消息:', JSON.stringify(web3Msg));
  
  try {
    const transactionApi = new IndexerGrpcWeb3GwApi(endpoints.web3gw);
    
    console.log('\n准备交易...');
    const txResponse = await transactionApi.prepareTxRequest({
      memo: 'Transfer INJ',
      message: [web3Msg],
      address: ethereumAddress,
      chainId: 888,
      estimateGas: false,
    });
    
    console.log('交易准备完成');
    console.log('待签名数据:', txResponse.data);
    
    console.log('\n签名交易...');
    const signature = await privateKey.signTypedData(JSON.parse(txResponse.data));
    const signatureHex = `0x${toHex(signature)}`;
    
    console.log('签名:', signatureHex);
    
    console.log('\n广播交易...');
    const response = await transactionApi.broadcastTxRequest({
      txResponse,
      message: [web3Msg],
      chainId: 888,
      signature: signatureHex,
    });
    
    console.log('广播响应:', JSON.stringify(response));
    
    if (response.txHash) {
      console.log('\n✅ 交易已广播!');
      console.log(`交易哈希: ${response.txHash}`);
      console.log(`查看交易: https://testnet.explorer.injective.network/transaction/${response.txHash}`);
      
      const timeoutInMs = 60000;
      const startTime = Date.now();
      
      console.log('\n等待交易确认...');
      while (Date.now() - startTime < timeoutInMs) {
        try {
          const txApi = require('@injectivelabs/sdk-ts');
          const TxGrpcApi = txApi.TxGrpcApi || txApi.TxApi;
          
          if (!TxGrpcApi) {
            console.log('无法获取交易结果，请在浏览器中查看');
            break;
          }
          
          const txGrpcApi = new TxGrpcApi(endpoints.grpc);
          const txResult = await txGrpcApi.fetchTxPoll({
            txHash: response.txHash,
            timeout: 10000,
          });
          
          if (txResult.code === 0) {
            console.log('\n✅ 交易确认成功!');
            console.log(`区块高度: ${txResult.height}`);
            process.exit(0);
          } else {
            console.log(`交易失败: ${txResult.rawLog}`);
            process.exit(1);
          }
        } catch (e) {
          console.log('等待中...');
          await new Promise(resolve => setTimeout(resolve, 3000));
        }
      }
      
      console.log('\n超时，请在浏览器中查看交易状态');
    } else {
      console.log('\n=== ❌ 广播失败 ===');
      console.log(JSON.stringify(response));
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