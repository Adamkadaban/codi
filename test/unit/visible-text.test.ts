import { expect, it } from "vitest";

import { findHidden, withoutHidden } from "@/lib/redaction/visible-text";

const WIDTH = 100;
const HEIGHT = 20;

function blank() {
  return { data: new Uint8Array(WIDTH * HEIGHT * 4).fill(255), width: WIDTH, height: HEIGHT };
}

it("keeps letters that share a box or touch, as in 'fi' and slanted text", () => {
  const withText = blank();
  for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel += 3)
    withText.data.fill(0, pixel * 4, pixel * 4 + 3);
  const box = (left: number, right: number) => ({ left, right, top: 4, bottom: 16 });
  const content = {
    text: "fi(l) find",
    boxes: [
      box(0, 10),
      box(0, 10),
      box(9, 16),
      box(12, 15),
      box(14, 20),
      null,
      ...[box(24, 34), box(24, 34), box(34, 42), box(42, 50)],
    ],
  };
  const hidden = findHidden(content, withText, blank(), 1);
  expect(withoutHidden(content, hidden).text).toBe("fi(l) find");
});
