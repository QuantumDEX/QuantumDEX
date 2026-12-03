import { NextRequest, NextResponse } from "next/server";
import { type Hex, isHex } from "viem";
import { WOTS_SPEC, verifyWotsProof } from "@/lib/wots";

export const dynamic = "force-dynamic";

function isBytes32Hex(value: unknown): value is Hex {
  return typeof value === "string" && isHex(value) && value.length === 66;
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { digest, pubSeed, expectedRoot, proof } = body;

  if (!isBytes32Hex(digest) || !isBytes32Hex(pubSeed) || !isBytes32Hex(expectedRoot)) {
    return NextResponse.json(
      { error: "digest, pubSeed, and expectedRoot must be 32-byte hex strings" },
      { status: 400 }
    );
  }

  if (!proof || typeof proof !== "object") {
    return NextResponse.json({ error: "Missing proof object" }, { status: 400 });
  }

  const rawProof = proof as Record<string, unknown>;
  const leafIndex = Number(rawProof.leafIndex);
  const signature = rawProof.signature;
  const merklePath = rawProof.merklePath;

  if (
    !Number.isInteger(leafIndex) ||
    leafIndex < 0 ||
    !Array.isArray(signature) ||
    signature.length !== WOTS_SPEC.chains ||
    !signature.every((s) => isBytes32Hex(s)) ||
    !Array.isArray(merklePath) ||
    !merklePath.every((p) => isBytes32Hex(p))
  ) {
    return NextResponse.json(
      {
        error: `proof must contain integer leafIndex, ${WOTS_SPEC.chains} bytes32 signature items, and bytes32[] merklePath`,
      },
      { status: 400 }
    );
  }

  const result = verifyWotsProof(digest, pubSeed, expectedRoot, {
    leafIndex,
    signature: signature as Hex[],
    merklePath: merklePath as Hex[],
  });

  return NextResponse.json({
    valid: result.valid,
    reconstructedRoot: result.reconstructedRoot,
    chainsChecked: WOTS_SPEC.chains,
    treeDepth: result.treeDepth,
  });
}
