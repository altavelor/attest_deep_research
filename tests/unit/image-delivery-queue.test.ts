import { ImageDeliveryQueue, PICTURE_DELIVERY_FRAME } from "@application/research";
import { MAX_DESCRIPTION_CHARS } from "@core/media";

function picture(handle: string, description: string) {
  return {
    part: { handle, mimeType: "image/png" as const, base64: "AAAA", width: 4, height: 3 },
    description,
  };
}

describe("ImageDeliveryQueue", () => {
  it("hands the queued pictures over once as one user message under the delivery frame", () => {
    const queue = new ImageDeliveryQueue(5);
    const long = "x".repeat(MAX_DESCRIPTION_CHARS + 50);

    queue.enqueue([picture("img_1", "a bridge\nat dusk"), picture("img_2", "")], "Which arch?");
    queue.enqueue([picture("img_3", long)]);
    const message = queue.take()!;

    expect(message.role).toBe("user");
    expect(message.images?.map((part) => part.handle)).toEqual(["img_1", "img_2", "img_3"]);
    expect(message.content.startsWith(PICTURE_DELIVERY_FRAME)).toBe(true);
    expect(message.content).toContain("img_1: a bridge at dusk\nimg_2\nimg_3: xxx");
    expect(message.content).not.toContain("x".repeat(MAX_DESCRIPTION_CHARS + 1));
    expect(message.content).toContain("Question: Which arch?");
    expect(queue.take()).toBeUndefined();
  });

  it("refuses the pictures over the run limit and reports what it took", () => {
    const queue = new ImageDeliveryQueue(2);

    const first = queue.enqueue(
      [picture("img_1", "a"), picture("img_2", "b"), picture("img_3", "c")],
      "first?",
    );
    const second = queue.enqueue([picture("img_4", "d")], "second?");
    const message = queue.take()!;

    expect([first, second, queue.remaining]).toEqual([
      { accepted: 2, refused: 1 },
      { accepted: 0, refused: 1 },
      0,
    ]);
    expect(message.images?.map((part) => part.handle)).toEqual(["img_1", "img_2"]);
    expect(message.content).toContain("first?");
    expect(message.content).not.toContain("second?");
  });
});
