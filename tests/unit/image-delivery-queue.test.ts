import { ImageDeliveryQueue, PICTURE_DELIVERY_FRAME } from "@application/research";
import { MAX_DESCRIPTION_CHARS, MAX_PICTURE_QUESTION_CHARS } from "@core/media";

function picture(handle: string, description: string, base64 = "AAAA") {
  return {
    part: { handle, mimeType: "image/png" as const, base64, width: 4, height: 3 },
    description,
  };
}

describe("ImageDeliveryQueue", () => {
  it("hands the queued pictures over once as one user message, the model's note inside the frame", () => {
    const queue = new ImageDeliveryQueue(5);
    const long = "x".repeat(MAX_DESCRIPTION_CHARS + 50);
    const exact = "q".repeat(MAX_PICTURE_QUESTION_CHARS);

    queue.enqueue(
      [picture("img_1", "a bridge\u202e\nat dusk"), picture("img_2", "")],
      "Which arch?",
    );
    queue.enqueue([picture("img_3", long)], `${exact}!`);
    queue.enqueue([picture("img_4", "d")], exact);
    const message = queue.take()!;
    const notes = message.content.split("\n").filter((line) => line.startsWith("Your note"));

    expect(message.role).toBe("user");
    expect(message.images?.map((part) => part.handle)).toEqual([
      "img_1",
      "img_2",
      "img_3",
      "img_4",
    ]);
    expect(message.content.startsWith(PICTURE_DELIVERY_FRAME)).toBe(true);
    expect(message.content).toContain("img_1: a bridge at dusk\nimg_2\nimg_3: xxx");
    expect(message.content).not.toContain("x".repeat(MAX_DESCRIPTION_CHARS + 1));
    const label = "Your note about these pictures (not from the user): ";
    expect(notes.map((line) => line.slice(label.length).length)).toEqual([
      "Which arch?".length,
      MAX_PICTURE_QUESTION_CHARS,
      MAX_PICTURE_QUESTION_CHARS,
    ]);
    expect(notes[0]).toBe(`${label}Which arch?`);
    expect(notes[2]).toBe(`${label}${exact}`);
    expect(message.content.indexOf(notes[0]!)).toBeLessThan(message.content.indexOf("img_1:"));
    expect(queue.take()).toBeUndefined();
  });

  it("refuses the pictures over the run's count or byte limit and reports what it took", () => {
    const queue = new ImageDeliveryQueue(2);
    const first = queue.enqueue(
      [picture("img_1", "a"), picture("img_2", "b"), picture("img_3", "c")],
      "first?",
    );
    const second = queue.enqueue([picture("img_4", "d")], "second?");
    const message = queue.take()!;
    const bytes = new ImageDeliveryQueue(9, 8);
    const fits = bytes.enqueue([picture("a", "", "1234"), picture("b", "", "5678")]);
    const over = bytes.enqueue([picture("c", "", "9")]);

    expect([first, second, queue.remaining]).toEqual([
      { accepted: 2, refused: 1 },
      { accepted: 0, refused: 1 },
      0,
    ]);
    expect(message.images?.map((part) => part.handle)).toEqual(["img_1", "img_2"]);
    expect(message.content).toContain("first?");
    expect(message.content).not.toContain("second?");
    expect([fits, over, bytes.remaining]).toEqual([
      { accepted: 2, refused: 0 },
      { accepted: 0, refused: 1 },
      7,
    ]);
  });

  it("counts a picture already in view as accepted at no cost and never queues it again", () => {
    const queue = new ImageDeliveryQueue(2);

    queue.enqueue([picture("img_1", "a")]);
    const again = queue.enqueue([picture("img_1", "a"), picture("img_2", "b")]);
    const message = queue.take()!;

    expect(again).toEqual({ accepted: 2, refused: 0 });
    expect(queue.remaining).toBe(0);
    expect(queue.view("img_1")).toEqual({ width: 4, height: 3 });
    expect(queue.view("img_9")).toBeUndefined();
    expect(message.images?.map((part) => part.handle)).toEqual(["img_1", "img_2"]);
    expect(queue.enqueue([picture("img_1", "a")])).toEqual({ accepted: 1, refused: 0 });
    expect(queue.take()).toBeUndefined();
  });
});
