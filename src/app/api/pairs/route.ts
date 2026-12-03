import { NextResponse } from "next/server";
import {
  ELYSIUM_CHAIN_ID,
  ELYSIUM_TOKENS,
  TOKEN_BY_ADDRESS,
  getContractAddresses,
  getElysiumClient,
  readAeroKhypeWhypeReferencePrice,
} from "@/lib/chain";
import { QUANTUM_DEX_ROUTER_ABI } from "@/lib/abi";

export const dynamic = "force-dynamic";

export async function GET() {
  const { routerAddress, deployed } = getContractAddresses();
  const client = getElysiumClient();

  const referencePricesPromise = readAeroKhypeWhypeReferencePrice();

  let onChainPairs: Array<{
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
  }> = [];
  let rpcError: string | null = null;

  if (routerAddress) {
    try {
      const count = await client.readContract({
        address: routerAddress,
        abi: QUANTUM_DEX_ROUTER_ABI,
        functionName: "pairCount",
      });

      if (count > 0n) {
        const rawPairs = await client.readContract({
          address: routerAddress,
          abi: QUANTUM_DEX_ROUTER_ABI,
          functionName: "getPairs",
          args: [0n, count],
        });

        onChainPairs = rawPairs.map((p) => ({
          pairId: p.pairId,
          baseToken: p.baseToken,
          quoteToken: p.quoteToken,
          baseSymbol: TOKEN_BY_ADDRESS[p.baseToken.toLowerCase()]?.symbol ?? null,
          quoteSymbol: TOKEN_BY_ADDRESS[p.quoteToken.toLowerCase()]?.symbol ?? null,
          creator: p.creator,
          createdAt: Number(p.createdAt),
          totalFills: p.totalFills.toString(),
          cumulativeBaseVolume: p.cumulativeBaseVolume.toString(),
          cumulativeQuoteVolume: p.cumulativeQuoteVolume.toString(),
        }));
      }
    } catch (err) {
      rpcError = err instanceof Error ? err.message : "Failed to read pairs from router";
    }
  }

  const aeroReference = await referencePricesPromise;

  return NextResponse.json({
    chainId: ELYSIUM_CHAIN_ID,
    deployed,
    routerAddress: routerAddress ?? "",
    pairCount: onChainPairs.length,
    pairs: onChainPairs,
    tokens: Object.values(ELYSIUM_TOKENS),
    referencePrices: aeroReference ? [aeroReference] : [],
    ...(rpcError ? { rpcError } : {}),
  });
}
