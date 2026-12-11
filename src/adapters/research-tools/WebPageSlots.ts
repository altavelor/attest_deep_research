import { WebResultCapacityError } from "@application/sources";

/** Counts the evidence slots shared by page reservations and opened pages, one per handle. */
export class WebPageSlots {
  private readonly slots = new Map<string, { reservations: number } | "committed">();

  constructor(private readonly maxSlots: number) {}

  remaining(): number {
    return Math.max(0, this.maxSlots - this.slots.size);
  }

  assertSlotAvailable(resultId?: string): void {
    if ((resultId === undefined || !this.slots.has(resultId)) && this.remaining() === 0) {
      throw new WebResultCapacityError(this.maxSlots);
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
