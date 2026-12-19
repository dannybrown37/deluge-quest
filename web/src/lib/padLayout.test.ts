import { describe, expect, it } from "vitest";
import { PHONE_COLS, phoneCell } from "./padLayout";

describe("phoneCell", () => {
  it.each([
    { row: 0, col: 0, expected: { row: 0, col: 0 } },
    { row: 2, col: 3, expected: { row: 1, col: 3 } },
    { row: 0, col: 4, expected: { row: 0, col: 4 } },
    { row: 0, col: 8, expected: { row: 2, col: 0 } },
    { row: 2, col: 15, expected: { row: 3, col: 7 } },
    { row: 4, col: 0, expected: { row: 4, col: 0 } },
    { row: 6, col: 15, expected: { row: 7, col: 7 } },
  ])("moves pad $row,$col to $expected", ({ row, col, expected }) => {
    expect(phoneCell(row, col)).toEqual(expected);
  });

  it.each([1, 3, 5, 7])("leaves out row %i", (row) => {
    expect(phoneCell(row, 0)).toBeNull();
  });

  it("fills an 8x8 grid with no gaps and no overlaps", () => {
    const cells = new Set<string>();
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 16; col++) {
        const cell = phoneCell(row, col);
        if (!cell) continue;
        expect(cell.row).toBeLessThan(8);
        expect(cell.col).toBeLessThan(PHONE_COLS);
        cells.add(`${cell.row},${cell.col}`);
      }
    }
    expect(cells.size).toBe(8 * PHONE_COLS);
  });
});
