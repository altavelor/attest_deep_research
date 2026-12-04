import { WebResultCapacityError } from "@application/sources";

/** Counts listed handles separately from the evidence slots shared by reservations and opened pages. */
export class ListedWebCapacity {
  private listed = 0;
  private readonly slots = new Map<string, { reservations: number } | "committed">();

  constructor(
    private readonly maxListed: number,
    private readonly maxEvidence: number,
  ) {}

  assertCanRegister(fetch: boolean): void {
    if (fetch) {
      this.assertSlotAvailable();
    } else if (this.listed >= this.maxListed) {
      throw new WebResultCapacityError(this.maxListed);
    }
  }

  register(resultId: string, fetch: boolean): void {
    if (fetch) this.commit(resultId);
    else this.listed += 1;
  }

  remaining(): number {
    return Math.max(0, this.maxEvidence - this.slots.size);
  }

  assertSlotAvailable(resultId?: string): void {
    if ((resultId === undefined || !this.slots.has(resultId)) && this.remaining() === 0) {
      throw new WebResultCapacityError(this.maxEvidence);
    }
  }

  commit(resultId: string): void {
    this.assertSlotAvailable(resultId);
    this.slots.set(resultId, "committed");
  }

  reserve(resultId: string): (() => void) | null {
    let slot = this.slots.get(resultId);
    if (slot === "committed") return () => {};
    if (slot === undefined) {
      if (this.remaining() === 0) return null;
      slot = { reservations: 0 };
      this.slots.set(resultId, slot);
    }
    const reserved = slot;
    reserved.reservations += 1;
    let released = false;
    return () => {
      if (released || this.slots.get(resultId) !== reserved) return;
      released = true;
      reserved.reservations -= 1;
      if (reserved.reservations === 0) this.slots.delete(resultId);
    };
  }
}
