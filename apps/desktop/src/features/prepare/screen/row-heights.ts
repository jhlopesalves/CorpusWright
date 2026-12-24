/** Prefix sums for a virtual reader whose wrapped lines have different heights. */
export class RowHeights {
  private readonly tree: Float64Array;
  private readonly sizes: Float64Array;

  readonly length: number;

  constructor(length: number, estimate: number) {
    this.length = length;
    this.sizes = new Float64Array(length).fill(estimate);
    this.tree = new Float64Array(length + 1);
    for (let i = 1; i <= length; i++) this.tree[i] = (i & -i) * estimate;
  }

  offset(index: number): number {
    let total = 0;
    for (let i = Math.min(index, this.length); i > 0; i -= i & -i) total += this.tree[i];
    return total;
  }

  measure(index: number, height: number): boolean {
    const delta = height - this.sizes[index];
    if (!Number.isFinite(delta) || Math.abs(delta) < 0.25 || height <= 0) return false;
    this.sizes[index] = height;
    for (let i = index + 1; i <= this.length; i += i & -i) this.tree[i] += delta;
    return true;
  }

  rowAt(offset: number): number {
    let low = 0, high = this.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.offset(middle + 1) <= offset) low = middle + 1;
      else high = middle;
    }
    return Math.max(0, Math.min(low, this.length - 1));
  }
}
