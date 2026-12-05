import type { SubAgentRoundClaims } from "@application/ports/subAgent";
import { RoundPool, type ValidatedJsonValue } from "@core/research";

/**
 * The sub-agent round pool of one Thinking parent run. Each submission key is charged one full
 * child allowance once; a child that finishes returns the part of its allowance its telemetry
 * shows unused, and a result without a readable non-negative round count returns nothing.
 */
export class ChildRoundPool implements SubAgentRoundClaims {
  private readonly pool: RoundPool;
  private readonly charged = new Set<string>();

  constructor(
    total: number,
    private readonly allowance: number,
  ) {
    this.pool = new RoundPool(total);
  }

  claim(key: string): boolean {
    if (this.charged.has(key)) return true;
    if (!this.pool.claim(this.allowance)) return false;
    this.charged.add(key);
    return true;
  }

  refund(key: string): void {
    if (this.charged.delete(key)) this.pool.release(this.allowance);
  }

  releaseUnused(telemetry: ValidatedJsonValue): void {
    const rounds = roundsOf(telemetry);
    if (rounds !== null) this.pool.release(this.allowance - rounds);
  }
}

function roundsOf(telemetry: ValidatedJsonValue): number | null {
  const rounds = (telemetry as { rounds?: unknown } | null)?.rounds;
  return typeof rounds === "number" && rounds >= 0 ? rounds : null;
}
