export const PHONE_COLS = 8;

const BLOCK = 4;
const BLOCKS_PER_DESKTOP_ROW = 4;
const BLOCKS_PER_PHONE_ROW = PHONE_COLS / BLOCK;
const PHONE_ROWS_PER_BLOCK = 2;

export interface Cell {
  row: number;
  col: number;
}

/**
 * Where a pad of the 8x16 drum grid sits on a phone, or null if it is left out.
 * 18 columns cannot give a 24px touch target on a phone, so each sound keeps every
 * other velocity row and the eight 4x2 blocks stack two across.
 */
export function phoneCell(row: number, col: number): Cell | null {
  const localRow = row % BLOCK;
  if (localRow % PHONE_ROWS_PER_BLOCK !== 0) return null;
  const block =
    Math.floor(row / BLOCK) * BLOCKS_PER_DESKTOP_ROW + Math.floor(col / BLOCK);
  return {
    row:
      Math.floor(block / BLOCKS_PER_PHONE_ROW) * PHONE_ROWS_PER_BLOCK +
      localRow / PHONE_ROWS_PER_BLOCK,
    col: (block % BLOCKS_PER_PHONE_ROW) * BLOCK + (col % BLOCK),
  };
}
