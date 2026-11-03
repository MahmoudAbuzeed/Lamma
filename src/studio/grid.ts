export interface GridLayoutCell {
  row: number;
  col: number;
  block?: boolean;
}

export interface GridSlot {
  number: number;
  direction: 'across' | 'down';
  row: number;
  col: number;
  length: number;
  cells: Array<[number, number]>;
}

/**
 * Standard crossword numbering: a cell gets a number when it starts an across
 * or a down run of at least two open cells, in reading order.
 */
export function gridSlots(
  rows: number,
  cols: number,
  cells: GridLayoutCell[],
): {
  numbers: Array<{ row: number; col: number; number: number }>;
  slots: GridSlot[];
} {
  const blocked = new Set(
    cells.filter((c) => c.block).map((c) => `${c.row},${c.col}`),
  );
  const open = (r: number, c: number) =>
    r >= 0 && c >= 0 && r < rows && c < cols && !blocked.has(`${r},${c}`);
  const numbers: Array<{ row: number; col: number; number: number }> = [];
  const slots: GridSlot[] = [];
  let next = 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!open(r, c)) continue;
      const startsAcross = !open(r, c - 1) && open(r, c + 1);
      const startsDown = !open(r - 1, c) && open(r + 1, c);
      if (!startsAcross && !startsDown) continue;
      const number = next++;
      numbers.push({ row: r, col: c, number });
      if (startsAcross) {
        const run: Array<[number, number]> = [];
        for (let cc = c; open(r, cc); cc++) run.push([r, cc]);
        slots.push({
          number,
          direction: 'across',
          row: r,
          col: c,
          length: run.length,
          cells: run,
        });
      }
      if (startsDown) {
        const run: Array<[number, number]> = [];
        for (let rr = r; open(rr, c); rr++) run.push([rr, c]);
        slots.push({
          number,
          direction: 'down',
          row: r,
          col: c,
          length: run.length,
          cells: run,
        });
      }
    }
  }
  return { numbers, slots };
}
