import { NextRequest, NextResponse } from "next/server";
import { type Hex, decodeEventLog, isHex } from "viem";
import { QUANTUM_DEX_ROUTER_ABI } from "@/lib/abi";
import { getContractAddresses, getElysiumClient } from "@/lib/chain";
import {
  getSealedQuoteById,
  getSealedQuoteStorageMode,
  updateSealedQuoteStatus,
} from "@/lib/sealedQuoteStore";

export const dynamic = "force-dynamic";

function isBytes32Hex(value: unknown): value is Hex {
  return typeof value === "string" && isHex(value) && value.length === 66;
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!id || id.length > 80) {
    return NextResponse.json(
      { error: "Invalid sealed quote ID" },
      { status: 400 }
    );
  }

  const record = await getSealedQuoteById(id);
  if (!record) {
    return NextResponse.json(
      { error: "Sealed quote not found" },
      { status: 404 }
    );
  }

  return NextResponse.json({
    ok: true,
    storage: getSealedQuoteStorageMode(),
    sealedQuote: record,
  });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!id || id.length > 80) {
    return NextResponse.json(
      { error: "Invalid sealed quote ID" },
      { status: 400 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const nextStatus = body.status;
  const txHash = body.txHash;

  if (nextStatus !== "filled" && nextStatus !== "cancelled") {
    return NextResponse.json(
      { error: 'status must be "filled" or "cancelled"' },
      { status: 400 }
    );
  }

  const existing = await getSealedQuoteById(id);
  if (!existing) {
    return NextResponse.json(
      { error: "Sealed quote not found" },
      { status: 404 }
    );
  }

  if (nextStatus === "filled") {
    if (!isBytes32Hex(txHash)) {
      return NextResponse.json(
        { error: "txHash must be a valid 32-byte transaction hash" },
        { status: 400 }
      );
    }

    if (
      existing.status === "filled" &&
      existing.fillTxHash?.toLowerCase() === txHash.toLowerCase()
    ) {
      return NextResponse.json({
        ok: true,
        storage: getSealedQuoteStorageMode(),
        sealedQuote: existing,
      });
    }

    if (existing.status !== "sealed") {
      return NextResponse.json(
        { error: `Sealed quote is already ${existing.status}` },
        { status: 409 }
      );
    }

    const { routerAddress } = getContractAddresses();
    if (routerAddress) {
      const client = getElysiumClient();
      try {
        const receipt = await client.getTransactionReceipt({ hash: txHash });
        if (receipt.status !== "success") {
          return NextResponse.json(
            { error: "Settlement transaction reverted on-chain" },
            { status: 400 }
          );
        }

        let matchedSettledEvent = false;
        for (const log of receipt.logs) {
          if (log.address.toLowerCase() !== routerAddress.toLowerCase()) {
            continue;
          }
          try {
            const decoded = decodeEventLog({
              abi: QUANTUM_DEX_ROUTER_ABI,
              data: log.data,
              topics: log.topics,
            });
            if (decoded.eventName === "QuantumQuoteSettled") {
              const settledPairId = decoded.args.pairId;
              if (
                typeof settledPairId === "string" &&
                settledPairId.toLowerCase() === existing.pairId.toLowerCase()
              ) {
                matchedSettledEvent = true;
                break;
              }
            }
          } catch {
            // Ignore non-matching logs
          }
        }

        if (!matchedSettledEvent) {
          return NextResponse.json(
            {
              error:
                "Transaction receipt does not contain a matching QuantumQuoteSettled event for this pair on QuantumDexRouter",
            },
            { status: 400 }
          );
        }
      } catch (err) {
        return NextResponse.json(
          {
            error:
              err instanceof Error
                ? `Failed to verify settlement tx on Elysium: ${err.message}`
                : "Failed to verify settlement tx on Elysium",
          },
          { status: 502 }
        );
      }
    }

    const updated = await updateSealedQuoteStatus(id, "filled", txHash);
    return NextResponse.json({
      ok: true,
      storage: getSealedQuoteStorageMode(),
      sealedQuote: updated,
    });
  }

  // Status === "cancelled"
  if (existing.status !== "sealed") {
    return NextResponse.json(
      { error: `Sealed quote is already ${existing.status}` },
      { status: 409 }
    );
  }

  const updated = await updateSealedQuoteStatus(id, "cancelled", null);
  return NextResponse.json({
    ok: true,
    storage: getSealedQuoteStorageMode(),
    sealedQuote: updated,
  });
}
