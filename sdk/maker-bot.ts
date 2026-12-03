#!/usr/bin/env npx tsx
import fs from "node:fs";
import { type Address, formatUnits, getAddress, isAddress, parseUnits } from "viem";
import type { SelectableTreeHeight } from "../src/lib/wots";
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_ELYSIUM_RPC_URL,
  DEFAULT_ROUTER_ADDRESS,
  DEFAULT_VAULT_ADDRESS,
  ELYSIUM_CHAIN_ID,
  ELYSIUM_SDK_TOKENS,
  type MakerKeyset,
  type SdkTokenInfo,
  fetchLivePairs,
  generateMakerKeyset,
  getNextUnusedLeaf,
  inspectOnChainLeafUsage,
  loadMakerKeyset,
  saveMakerKeyset,
  signAndPublishPublicQuote,
  signAndPublishSealedQuote,
} from "./quantumMakerSdk";

const DRY_RUN_FALLBACK_MAKER: Address =
  "0x00000000000000000000000000000000000a11ce";

interface CliOptions {
  help: boolean;
  pair: string;
  side: "sell" | "buy";
  baseAmount: string;
  price: string;
  ttl: number;
  mode: "public" | "sealed";
  keysetPath?: string;
  apiBaseUrl: string;
  rpcUrl: string;
  vaultAddress: Address;
  routerAddress: Address;
  makerAddress?: Address;
  epoch?: number;
  treeHeight: SelectableTreeHeight;
  dryRun: boolean;
  generateOnly: boolean;
}

function printHelp(): void {
  console.log(`Quantum DEX Open-Source Headless Maker Bot (Elysium Chain ID ${ELYSIUM_CHAIN_ID})

Usage:
  npx tsx sdk/maker-bot.ts [options]

Options:
  --pair <BASE/QUOTE>       Token pair symbols or addresses (default: QNTM/WHYPE)
  --side <sell|buy>         Maker side on base token (default: sell)
  --base-amount <decimal>   Base token amount in human units (default: 100)
  --price <decimal>         Quote token price per 1 base token (default: 0.01)
  --ttl <seconds>           Quote lifetime in seconds (default: 600)
  --mode <public|sealed>    Publish to public book or Sealed Private RFQ (default: public)
  --keyset <path>           Path to WOTS+ maker keyset JSON (e.g. ./maker-keyset.json)
  --height <6|7|8>          Tree height when generating a keyset (6=64, 7=128, 8=256; default: 6)
  --generate-keyset         Generate & save a new keyset JSON to --keyset and exit
  --maker <0x...>           Maker EVM address registered in QuantumQuoteVault
  --epoch <uint>            Vault keyset epoch (auto-read on-chain when omitted in live mode)
  --api <url>               Quantum DEX API base URL (default: ${DEFAULT_API_BASE_URL})
  --rpc <url>               Elysium RPC URL (default: ${DEFAULT_ELYSIUM_RPC_URL})
  --vault <0x...>           QuantumQuoteVault address (default: ${DEFAULT_VAULT_ADDRESS})
  --router <0x...>          QuantumDexRouter address (default: ${DEFAULT_ROUTER_ADDRESS})
  --dry-run                 Generate/load keyset, sign & verify locally, print payload without HTTP calls
  -h, --help                Show this help text

Examples:
  # Dry-run a Sealed Private RFQ quote on QNTM/WHYPE (zero network calls)
  npx tsx sdk/maker-bot.ts --dry-run --pair QNTM/WHYPE --mode sealed

  # Generate a 256-leaf (Desk Max) maker keyset JSON file
  npx tsx sdk/maker-bot.ts --generate-keyset --height 8 --keyset ./maker-keyset.json

  # Publish a live public quote using a saved keyset
  npx tsx sdk/maker-bot.ts --pair QNTM/WHYPE --side sell --base-amount 1000 --price 0.005 \\
    --ttl 600 --mode public --keyset ./maker-keyset.json --maker 0xYourAddress
`);
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    help: false,
    pair: "QNTM/WHYPE",
    side: "sell",
    baseAmount: "100",
    price: "0.01",
    ttl: 600,
    mode: "public",
    apiBaseUrl: DEFAULT_API_BASE_URL,
    rpcUrl: DEFAULT_ELYSIUM_RPC_URL,
    vaultAddress: DEFAULT_VAULT_ADDRESS,
    routerAddress: DEFAULT_ROUTER_ADDRESS,
    treeHeight: 6,
    dryRun: false,
    generateOnly: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const nextValue = (): string => {
      const v = argv[++i];
      if (!v || v.startsWith("--")) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      return v;
    };

    switch (arg) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--pair":
        opts.pair = nextValue();
        break;
      case "--side": {
        const s = nextValue().toLowerCase();
        if (s !== "sell" && s !== "buy") {
          throw new Error(`Invalid --side "${s}". Expected "sell" or "buy".`);
        }
        opts.side = s;
        break;
      }
      case "--base-amount":
        opts.baseAmount = nextValue();
        break;
      case "--price":
        opts.price = nextValue();
        break;
      case "--ttl": {
        const ttl = Number(nextValue());
        if (!Number.isFinite(ttl) || ttl <= 0) {
          throw new Error(`Invalid --ttl "${ttl}". Must be a positive number of seconds.`);
        }
        opts.ttl = Math.floor(ttl);
        break;
      }
      case "--mode": {
        const m = nextValue().toLowerCase();
        if (m !== "public" && m !== "sealed") {
          throw new Error(`Invalid --mode "${m}". Expected "public" or "sealed".`);
        }
        opts.mode = m;
        break;
      }
      case "--keyset":
        opts.keysetPath = nextValue();
        break;
      case "--height": {
        const h = Number(nextValue());
        if (h !== 6 && h !== 7 && h !== 8) {
          throw new Error(`Invalid --height "${h}". Expected 6 (64 keys), 7 (128 keys), or 8 (256 keys).`);
        }
        opts.treeHeight = h;
        break;
      }
      case "--generate-keyset":
        opts.generateOnly = true;
        break;
      case "--maker": {
        const addr = nextValue();
        if (!isAddress(addr)) {
          throw new Error(`Invalid --maker address "${addr}"`);
        }
        opts.makerAddress = getAddress(addr);
        break;
      }
      case "--epoch": {
        const ep = Number(nextValue());
        if (!Number.isInteger(ep) || ep < 1) {
          throw new Error(`Invalid --epoch "${ep}". Must be a positive integer.`);
        }
        opts.epoch = ep;
        break;
      }
      case "--api":
        opts.apiBaseUrl = nextValue().replace(/\/+$/, "");
        break;
      case "--rpc":
        opts.rpcUrl = nextValue();
        break;
      case "--vault": {
        const addr = nextValue();
        if (!isAddress(addr)) throw new Error(`Invalid --vault address "${addr}"`);
        opts.vaultAddress = getAddress(addr);
        break;
      }
      case "--router": {
        const addr = nextValue();
        if (!isAddress(addr)) throw new Error(`Invalid --router address "${addr}"`);
        opts.routerAddress = getAddress(addr);
        break;
      }
      case "--dry-run":
        opts.dryRun = true;
        break;
      default:
        throw new Error(`Unknown CLI flag: ${arg}. Run with --help for usage.`);
    }
  }

  return opts;
}

/**
 * Exact decimal string multiplication returning scaled integer units for `quoteDecimals`.
 * Avoids floating-point rounding drift when computing `quoteAmount = baseAmount * price`.
 */
function multiplyDecimalsToUnits(
  aStr: string,
  bStr: string,
  targetDecimals: number
): bigint {
  const cleanA = aStr.trim();
  const cleanB = bStr.trim();
  if (!/^\d+(\.\d+)?$/.test(cleanA)) {
    throw new Error(`Invalid decimal amount: "${aStr}"`);
  }
  if (!/^\d+(\.\d+)?$/.test(cleanB)) {
    throw new Error(`Invalid decimal price: "${bStr}"`);
  }

  const [aInt, aFrac = ""] = cleanA.split(".");
  const [bInt, bFrac = ""] = cleanB.split(".");
  const productInt = BigInt(aInt + aFrac) * BigInt(bInt + bFrac);
  const inputDecimals = aFrac.length + bFrac.length;

  if (targetDecimals >= inputDecimals) {
    return productInt * 10n ** BigInt(targetDecimals - inputDecimals);
  }
  return productInt / 10n ** BigInt(inputDecimals - targetDecimals);
}

function findBuiltinToken(tokenRef: string): SdkTokenInfo | null {
  const cleaned = tokenRef.trim();
  for (const info of Object.values(ELYSIUM_SDK_TOKENS)) {
    if (
      info.symbol.toLowerCase() === cleaned.toLowerCase() ||
      info.address.toLowerCase() === cleaned.toLowerCase()
    ) {
      return info;
    }
  }
  return null;
}

async function resolvePairTokens(
  pairStr: string,
  apiBaseUrl: string,
  dryRun: boolean
): Promise<{ base: SdkTokenInfo; quote: SdkTokenInfo }> {
  const parts = pairStr.split("/").map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) {
    throw new Error(`Invalid --pair "${pairStr}". Expected format BASE/QUOTE (e.g. QNTM/WHYPE).`);
  }

  const [baseRef, quoteRef] = parts;
  let base = findBuiltinToken(baseRef);
  let quote = findBuiltinToken(quoteRef);

  if ((!base || !quote) && !dryRun) {
    const live = await fetchLivePairs(apiBaseUrl);
    for (const token of live.tokens) {
      if (
        !base &&
        (token.symbol.toLowerCase() === baseRef.toLowerCase() ||
          token.address.toLowerCase() === baseRef.toLowerCase())
      ) {
        base = token;
      }
      if (
        !quote &&
        (token.symbol.toLowerCase() === quoteRef.toLowerCase() ||
          token.address.toLowerCase() === quoteRef.toLowerCase())
      ) {
        quote = token;
      }
    }
    for (const p of live.pairs) {
      if (
        !base &&
        ((p.baseSymbol && p.baseSymbol.toLowerCase() === baseRef.toLowerCase()) ||
          p.baseToken.toLowerCase() === baseRef.toLowerCase())
      ) {
        base = {
          symbol: p.baseSymbol ?? baseRef,
          name: p.baseSymbol ?? baseRef,
          address: getAddress(p.baseToken),
          decimals: p.baseDecimals ?? 18,
        };
      }
      if (
        !quote &&
        ((p.quoteSymbol && p.quoteSymbol.toLowerCase() === quoteRef.toLowerCase()) ||
          p.quoteToken.toLowerCase() === quoteRef.toLowerCase())
      ) {
        quote = {
          symbol: p.quoteSymbol ?? quoteRef,
          name: p.quoteSymbol ?? quoteRef,
          address: getAddress(p.quoteToken),
          decimals: p.quoteDecimals ?? 18,
        };
      }
    }
  }

  if (!base && isAddress(baseRef)) {
    base = {
      symbol: baseRef.slice(0, 8),
      name: baseRef,
      address: getAddress(baseRef),
      decimals: 18,
    };
  }
  if (!quote && isAddress(quoteRef)) {
    quote = {
      symbol: quoteRef.slice(0, 8),
      name: quoteRef,
      address: getAddress(quoteRef),
      decimals: 18,
    };
  }

  if (!base || !quote) {
    throw new Error(
      `Could not resolve pair "${pairStr}". Known tokens: ${Object.keys(
        ELYSIUM_SDK_TOKENS
      ).join(", ")}, or pass 0x addresses.`
    );
  }

  return { base, quote };
}

function nextLocalUnusedLeaf(keyset: MakerKeyset): number | null {
  const capacity = 1 << keyset.treeHeight;
  const used = new Set(keyset.usedLeaves);
  for (let i = 0; i < capacity; i++) {
    if (!used.has(i)) return i;
  }
  return null;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.generateOnly) {
    const outPath = opts.keysetPath ?? "./maker-keyset.json";
    const generated = generateMakerKeyset(opts.treeHeight, {
      makerAddress: opts.makerAddress,
    });
    const savedPath = saveMakerKeyset(outPath, generated);
    console.log(
      JSON.stringify(
        {
          action: "generate-keyset",
          file: savedPath,
          treeHeight: generated.treeHeight,
          totalLeaves: 1 << generated.treeHeight,
          merkleRoot: generated.merkleRoot,
          pubSeed: generated.pubSeed,
          makerAddress: generated.makerAddress ?? null,
        },
        null,
        2
      )
    );
    return;
  }

  // 1. Load or generate keyset
  let keyset: MakerKeyset;
  let keysetSource: "file" | "ephemeral";
  if (opts.keysetPath && fs.existsSync(opts.keysetPath)) {
    keyset = loadMakerKeyset(opts.keysetPath);
    keysetSource = "file";
  } else if (opts.dryRun) {
    keyset = generateMakerKeyset(opts.treeHeight, {
      label: `Ephemeral Dry-Run Maker Keyset (h=${opts.treeHeight})`,
      makerAddress: opts.makerAddress ?? DRY_RUN_FALLBACK_MAKER,
    });
    keysetSource = "ephemeral";
  } else {
    throw new Error(
      opts.keysetPath
        ? `Keyset file not found at ${opts.keysetPath}. Generate one first with --generate-keyset --keyset ${opts.keysetPath}`
        : "Live mode requires --keyset <path>. Pass --dry-run to test with an ephemeral keyset."
    );
  }

  const totalLeaves = 1 << keyset.treeHeight;
  const makerAddress: Address =
    opts.makerAddress ??
    keyset.makerAddress ??
    (opts.dryRun
      ? DRY_RUN_FALLBACK_MAKER
      : (() => {
          throw new Error(
            "Live mode requires --maker <0x...> (or makerAddress stored in keyset JSON)."
          );
        })());

  // 2. Resolve trading pair and exact scaled amounts
  const { base, quote } = await resolvePairTokens(
    opts.pair,
    opts.apiBaseUrl,
    opts.dryRun
  );

  const baseAmount = parseUnits(opts.baseAmount, base.decimals);
  const quoteAmount = multiplyDecimalsToUnits(
    opts.baseAmount,
    opts.price,
    quote.decimals
  );
  if (baseAmount <= 0n || quoteAmount <= 0n) {
    throw new Error("Computed baseAmount and quoteAmount must both be > 0.");
  }

  const makerSellsBase = opts.side === "sell";
  const expiry = BigInt(Math.floor(Date.now() / 1000) + opts.ttl);

  // 3. Determine safe unused WOTS+ leaf index & epoch
  let leafIndex: number | null;
  let keyEpoch: bigint;

  if (opts.dryRun) {
    leafIndex = nextLocalUnusedLeaf(keyset);
    keyEpoch = BigInt(opts.epoch ?? 1);
  } else {
    const usage = await inspectOnChainLeafUsage(
      opts.rpcUrl,
      opts.vaultAddress,
      keyset.merkleRoot,
      totalLeaves,
      {
        makerAddress,
        keyEpoch: opts.epoch,
        localUsedLeaves: keyset.usedLeaves,
      }
    );
    if (!usage.active) {
      throw new Error(
        `Maker ${makerAddress} has no active keyset registered on QuantumQuoteVault (${opts.vaultAddress}). Register Merkle root ${keyset.merkleRoot} on-chain first.`
      );
    }
    keyEpoch = usage.epoch ?? BigInt(opts.epoch ?? 1);
    leafIndex = await getNextUnusedLeaf(
      opts.rpcUrl,
      opts.vaultAddress,
      keyset.merkleRoot,
      totalLeaves,
      {
        makerAddress,
        keyEpoch,
        localUsedLeaves: keyset.usedLeaves,
      }
    );
  }

  if (leafIndex === null) {
    throw new Error(
      `All ${totalLeaves} WOTS+ leaves in keyset ${keyset.merkleRoot} are exhausted. Rotate to a fresh keyset.`
    );
  }

  // 4. Sign & publish (or dry-run verify & print)
  if (opts.mode === "sealed") {
    const res = await signAndPublishSealedQuote({
      keyset,
      leafIndex,
      maker: makerAddress,
      keyEpoch,
      baseToken: base.address,
      quoteToken: quote.address,
      makerSellsBase,
      baseAmount,
      quoteAmount,
      expiry,
      routerAddress: opts.routerAddress,
      apiBaseUrl: opts.apiBaseUrl,
      dryRun: opts.dryRun,
    });

    if (!opts.dryRun && opts.keysetPath) {
      keyset.usedLeaves = Array.from(new Set([...keyset.usedLeaves, leafIndex])).sort(
        (a, b) => a - b
      );
      saveMakerKeyset(opts.keysetPath, keyset);
    }

    console.log(
      JSON.stringify(
        {
          status: opts.dryRun ? "DRY_RUN_VERIFIED" : "PUBLISHED",
          mode: res.mode,
          network: `Elysium (${ELYSIUM_CHAIN_ID})`,
          endpoint: res.endpoint,
          keysetSource,
          treeHeight: keyset.treeHeight,
          totalLeaves,
          merkleRoot: keyset.merkleRoot,
          pubSeed: keyset.pubSeed,
          leafIndex: res.leafIndex,
          pair: `${base.symbol}/${quote.symbol}`,
          side: opts.side,
          baseAmountFormatted: `${formatUnits(baseAmount, base.decimals)} ${base.symbol}`,
          quoteAmountFormatted: `${formatUnits(quoteAmount, quote.decimals)} ${quote.symbol}`,
          price: opts.price,
          digest: res.digest,
          commitment: res.commitment,
          wotsVerification: res.verification,
          sealedRoundTripVerified: true,
          deskUrl: res.deskUrl,
          payload: res.payload,
          ...(res.response ? { apiResponse: res.response } : {}),
        },
        null,
        2
      )
    );
    return;
  }

  const res = await signAndPublishPublicQuote({
    keyset,
    leafIndex,
    maker: makerAddress,
    keyEpoch,
    baseToken: base.address,
    quoteToken: quote.address,
    makerSellsBase,
    baseAmount,
    quoteAmount,
    expiry,
    routerAddress: opts.routerAddress,
    apiBaseUrl: opts.apiBaseUrl,
    dryRun: opts.dryRun,
  });

  if (!opts.dryRun && opts.keysetPath) {
    keyset.usedLeaves = Array.from(new Set([...keyset.usedLeaves, leafIndex])).sort(
      (a, b) => a - b
    );
    saveMakerKeyset(opts.keysetPath, keyset);
  }

  console.log(
    JSON.stringify(
      {
        status: opts.dryRun ? "DRY_RUN_VERIFIED" : "PUBLISHED",
        mode: res.mode,
        network: `Elysium (${ELYSIUM_CHAIN_ID})`,
        endpoint: res.endpoint,
        keysetSource,
        treeHeight: keyset.treeHeight,
        totalLeaves,
        merkleRoot: keyset.merkleRoot,
        pubSeed: keyset.pubSeed,
        leafIndex: res.leafIndex,
        pair: `${base.symbol}/${quote.symbol}`,
        side: opts.side,
        baseAmountFormatted: `${formatUnits(baseAmount, base.decimals)} ${base.symbol}`,
        quoteAmountFormatted: `${formatUnits(quoteAmount, quote.decimals)} ${quote.symbol}`,
        price: opts.price,
        digest: res.digest,
        wotsVerification: res.verification,
        payload: res.payload,
        ...(res.response ? { apiResponse: res.response } : {}),
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(
    "Quantum Maker Bot error:",
    err instanceof Error ? err.message : err
  );
  process.exit(1);
});
