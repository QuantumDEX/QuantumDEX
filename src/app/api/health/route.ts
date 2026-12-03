import { NextResponse } from "next/server";
import {
  ELYSIUM_CHAIN_ID,
  getContractAddresses,
  getElysiumClient,
} from "@/lib/chain";
import { WOTS_SPEC } from "@/lib/wots";
import { getQuoteStorageMode, pingQuoteDatabase } from "@/lib/quoteStore";

export const dynamic = "force-dynamic";

export async function GET() {
  const { vaultAddress, routerAddress, deployed } = getContractAddresses();
  const client = getElysiumClient();
  const quoteStorage = getQuoteStorageMode();

  const [rpcResult, dbReachable] = await Promise.all([
    client
      .getBlockNumber()
      .then((bn) => ({ rpcReachable: true, blockNumber: bn.toString() }))
      .catch(() => ({ rpcReachable: false, blockNumber: null as string | null })),
    quoteStorage === "postgres"
      ? pingQuoteDatabase()
      : Promise.resolve(null as boolean | null),
  ]);

  return NextResponse.json({
    ok: true,
    chainId: ELYSIUM_CHAIN_ID,
    rpcReachable: rpcResult.rpcReachable,
    blockNumber: rpcResult.blockNumber,
    vaultAddress: vaultAddress ?? "",
    routerAddress: routerAddress ?? "",
    deployed,
    quoteStorage,
    dbReachable,
    wotsSpec: {
      hash: WOTS_SPEC.hash,
      winternitzW: WOTS_SPEC.winternitzW,
      chains: WOTS_SPEC.chains,
      defaultTreeHeight: WOTS_SPEC.defaultTreeHeight,
    },
  });
}
