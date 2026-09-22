// Explicit identity mapping prevents symbol collisions and excludes memes/stablecoins.
export const COIN_IDS = Object.freeze({
  bitcoin:'BTC', ethereum:'ETH', solana:'SOL', chainlink:'LINK', cardano:'ADA',
  'avalanche-2':'AVAX', polkadot:'DOT', litecoin:'LTC', uniswap:'UNI',
  aave:'AAVE', sui:'SUI', near:'NEAR', 'internet-computer':'ICP', stellar:'XLM',
  'bitcoin-cash':'BCH', 'ethereum-classic':'ETC', cosmos:'ATOM', filecoin:'FIL',
  arbitrum:'ARB', optimism:'OP', 'the-graph':'GRT', injective:'INJ',
  'render-token':'RENDER', 'hedera-hashgraph':'HBAR', algorand:'ALGO',
  'fetch-ai':'FET', 'immutable-x':'IMX', 'lido-dao':'LDO', 'polygon-ecosystem-token':'POL'
});
