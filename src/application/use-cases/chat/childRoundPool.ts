import type { SubAgentRoundClaims } from "@application/ports/subAgent";
import { RoundPool, type ValidatedJsonValue } from "@core/research";

/**
 * The sub-agent round pool of one Thinking parent run. Each submission key is charged one full
 * child allowance once and refunded only when every claim of that key was refunded; a finished
 * child returns the unused part of its allowance that its telemetry shows, an unreadable count nothing.
 */
export class ChildRoundPool implements SubAgentRoundClaims {
  private readonly pool: RoundPool;
  private readonly openClaims = new Map<string, number>();

  constructor(
    total: number,
    private readonly allowance: number,
  ) {
    this.pool = new RoundPool(total);
  }

  claim(key: string): boolean {
    const open = this.openClaims.get(key);
    if (open === undefined && !this.pool.claim(this.allowance)) return false;
    this.openClaims.set(key, (open ?? 0) + 1);
    return true;
  }

  refund(key: string): void {
    const open = this.openClaims.get(key);
    if (open === undefined) return;
    if (open > 1) this.openClaims.set(key, open - 1);
    else {
      this.openClaims.delete(key);
      this.pool.release(this.allowance);
    }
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
