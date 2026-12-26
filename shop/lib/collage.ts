// Pictures of different shapes in rows, like a photo wall: everything in a row is one height, and every row
// fills the width with nothing cropped. The rows are worked out here, so the page needs no script to lay them out.

/** A row's width for its height, on a phone, a tablet, a computer and a very wide screen. globals.css has the matching widths. */
export const ROWS = [1.9, 3, 4.25, 5.6]

/** Splits shapes (width / height), in order, into the rows closest to the wanted one. Gives each row's length and how far off they are. */
export function rows(shapes: number[], want: number): { lengths: number[]; off: number } {
  const best: { lengths: number[]; off: number }[] = [{ lengths: [], off: 0 }]
  for (let end = 1; end <= shapes.length; end++) {
    best[end] = { lengths: [], off: Infinity }
    for (let start = end - 1, wide = 0; start >= 0; start--) {
      wide += shapes[start]
      const off = best[start].off + Math.log(wide / want) ** 2
      if (off < best[end].off) best[end] = { lengths: [...best[start].lengths, end - start], off }
    }
  }
  return best[shapes.length]
}

/** Moves pictures about until the rows come out even at every width. The first stays first. */
export function arrange<T>(items: T[], shape: (item: T) => number): T[] {
  const off = (list: T[]) => ROWS.reduce((sum, want) => sum + rows(list.map(shape), want).off, 0)
  let list = items, least = off(list)
  for (let better = true; better;) {
    better = false
    for (let from = 1; from < items.length; from++) for (let to = 1; to < items.length; to++) {
      const moved = list.toSpliced(from, 1).toSpliced(to, 0, list[from]), now = off(moved)
      if (now < least - 1e-9) { list = moved; least = now; better = true }
    }
  }
  return list
}

/** For each picture, its share of its row's width and how many gaps the row has, at each of ROWS. */
export function shares(shapes: number[]): { share: number; gaps: number }[][] {
  const at = ROWS.map(want => {
    let start = 0
    return rows(shapes, want).lengths.flatMap(length => {
      const row = shapes.slice(start, start += length), wide = row.reduce((a, b) => a + b)
      return row.map(s => ({ share: s / wide, gaps: length - 1 }))
    })
  })
  return shapes.map((_, i) => at.map(row => row[i]))
}
