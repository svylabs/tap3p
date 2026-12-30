import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTS_DIR = path.resolve(__dirname, "..");
const DEPLOYMENTS_PATH = path.join(CONTRACTS_DIR, "deployments", "local.json");

// Isolated port so tests never collide with a developer's local Anvil on 8545
const ANVIL_PORT = 18545;
const RPC_URL = `http://127.0.0.1:${ANVIL_PORT}`;
const CHAIN_ID = 31337;

// Standard Anvil deterministic accounts (matching DeployLocal.s.sol)
const PK = {
  deployer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  borrower: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  lp: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  uw1: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  uw2: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  keeper: "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
};

const WAD = 10n ** 18n;
const RAY = 10n ** 27n;
const DAY = 86400;
const ETH_A_HEX = "0x4554482d41000000000000000000000000000000000000000000000000000000"; // bytes32("ETH-A")
const POS_1_HEX = "0x0000000000000000000000000000000000000000000000000000000000000001"; // bytes32(1)

const ProtectionStatus = {
  NONE: 0n,
  PENDING_FOK: 1n,
  ACTIVE: 2n,
  KILLED_REFUNDED: 3n,
  SETTLED_REBORROW: 4n,
  SETTLED_FALLBACK: 5n,
  SETTLED_EARLY: 6n,
};

let anvilProc;
let deployment;
let baseSnapshotId;
let prevLocalJson = null;

async function rpc(method, params = []) {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) {
    throw new Error(`RPC ${method} error: ${json.error.message}`);
  }
  return json.result;
}

async function waitForAnvil(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const chainIdHex = await rpc("eth_chainId");
      if (parseInt(chainIdHex, 16) === CHAIN_ID) return;
    } catch {
      // keep polling until Anvil binds the port
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Anvil did not start on ${RPC_URL} within ${timeoutMs}ms`);
}

function castCall(to, sig, args = []) {
  return execFileSync("cast", ["call", "--rpc-url", RPC_URL, to, sig, ...args.map(String)], {
    cwd: CONTRACTS_DIR,
    encoding: "utf8",
  }).trim();
}

function castSend(privateKey, to, sig, args = []) {
  return execFileSync(
    "cast",
    ["send", "--rpc-url", RPC_URL, "--private-key", privateKey, to, sig, ...args.map(String)],
    {
      cwd: CONTRACTS_DIR,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  ).trim();
}

function parseUint(str) {
  return BigInt(str.trim().split(/\s+/)[0]);
}

function parseBool(str) {
  return str.trim() === "true";
}

function parseTuple(str) {
  const inner = str.trim().replace(/^\(/, "").replace(/\)$/, "");
  return inner.split(",").map((part) => part.trim());
}

function getPositionState(positionIdHex = POS_1_HEX) {
  const raw = castCall(
    deployment.contracts.makerAdapter,
    "getPositionState(bytes32)((address,address,address,uint256,uint256,uint256,uint256,uint256,bool))",
    [positionIdHex]
  );
  const f = parseTuple(raw);
  return {
    owner: f[0].toLowerCase(),
    collateralToken: f[1].toLowerCase(),
    stablecoin: f[2].toLowerCase(),
    collateralAmount: parseUint(f[3]),
    collateralValueWad: parseUint(f[4]),
    debtWad: parseUint(f[5]),
    lltvWad: parseUint(f[6]),
    maxSafeBorrowWad: parseUint(f[7]),
    isEncumbered: parseBool(f[8]),
  };
}

function getProtection(protId) {
  const raw = castCall(
    deployment.contracts.tap3pHub,
    "protections(uint256)(uint256,address,address,bytes32,address,uint8,uint8,address,uint256,uint256,uint256,uint32,uint64,uint64,uint64,uint256)",
    [protId]
  );
  const lines = raw.split("\n").map((l) => l.trim());
  return {
    id: parseUint(lines[0]),
    borrower: lines[1].toLowerCase(),
    adapter: lines[2].toLowerCase(),
    positionId: lines[3],
    stablecoin: lines[4].toLowerCase(),
    model: parseUint(lines[5]),
    status: parseUint(lines[6]),
    pool: lines[7].toLowerCase(),
    targetCoverage: parseUint(lines[8]),
    filledAmount: parseUint(lines[9]),
    totalFee: parseUint(lines[10]),
    durationDays: parseUint(lines[11]),
    fundingDeadline: parseUint(lines[12]),
    activatedAt: parseUint(lines[13]),
    expiresAt: parseUint(lines[14]),
    principalRecovered: parseUint(lines[15]),
  };
}

function quotePool(poolAddr, positionIdHex, coverage, durationDays) {
  const raw = castCall(
    poolAddr,
    "quote(address,bytes32,uint256,uint32)(bool,uint256,uint256,string)",
    [deployment.contracts.makerAdapter, positionIdHex, coverage, durationDays]
  );
  const lines = raw.split("\n").map((l) => l.trim());
  return {
    eligible: parseBool(lines[0]),
    feeRateWad: parseUint(lines[1]),
    feeAmount: parseUint(lines[2]),
    reason: lines[3]?.replace(/^"|"$/g, "") ?? "",
  };
}

function daiBalanceOf(addr) {
  return parseUint(castCall(deployment.contracts.dai, "balanceOf(address)(uint256)", [addr]));
}

function wethBalanceOf(addr) {
  return parseUint(castCall(deployment.contracts.weth, "balanceOf(address)(uint256)", [addr]));
}

async function warpSeconds(seconds) {
  await rpc("evm_increaseTime", [seconds]);
  await rpc("evm_mine");
}

async function getBlockTimestamp() {
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  return parseInt(block.timestamp, 16);
}

function setEthPrice(ethPriceWad) {
  // mat = 1.25 RAY => spot = ethPrice * 4 / 5, scaled from WAD to RAY (* 1e9)
  const spotRay = ((ethPriceWad * 4n) / 5n) * 10n ** 9n;
  castSend(PK.deployer, deployment.contracts.vat, "setSpot(bytes32,uint256)", [ETH_A_HEX, spotRay]);
  castSend(PK.deployer, deployment.contracts.morphoOracle, "setPrice(uint256)", [ethPriceWad * 10n ** 18n]);
  castSend(PK.deployer, deployment.contracts.swapRouter, "setPrice(address,uint256)", [
    deployment.contracts.weth,
    ethPriceWad,
  ]);
}

function getMorphoPositionState(positionIdHex) {
  const raw = castCall(
    deployment.contracts.makerAdapter ? deployment.contracts.morphoAdapter : "",
    "getPositionState(bytes32)((address,address,address,uint256,uint256,uint256,uint256,uint256,bool))",
    [positionIdHex]
  );
  const f = parseTuple(raw);
  return {
    owner: f[0].toLowerCase(),
    collateralToken: f[1].toLowerCase(),
    stablecoin: f[2].toLowerCase(),
    collateralAmount: parseUint(f[3]),
    collateralValueWad: parseUint(f[4]),
    debtWad: parseUint(f[5]),
    lltvWad: parseUint(f[6]),
    maxSafeBorrowWad: parseUint(f[7]),
    isEncumbered: parseBool(f[8]),
  };
}

function quoteMorphoPool(poolAddr, positionIdHex, coverage, durationDays) {
  const raw = castCall(
    poolAddr,
    "quote(address,bytes32,uint256,uint32)(bool,uint256,uint256,string)",
    [deployment.contracts.morphoAdapter, positionIdHex, coverage, durationDays]
  );
  const lines = raw.split("\n").map((l) => l.trim());
  return {
    eligible: parseBool(lines[0]),
    feeRateWad: parseUint(lines[1]),
    feeAmount: parseUint(lines[2]),
    reason: lines[3]?.replace(/^"|"$/g, "") ?? "",
  };
}

function morphoMarketTuple() {
  const { dai, weth, morphoOracle } = deployment.contracts;
  const zeroAddr = "0x0000000000000000000000000000000000000000";
  const lltv = 860000000000000000n; // 86% LLTV
  return `(${dai},${weth},${morphoOracle},${zeroAddr},${lltv})`;
}

function fmtWad(val, decimals = 2) {
  const whole = val / WAD;
  const scale = 10n ** BigInt(18 - decimals);
  const frac = ((val % WAD) / scale).toString().padStart(decimals, "0");
  return `${whole.toLocaleString("en-US")}.${frac}`;
}

function logStep(msg) {
  console.log(`    -> ${msg}`);
}

function assertTxReverts(fn, label) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  assert.equal(threw, true, `Expected transaction to revert: ${label}`);
  logStep(`[REVERTED as expected] ${label}`);
}

function assertApproxRel(actual, expected, maxBps, label) {
  const diff = actual > expected ? actual - expected : expected - actual;
  const maxDiff = (expected * BigInt(maxBps)) / 10_000n;
  assert.ok(diff <= maxDiff, `${label}: actual=${actual}, expected=${expected}, diff=${diff}`);
}

describe("Anvil End-to-End Tests with Mock Maker DSS Contracts", () => {
  before(async () => {
    if (fs.existsSync(DEPLOYMENTS_PATH)) {
      prevLocalJson = fs.readFileSync(DEPLOYMENTS_PATH, "utf8");
    }

    anvilProc = spawn(
      "anvil",
      ["--host", "127.0.0.1", "--port", String(ANVIL_PORT), "--chain-id", String(CHAIN_ID), "--silent"],
      { stdio: "ignore" }
    );

    await waitForAnvil();

    // Deploy Mock Maker DSS + Tap3pHub + MakerAdapter + UnderwriterPools + starter CDP #1
    execFileSync(
      "forge",
      [
        "script",
        "script/DeployLocal.s.sol:DeployLocal",
        "--rpc-url",
        RPC_URL,
        "--broadcast",
      ],
      { cwd: CONTRACTS_DIR, stdio: "pipe" }
    );

    deployment = JSON.parse(fs.readFileSync(DEPLOYMENTS_PATH, "utf8"));
    baseSnapshotId = await rpc("evm_snapshot");
  });

  beforeEach(async () => {
    const reverted = await rpc("evm_revert", [baseSnapshotId]);
    assert.equal(reverted, true, "Failed to revert Anvil snapshot");
    baseSnapshotId = await rpc("evm_snapshot");
  });

  after(() => {
    if (anvilProc && !anvilProc.killed) {
      anvilProc.kill("SIGTERM");
    }
    if (prevLocalJson !== null) {
      fs.writeFileSync(DEPLOYMENTS_PATH, prevLocalJson, "utf8");
    }
  });

  it("deploys all Mock Maker DSS & Tap3p contracts and seeds starter CDP #1", async () => {
    // Verify every deployed contract has bytecode on Anvil
    for (const [name, addr] of Object.entries(deployment.contracts)) {
      const code = await rpc("eth_getCode", [addr, "latest"]);
      assert.ok(code && code !== "0x", `Contract ${name} at ${addr} has no bytecode`);
    }

    // Verify seeded pools
    const coreIdle = parseUint(castCall(deployment.contracts.corePool, "idleLiquidity()(uint256)"));
    const alphaIdle = parseUint(castCall(deployment.contracts.alphaPool, "idleLiquidity()(uint256)"));
    assert.equal(coreIdle, 250_000n * WAD, "Core pool should be seeded with 250,000 DAI");
    assert.equal(alphaIdle, 150_000n * WAD, "Alpha pool should be seeded with 150,000 DAI");

    // Verify starter Maker CDP #1 (30 WETH collateral, 65,000 DAI debt, 80% LLTV)
    const st = getPositionState(POS_1_HEX);
    logStep(
      `Deployed ${Object.keys(deployment.contracts).length} contracts on Anvil (${RPC_URL}); corePool=${fmtWad(coreIdle)} DAI, alphaPool=${fmtWad(alphaIdle)} DAI`
    );
    logStep(
      `Starter CDP #1: collateral=${fmtWad(st.collateralAmount)} WETH ($${fmtWad(st.collateralValueWad)}), debt=${fmtWad(st.debtWad)} DAI, encumbered=${st.isEncumbered}`
    );
    assert.equal(st.owner, deployment.accounts.borrower.toLowerCase());
    assert.equal(st.collateralAmount, 30n * WAD);
    assert.equal(st.collateralValueWad, 96_000n * WAD);
    assert.equal(st.debtWad, 65_000n * WAD);
    assert.equal(st.lltvWad, (8n * WAD) / 10n);
    assert.equal(st.isEncumbered, false);

    // Verify isolated MakerPositionVault holds custody of CDP #1 in MockCdpManager
    const cdp1Vault = castCall(deployment.contracts.makerAdapter, "cdpVault(uint256)(address)", [1]).toLowerCase();
    const cdpOwnerInManager = castCall(deployment.contracts.cdpManager, "owns(uint256)(address)", [1]).toLowerCase();
    assert.notEqual(cdp1Vault, deployment.contracts.makerAdapter.toLowerCase());
    assert.equal(cdpOwnerInManager, cdp1Vault);
  });

  it("executes Instant Protection -> encumbrance -> crash/recovery -> Stage 1 full re-borrow settlement", async () => {
    const { tap3pHub, makerAdapter, corePool, dai } = deployment.contracts;
    const coverage = 30_000n * WAD;
    const durationDays = 14;

    const q = quotePool(corePool, POS_1_HEX, coverage, durationDays);
    logStep(`CorePool quote: coverage=${fmtWad(coverage)} DAI, duration=${durationDays}d, fee=${fmtWad(q.feeAmount)} DAI`);
    assert.equal(q.eligible, true, `Quote should be eligible (reason=${q.reason})`);
    assert.ok(q.feeAmount > 0n, "Fee must be non-zero");

    // Borrower approves fee & activates Instant Protection
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q.feeAmount]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      makerAdapter,
      POS_1_HEX,
      corePool,
      coverage,
      durationDays,
    ]);

    const protId = parseUint(
      castCall(tap3pHub, "activeProtectionForPosition(address,bytes32)(uint256)", [makerAdapter, POS_1_HEX])
    );
    assert.equal(protId, 1n);

    // Debt drops from $65k to $35k & position is encumbered
    const stMid = getPositionState(POS_1_HEX);
    logStep(`Protection #${protId} ACTIVE: debt dropped 65,000 -> ${fmtWad(stMid.debtWad)} DAI, encumbered=${stMid.isEncumbered}`);
    assert.equal(stMid.debtWad, 35_000n * WAD);
    assert.equal(stMid.isEncumbered, true);
    assert.equal(parseUint(castCall(corePool, "deployedLiquidity()(uint256)")), coverage);

    // Encumbrance blocks borrower from withdrawing collateral, drawing DAI, or reclaiming CDP
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "withdrawCollateral(uint256,uint256)", [1, WAD]),
      "withdrawCollateral while encumbered"
    );
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "borrowUserDai(uint256,uint256)", [1, 1_000n * WAD]),
      "borrowUserDai while encumbered"
    );
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "reclaimCdp(uint256)", [1]),
      "reclaimCdp while encumbered"
    );

    // Simulate -25% ETH crash ($3,200 -> $2,400) during window, then recovery to $3,000 before expiry
    logStep("Simulating ETH crash $3,200 -> $2,400, then recovery to $3,000 and warping +14d");
    setEthPrice(2_400n * WAD);
    setEthPrice(3_000n * WAD);
    await warpSeconds(durationDays * DAY);

    // Keeper settles at expiry -> Stage 1 Full Re-Borrow
    const poolBalBefore = daiBalanceOf(corePool);
    castSend(PK.keeper, tap3pHub, "settle(uint256,uint256)", [protId, 0]);

    const p = getProtection(protId);
    assert.equal(p.status, ProtectionStatus.SETTLED_REBORROW);
    assert.equal(p.principalRecovered, coverage);

    const stAfter = getPositionState(POS_1_HEX);
    logStep(
      `Settled (SETTLED_REBORROW): collateral=${fmtWad(stAfter.collateralAmount)} WETH (0 sold), debt=${fmtWad(stAfter.debtWad)} DAI, recovered=${fmtWad(p.principalRecovered)} DAI`
    );
    assert.equal(stAfter.collateralAmount, 30n * WAD, "Zero collateral sold on happy path");
    assertApproxRel(stAfter.debtWad, 65_000n * WAD, 1, "Debt restored to ~65k");
    assert.equal(stAfter.isEncumbered, false, "Encumbrance released");
    assert.equal(daiBalanceOf(corePool) - poolBalBefore, coverage, "Pool received 100% principal");
    assert.equal(parseUint(castCall(corePool, "deployedLiquidity()(uint256)")), 0n);
    assert.equal(parseUint(castCall(corePool, "realizedLoss()(uint256)")), 0n);
  });

  it("executes Stage 2 fallback collateral sale when ETH stays crashed (-28%) at expiry", async () => {
    const { tap3pHub, makerAdapter, corePool, dai } = deployment.contracts;
    const coverage = 30_000n * WAD;
    const durationDays = 10;

    const q = quotePool(corePool, POS_1_HEX, coverage, durationDays);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q.feeAmount]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      makerAdapter,
      POS_1_HEX,
      corePool,
      coverage,
      durationDays,
    ]);

    // Crash WETH to $2,300 and keep it crashed through expiry
    logStep("Activated $30k protection (10d); crashing ETH -28% to $2,300 and warping +10d");
    setEthPrice(2_300n * WAD);
    await warpSeconds(durationDays * DAY);

    const poolBalBefore = daiBalanceOf(corePool);
    castSend(PK.keeper, tap3pHub, "settle(uint256,uint256)", [1, 0]);

    const p = getProtection(1);
    assert.equal(p.status, ProtectionStatus.SETTLED_FALLBACK);
    assert.equal(p.principalRecovered, coverage, "Underwriter pool made 100% whole via fallback");
    assert.equal(daiBalanceOf(corePool) - poolBalBefore, coverage);
    assert.equal(parseUint(castCall(corePool, "realizedLoss()(uint256)")), 0n);

    const stAfter = getPositionState(POS_1_HEX);
    logStep(
      `Settled (SETTLED_FALLBACK): sold=${fmtWad(30n * WAD - stAfter.collateralAmount)} WETH, residual=${fmtWad(stAfter.collateralAmount)} WETH, pool recovered=${fmtWad(p.principalRecovered)} DAI (0 bad debt)`
    );
    assert.ok(stAfter.collateralAmount < 30n * WAD, "Some WETH must have been sold");
    assert.ok(stAfter.collateralAmount > 0n, "Borrower retains residual WETH");
    assert.equal(stAfter.isEncumbered, false);
  });

  it("records exact bad debt on UnderwriterPool under severe insolvency (-45% crash)", async () => {
    const { tap3pHub, makerAdapter, corePool, dai } = deployment.contracts;
    const coverage = 30_000n * WAD;
    const durationDays = 10;

    const q = quotePool(corePool, POS_1_HEX, coverage, durationDays);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q.feeAmount]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      makerAdapter,
      POS_1_HEX,
      corePool,
      coverage,
      durationDays,
    ]);

    // Severe crash: 30 WETH * $1,800 = $54,000 < $65,000 total debt
    logStep("Activated $30k protection (10d); crashing ETH -45% to $1,800 and warping +10d");
    setEthPrice(1_800n * WAD);
    await warpSeconds(durationDays * DAY);

    castSend(PK.keeper, tap3pHub, "settle(uint256,uint256)", [1, 0]);

    const p = getProtection(1);
    const badDebt = parseUint(castCall(corePool, "realizedLoss()(uint256)"));
    logStep(
      `Settled (SETTLED_FALLBACK): recovered=${fmtWad(p.principalRecovered)} DAI, pool realizedLoss=${fmtWad(badDebt)} DAI`
    );
    assert.equal(p.status, ProtectionStatus.SETTLED_FALLBACK);
    assert.ok(p.principalRecovered > 0n && p.principalRecovered < coverage, "Partial recovery under insolvency");
    assert.equal(badDebt, coverage - p.principalRecovered, "Exact bad debt recorded on pool");
    assert.equal(parseUint(castCall(corePool, "deployedLiquidity()(uint256)")), 0n);
  });

  it("syndicates a Fill-or-Kill intent across two underwriters and settles pro-rata", async () => {
    const { tap3pHub, makerAdapter, dai } = deployment.contracts;
    const { underwriter1, underwriter2 } = deployment.accounts;
    const coverage = 30_000n * WAD;
    const fee = 600n * WAD;
    const now = await getBlockTimestamp();
    const deadline = now + 6 * 3600;

    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, fee]);
    castSend(PK.borrower, tap3pHub, "createFokIntent(address,bytes32,uint256,uint32,uint256,uint64)", [
      makerAdapter,
      POS_1_HEX,
      coverage,
      7,
      fee,
      deadline,
    ]);

    // UW1 funds 40% ($12,000) -> still PENDING_FOK
    castSend(PK.uw1, dai, "approve(address,uint256)", [tap3pHub, 12_000n * WAD]);
    castSend(PK.uw1, tap3pHub, "fundFokIntent(uint256,uint256)", [1, 12_000n * WAD]);
    logStep("UW1 funded 12,000 DAI (40%) -> status=PENDING_FOK");
    assert.equal(getProtection(1).status, ProtectionStatus.PENDING_FOK);

    // UW2 funds remaining 60% ($18,000) -> immediately ACTIVE
    castSend(PK.uw2, dai, "approve(address,uint256)", [tap3pHub, 18_000n * WAD]);
    castSend(PK.uw2, tap3pHub, "fundFokIntent(uint256,uint256)", [1, 18_000n * WAD]);
    logStep("UW2 funded 18,000 DAI (60%) -> 100% filled -> status=ACTIVE, debt=35,000 DAI");
    assert.equal(getProtection(1).status, ProtectionStatus.ACTIVE);
    assert.equal(getPositionState(POS_1_HEX).debtWad, 35_000n * WAD);

    // Warp 7 days and settle
    await warpSeconds(7 * DAY);
    castSend(PK.keeper, tap3pHub, "settle(uint256,uint256)", [1, 0]);
    assert.equal(getProtection(1).status, ProtectionStatus.SETTLED_REBORROW);

    // Claim pro-rata principal + fee
    const uw1Before = daiBalanceOf(underwriter1);
    castSend(PK.uw1, tap3pHub, "claimUnderwriterPayout(uint256)", [1]);
    const uw1Payout = daiBalanceOf(underwriter1) - uw1Before;
    assert.equal(uw1Payout, 12_240n * WAD, "UW1 gets $12,000 + $240 fee");

    const uw2Before = daiBalanceOf(underwriter2);
    castSend(PK.uw2, tap3pHub, "claimUnderwriterPayout(uint256)", [1]);
    const uw2Payout = daiBalanceOf(underwriter2) - uw2Before;
    logStep(`Settled at day 7: UW1 claimed ${fmtWad(uw1Payout)} DAI, UW2 claimed ${fmtWad(uw2Payout)} DAI`);
    assert.equal(uw2Payout, 18_360n * WAD, "UW2 gets $18,000 + $360 fee");
  });

  it("kills an expired unfilled FOK intent and refunds borrower fee + partial underwriter deposit", async () => {
    const { tap3pHub, makerAdapter, dai } = deployment.contracts;
    const { borrower, underwriter1 } = deployment.accounts;
    const coverage = 30_000n * WAD;
    const fee = 600n * WAD;
    const now = await getBlockTimestamp();
    const deadline = now + 6 * 3600;

    const borrowerBefore = daiBalanceOf(borrower);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, fee]);
    castSend(PK.borrower, tap3pHub, "createFokIntent(address,bytes32,uint256,uint32,uint256,uint64)", [
      makerAdapter,
      POS_1_HEX,
      coverage,
      7,
      fee,
      deadline,
    ]);

    const uw1Before = daiBalanceOf(underwriter1);
    castSend(PK.uw1, dai, "approve(address,uint256)", [tap3pHub, 10_000n * WAD]);
    castSend(PK.uw1, tap3pHub, "fundFokIntent(uint256,uint256)", [1, 10_000n * WAD]);

    // Warp past funding deadline and kill
    await warpSeconds(6 * 3600 + 10);
    castSend(PK.keeper, tap3pHub, "killExpiredFokIntent(uint256)", [1]);

    assert.equal(getProtection(1).status, ProtectionStatus.KILLED_REFUNDED);
    assert.equal(daiBalanceOf(borrower), borrowerBefore, "Borrower fee refunded 100%");

    castSend(PK.uw1, tap3pHub, "claimFokRefund(uint256)", [1]);
    logStep("Expired FOK intent killed: borrower $600 fee & UW1 $10,000 deposit refunded 100%");
    assert.equal(daiBalanceOf(underwriter1), uw1Before, "UW1 deposit refunded 100%");
  });

  it("supports early self-repayment and subsequent CDP reclaim to borrower", async () => {
    const { tap3pHub, makerAdapter, corePool, cdpManager, dai } = deployment.contracts;
    const { borrower } = deployment.accounts;
    const coverage = 25_000n * WAD;

    const q = quotePool(corePool, POS_1_HEX, coverage, 14);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q.feeAmount + coverage]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      makerAdapter,
      POS_1_HEX,
      corePool,
      coverage,
      14,
    ]);

    await warpSeconds(3 * DAY);
    castSend(PK.borrower, tap3pHub, "earlyRepay(uint256)", [1]);
    logStep("Borrower self-repaid $25,000 on day 3 -> status=SETTLED_EARLY, encumbrance released");

    assert.equal(getProtection(1).status, ProtectionStatus.SETTLED_EARLY);
    assert.equal(getPositionState(POS_1_HEX).isEncumbered, false);
    assert.equal(parseUint(castCall(corePool, "deployedLiquidity()(uint256)")), 0n);

    // Borrower can now reclaim CDP custody from MakerAdapter
    castSend(PK.borrower, makerAdapter, "reclaimCdp(uint256)", [1]);
    logStep(`CDP #1 ownership reclaimed back to borrower (${borrower})`);
    assert.equal(
      castCall(cdpManager, "owns(uint256)(address)", [1]).toLowerCase(),
      borrower.toLowerCase(),
      "CDP ownership returned to borrower"
    );
  });

  it("blocks concurrent protections and allows sequential protections on the same CDP", async () => {
    const { tap3pHub, makerAdapter, corePool, alphaPool, dai } = deployment.contracts;

    // Protection #1 via Core Pool
    const q1 = quotePool(corePool, POS_1_HEX, 25_000n * WAD, 7);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q1.feeAmount + 2_000n * WAD]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      makerAdapter,
      POS_1_HEX,
      corePool,
      25_000n * WAD,
      7,
    ]);

    // Concurrent protection on the same CDP must revert
    assertTxReverts(
      () =>
        castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
          makerAdapter,
          POS_1_HEX,
          alphaPool,
          10_000n * WAD,
          7,
        ]),
      "concurrent Instant protection"
    );

    // Settle Protection #1 at expiry
    await warpSeconds(7 * DAY);
    castSend(PK.keeper, tap3pHub, "settle(uint256,uint256)", [1, 0]);
    assert.equal(
      parseUint(castCall(tap3pHub, "activeProtectionForPosition(address,bytes32)(uint256)", [makerAdapter, POS_1_HEX])),
      0n
    );

    // Protection #2 via Alpha Pool on the same CDP
    const q2 = quotePool(alphaPool, POS_1_HEX, 30_000n * WAD, 14);
    assert.equal(q2.eligible, true);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q2.feeAmount]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      makerAdapter,
      POS_1_HEX,
      alphaPool,
      30_000n * WAD,
      14,
    ]);

    assert.equal(
      parseUint(castCall(tap3pHub, "activeProtectionForPosition(address,bytes32)(uint256)", [makerAdapter, POS_1_HEX])),
      2n
    );
    const history = castCall(tap3pHub, "getPositionProtections(address,bytes32)(uint256[])", [
      makerAdapter,
      POS_1_HEX,
    ]);
    logStep(`Settled Prot #1 (CorePool) -> activated Prot #2 (AlphaPool); history=${history}`);
    assert.equal(history, "[1, 2]", "Both sequential protections recorded in history");
  });

  it("prevents original CDP owner from borrowing, withdrawing, reclaiming, or bypassing via CdpManager/Vat", async () => {
    const { tap3pHub, makerAdapter, corePool, cdpManager, vat, dai } = deployment.contracts;
    const { borrower } = deployment.accounts;
    const coverage = 30_000n * WAD;

    const q = quotePool(corePool, POS_1_HEX, coverage, 14);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q.feeAmount]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      makerAdapter,
      POS_1_HEX,
      corePool,
      coverage,
      14,
    ]);

    const urn = castCall(cdpManager, "urns(uint256)(address)", [1]);

    // 1. Blocked via MakerAdapter while encumbered (borrow, repay, withdraw, reclaim, execute)
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "borrowUserDai(uint256,uint256)", [1, 1_000n * WAD]),
      "makerAdapter.borrowUserDai while encumbered"
    );
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "repayUserDebt(uint256,uint256)", [1, 1_000n * WAD]),
      "makerAdapter.repayUserDebt while encumbered"
    );
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "withdrawCollateral(uint256,uint256)", [1, WAD]),
      "makerAdapter.withdrawCollateral while encumbered"
    );
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "reclaimCdp(uint256)", [1]),
      "makerAdapter.reclaimCdp while encumbered"
    );
    assertTxReverts(
      () =>
        castSend(PK.borrower, makerAdapter, "execute(bytes32,address,uint256,bytes)", [
          POS_1_HEX,
          cdpManager,
          0,
          "0x",
        ]),
      "makerAdapter.execute while encumbered"
    );
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "setEncumbered(bytes32,bool)", [POS_1_HEX, false]),
      "makerAdapter.setEncumbered by original owner"
    );
    assertTxReverts(
      () =>
        castSend(PK.borrower, makerAdapter, "borrowDebt(bytes32,address,uint256,address)", [
          POS_1_HEX,
          dai,
          1_000n * WAD,
          borrower,
        ]),
      "makerAdapter.borrowDebt by original owner"
    );

    // 2. Blocked directly via MockCdpManager
    assertTxReverts(
      () => castSend(PK.borrower, cdpManager, "frob(uint256,int256,int256)", [1, 0, 1_000n * WAD]),
      "cdpManager.frob borrow directly"
    );
    assertTxReverts(
      () => castSend(PK.borrower, cdpManager, "frob(uint256,int256,int256)", [1, -WAD, 0]),
      "cdpManager.frob withdraw directly"
    );
    assertTxReverts(
      () => castSend(PK.borrower, cdpManager, "give(uint256,address)", [1, borrower]),
      "cdpManager.give steal ownership"
    );
    assertTxReverts(
      () => castSend(PK.borrower, cdpManager, "flux(uint256,address,uint256)", [1, borrower, WAD]),
      "cdpManager.flux move collateral"
    );
    assertTxReverts(
      () => castSend(PK.borrower, cdpManager, "move(uint256,address,uint256)", [1, borrower, 1_000n * WAD * RAY]),
      "cdpManager.move move internal DAI"
    );

    // 3. Blocked directly via MockVat on the underlying urn
    assertTxReverts(
      () =>
        castSend(PK.borrower, vat, "frob(bytes32,address,address,address,int256,int256)", [
          ETH_A_HEX,
          urn,
          borrower,
          borrower,
          0,
          1_000n * WAD,
        ]),
      "vat.frob borrow directly on urn"
    );
    assertTxReverts(
      () =>
        castSend(PK.borrower, vat, "frob(bytes32,address,address,address,int256,int256)", [
          ETH_A_HEX,
          urn,
          borrower,
          urn,
          -WAD,
          0,
        ]),
      "vat.frob withdraw directly on urn"
    );
    assertTxReverts(
      () => castSend(PK.borrower, vat, "flux(bytes32,address,address,uint256)", [ETH_A_HEX, urn, borrower, WAD]),
      "vat.flux directly on urn"
    );
    assertTxReverts(
      () => castSend(PK.borrower, vat, "move(address,address,uint256)", [urn, borrower, 1_000n * WAD * RAY]),
      "vat.move directly on urn"
    );

    // Verify CDP state remained completely unchanged
    const st = getPositionState(POS_1_HEX);
    logStep(
      `All 14 bypass attempts reverted; CDP #1 intact: collateral=${fmtWad(st.collateralAmount)} WETH, debt=${fmtWad(st.debtWad)} DAI, encumbered=${st.isEncumbered}`
    );
    assert.equal(st.collateralAmount, 30n * WAD, "Collateral unchanged");
    assert.equal(st.debtWad, 35_000n * WAD, "Debt unchanged at $35k");
    assert.equal(st.isEncumbered, true, "Still encumbered");
  });

  it("transfers an existing Maker-opened CDP into MakerAdapter, enforces protection, and locks out original owner & prior delegate", async () => {
    const { tap3pHub, makerAdapter, corePool, cdpManager, vat, ethJoin, daiJoin, weth, dai } =
      deployment.contracts;
    const { borrower, underwriter1: priorDelegate } = deployment.accounts;

    // 1. Borrower opens a fresh CDP #2 directly on MockCdpManager (outside MakerAdapter)
    castSend(PK.borrower, cdpManager, "open(bytes32,address)", [ETH_A_HEX, borrower]);
    const cdpId = parseUint(castCall(cdpManager, "cdpi()(uint256)"));
    assert.equal(cdpId, 2n);
    const pos2Hex = "0x" + cdpId.toString(16).padStart(64, "0");
    const urn2 = castCall(cdpManager, "urns(uint256)(address)", [cdpId]);

    // Deposit 20 WETH & borrow 40,000 DAI directly via Maker DSS contracts
    castSend(PK.borrower, weth, "approve(address,uint256)", [ethJoin, 20n * WAD]);
    castSend(PK.borrower, ethJoin, "join(address,uint256)", [urn2, 20n * WAD]);
    castSend(PK.borrower, cdpManager, "frob(uint256,int256,int256)", [cdpId, 20n * WAD, 40_000n * WAD]);
    castSend(PK.borrower, cdpManager, "move(uint256,address,uint256)", [cdpId, borrower, 40_000n * WAD * RAY]);
    castSend(PK.borrower, vat, "hope(address)", [daiJoin]);
    castSend(PK.borrower, daiJoin, "exit(address,uint256)", [borrower, 40_000n * WAD]);

    // Grant a delegate permission BEFORE transferring custody
    castSend(PK.borrower, cdpManager, "cdpAllow(uint256,address,uint256)", [cdpId, priorDelegate, 1]);

    // 2. Transfer CDP #2 to MakerAdapter via cdpAllow + importCdp
    castSend(PK.borrower, cdpManager, "cdpAllow(uint256,address,uint256)", [cdpId, makerAdapter, 1]);
    castSend(PK.borrower, makerAdapter, "importCdp(uint256)", [cdpId]);
    logStep(`Opened CDP #${cdpId} directly on CdpManager (20 WETH / 40,000 DAI), granted prior delegate, transferred to MakerAdapter`);

    const cdpVault = castCall(makerAdapter, "cdpVault(uint256)(address)", [cdpId]).toLowerCase();
    assert.equal(
      castCall(cdpManager, "owns(uint256)(address)", [cdpId]).toLowerCase(),
      cdpVault,
      "Isolated MakerPositionVault holds custody of transferred CDP"
    );

    // 3. Activate protection on transferred CDP #2
    const coverage = 20_000n * WAD;
    const q = quotePool(corePool, pos2Hex, coverage, 14);
    assert.equal(q.eligible, true, `Quote should be eligible (reason=${q.reason})`);

    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q.feeAmount]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      makerAdapter,
      pos2Hex,
      corePool,
      coverage,
      14,
    ]);

    // Verify protection is immediately effective
    const stMid = getPositionState(pos2Hex);
    logStep(`Protection active on transferred CDP #${cdpId}: debt dropped 40,000 -> ${fmtWad(stMid.debtWad)} DAI, encumbered=${stMid.isEncumbered}`);
    assert.equal(stMid.collateralAmount, 20n * WAD);
    assert.equal(stMid.debtWad, 20_000n * WAD, "Debt reduced from $40k to $20k");
    assert.equal(stMid.isEncumbered, true);

    // 4. Original owner & prior delegate cannot borrow, withdraw, reclaim, or bypass via CdpManager/Vat
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "borrowUserDai(uint256,uint256)", [cdpId, 1_000n * WAD]),
      "borrower borrowUserDai on transferred CDP"
    );
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "withdrawCollateral(uint256,uint256)", [cdpId, WAD]),
      "borrower withdrawCollateral on transferred CDP"
    );
    assertTxReverts(
      () => castSend(PK.borrower, makerAdapter, "reclaimCdp(uint256)", [cdpId]),
      "borrower reclaimCdp while protected"
    );
    assertTxReverts(
      () => castSend(PK.borrower, cdpManager, "frob(uint256,int256,int256)", [cdpId, 0, 1_000n * WAD]),
      "borrower direct cdpManager.frob"
    );
    assertTxReverts(
      () => castSend(PK.uw1, cdpManager, "frob(uint256,int256,int256)", [cdpId, 0, 1_000n * WAD]),
      "prior delegate direct cdpManager.frob"
    );
    assertTxReverts(
      () => castSend(PK.uw1, cdpManager, "give(uint256,address)", [cdpId, priorDelegate]),
      "prior delegate direct cdpManager.give"
    );
    assertTxReverts(
      () =>
        castSend(PK.borrower, vat, "frob(bytes32,address,address,address,int256,int256)", [
          ETH_A_HEX,
          urn2,
          borrower,
          borrower,
          0,
          1_000n * WAD,
        ]),
      "borrower direct vat.frob"
    );

    // 5. Settle at expiry and reclaim CDP #2 back to borrower
    await warpSeconds(14 * DAY);
    castSend(PK.keeper, tap3pHub, "settle(uint256,uint256)", [1, 0]);
    castSend(PK.borrower, makerAdapter, "reclaimCdp(uint256)", [cdpId]);
    logStep(`Settled at day 14 and reclaimed CDP #${cdpId} back to borrower (${borrower})`);

    assert.equal(
      castCall(cdpManager, "owns(uint256)(address)", [cdpId]).toLowerCase(),
      borrower.toLowerCase(),
      "Borrower reclaimed CDP #2 after settlement"
    );
  });

  it("Morpho Blue: opens custodial position, enforces encumbrance & owner lockout, and settles Stage 1 re-borrow", async () => {
    const { tap3pHub, morphoAdapter, morpho, corePool, weth, dai } = deployment.contracts;
    const { borrower } = deployment.accounts;
    const mp = morphoMarketTuple();

    // 1. Open Morpho position via MorphoAdapter
    castSend(PK.borrower, morphoAdapter, "openPosition((address,address,address,address,uint256))", [mp]);
    const posIdHex = "0x" + (1n).toString(16).padStart(64, "0");
    const posRec = castCall(
      morphoAdapter,
      "positions(bytes32)(address,address,bytes32,(address,address,address,address,uint256),bool)",
      [posIdHex]
    ).split("\n");
    const vault = posRec[1].trim();

    castSend(PK.borrower, weth, "approve(address,uint256)", [morphoAdapter, 30n * WAD]);
    castSend(PK.borrower, morphoAdapter, "supplyCollateral(bytes32,uint256)", [posIdHex, 30n * WAD]);
    castSend(PK.borrower, morphoAdapter, "borrowUser(bytes32,uint256)", [posIdHex, 65_000n * WAD]);
    logStep(`Opened Morpho position #1 (vault=${vault}): 30 WETH / 65,000 DAI (86% LLTV)`);

    // 2. Activate Instant Protection ($30k, 14d)
    const coverage = 30_000n * WAD;
    const q = quoteMorphoPool(corePool, posIdHex, coverage, 14);
    assert.equal(q.eligible, true, `Morpho quote should be eligible (reason=${q.reason})`);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q.feeAmount]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      morphoAdapter,
      posIdHex,
      corePool,
      coverage,
      14,
    ]);

    const stMid = getMorphoPositionState(posIdHex);
    logStep(`Morpho protection ACTIVE: debt dropped 65,000 -> ${fmtWad(stMid.debtWad)} DAI, encumbered=${stMid.isEncumbered}`);
    assertApproxRel(stMid.debtWad, 35_000n * WAD, 1, "Debt reduced to $35k");
    assert.equal(stMid.isEncumbered, true);

    // 3. Original owner locked out on MorphoAdapter AND directly on Morpho Blue
    assertTxReverts(
      () => castSend(PK.borrower, morphoAdapter, "borrowUser(bytes32,uint256)", [posIdHex, 1_000n * WAD]),
      "morphoAdapter.borrowUser while encumbered"
    );
    assertTxReverts(
      () => castSend(PK.borrower, morphoAdapter, "repayUserDebt(bytes32,uint256)", [posIdHex, 1_000n * WAD]),
      "morphoAdapter.repayUserDebt while encumbered"
    );
    assertTxReverts(
      () => castSend(PK.borrower, morphoAdapter, "withdrawCollateral(bytes32,uint256)", [posIdHex, WAD]),
      "morphoAdapter.withdrawCollateral while encumbered"
    );
    assertTxReverts(
      () =>
        castSend(PK.borrower, morphoAdapter, "execute(bytes32,address,uint256,bytes)", [
          posIdHex,
          morpho,
          0,
          "0x",
        ]),
      "morphoAdapter.execute while encumbered"
    );
    assertTxReverts(
      () =>
        castSend(PK.borrower, morpho, "borrow((address,address,address,address,uint256),uint256,uint256,address,address)", [
          mp,
          1_000n * WAD,
          0,
          vault,
          borrower,
        ]),
      "morpho.borrow directly on custodial vault"
    );
    assertTxReverts(
      () =>
        castSend(PK.borrower, morpho, "withdrawCollateral((address,address,address,address,uint256),uint256,address,address)", [
          mp,
          WAD,
          vault,
          borrower,
        ]),
      "morpho.withdrawCollateral directly on custodial vault"
    );

    // 4. Crash & recovery -> Stage 1 re-borrow settlement
    setEthPrice(2_400n * WAD);
    setEthPrice(3_000n * WAD);
    await warpSeconds(14 * DAY);

    const poolBalBefore = daiBalanceOf(corePool);
    castSend(PK.keeper, tap3pHub, "settle(uint256,uint256)", [1, 0]);

    const stAfter = getMorphoPositionState(posIdHex);
    logStep(
      `Morpho settled (SETTLED_REBORROW): collateral=${fmtWad(stAfter.collateralAmount)} WETH (0 sold), debt=${fmtWad(stAfter.debtWad)} DAI`
    );
    assert.equal(getProtection(1).status, ProtectionStatus.SETTLED_REBORROW);
    assert.equal(stAfter.collateralAmount, 30n * WAD);
    assertApproxRel(stAfter.debtWad, 65_000n * WAD, 1, "Debt restored to $65k");
    assert.equal(stAfter.isEncumbered, false);
    assert.equal(daiBalanceOf(corePool) - poolBalBefore, coverage);
  });

  it("Morpho Blue: migrates existing EOA position via zero-fee flashLoan, activates protection, and settles Stage 2 fallback", async () => {
    const { tap3pHub, morphoAdapter, morpho, corePool, weth, dai } = deployment.contracts;
    const { borrower } = deployment.accounts;
    const mp = morphoMarketTuple();

    // 1. Borrower opens a position directly on Morpho Blue (outside MorphoAdapter)
    castSend(PK.borrower, weth, "approve(address,uint256)", [morpho, 30n * WAD]);
    castSend(PK.borrower, morpho, "supplyCollateral((address,address,address,address,uint256),uint256,address,bytes)", [
      mp,
      30n * WAD,
      borrower,
      "0x",
    ]);
    castSend(PK.borrower, morpho, "borrow((address,address,address,address,uint256),uint256,uint256,address,address)", [
      mp,
      65_000n * WAD,
      0,
      borrower,
      borrower,
    ]);

    // 2. Atomically migrate existing Morpho position into MorphoAdapter via zero-fee flashLoan
    castSend(PK.borrower, morpho, "setAuthorization(address,bool)", [morphoAdapter, true]);
    castSend(PK.borrower, morphoAdapter, "migratePosition((address,address,address,address,uint256))", [mp]);

    const posIdHex = "0x" + (1n).toString(16).padStart(64, "0");
    const posRec = castCall(
      morphoAdapter,
      "positions(bytes32)(address,address,bytes32,(address,address,address,address,uint256),bool)",
      [posIdHex]
    ).split("\n");
    const vault = posRec[1].trim();
    logStep(`Migrated existing Morpho EOA position into custodial vault=${vault} via zero-fee flashLoan`);

    // 3. Activate Instant Protection ($30k, 10d)
    const coverage = 30_000n * WAD;
    const q = quoteMorphoPool(corePool, posIdHex, coverage, 10);
    assert.equal(q.eligible, true);
    castSend(PK.borrower, dai, "approve(address,uint256)", [tap3pHub, q.feeAmount]);
    castSend(PK.borrower, tap3pHub, "activateInstantProtection(address,bytes32,address,uint256,uint32)", [
      morphoAdapter,
      posIdHex,
      corePool,
      coverage,
      10,
    ]);

    // Verify borrower cannot bypass directly on Morpho Blue
    assertTxReverts(
      () =>
        castSend(PK.borrower, morpho, "borrow((address,address,address,address,uint256),uint256,uint256,address,address)", [
          mp,
          1_000n * WAD,
          0,
          vault,
          borrower,
        ]),
      "migrated Morpho vault direct borrow"
    );

    // 4. Crash ETH -28% to $2,300 and settle via Stage 2 fallback collateral sale
    logStep("Crashing ETH -28% to $2,300 and warping +10d -> Stage 2 fallback collateral sale");
    setEthPrice(2_300n * WAD);
    await warpSeconds(10 * DAY);

    const poolBalBefore = daiBalanceOf(corePool);
    castSend(PK.keeper, tap3pHub, "settle(uint256,uint256)", [1, 0]);

    const p = getProtection(1);
    const stAfter = getMorphoPositionState(posIdHex);
    logStep(
      `Morpho settled (SETTLED_FALLBACK): sold=${fmtWad(30n * WAD - stAfter.collateralAmount)} WETH, residual=${fmtWad(stAfter.collateralAmount)} WETH, pool recovered=${fmtWad(p.principalRecovered)} DAI`
    );
    assert.equal(p.status, ProtectionStatus.SETTLED_FALLBACK);
    assert.equal(p.principalRecovered, coverage);
    assert.equal(daiBalanceOf(corePool) - poolBalBefore, coverage);
    assert.ok(stAfter.collateralAmount < 30n * WAD && stAfter.collateralAmount > 0n);
    assert.equal(stAfter.isEncumbered, false);
  });
});
