export interface HealthResponse {
  ok: boolean;
  chainId: number;
  rpcReachable: boolean;
  blockNumber: string | null;
  vaultAddress: string;
  routerAddress: string;
  deployed: boolean;
  quoteStorage?: string;
  wotsSpec?: {
    hash: string;
    winternitzW: number;
    chains: number;
    defaultTreeHeight: number;
  };
}

export interface LivePairItem {
  pairId: string;
  baseToken: string;
  quoteToken: string;
  baseSymbol: string | null;
  quoteSymbol: string | null;
  creator: string;
  createdAt: number;
  totalFills: string;
  cumulativeBaseVolume: string;
  cumulativeQuoteVolume: string;
}

export interface ReferencePriceItem {
  poolAddress: string;
  pair: string;
  token0?: string;
  token1?: string;
  sqrtPriceX96?: string;
  tick: number;
  liquidity?: string;
  whypePerKhype: number;
  khypePerWhype: number;
}

export interface PairsResponse {
  chainId: number;
  deployed: boolean;
  routerAddress?: string;
  pairCount: number;
  pairs: LivePairItem[];
  referencePrices: ReferencePriceItem[];
  rpcError?: string;
}
