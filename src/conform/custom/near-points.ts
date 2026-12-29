import {Vector3} from 'three'

/*
 * The scan points close enough to the template's hands and feet to matter, for the scan to template match in
 * `missed-scan.ts`.
 */
const axes = 3,
  none = 0,
  // Cells per axis; far more than a scan needs.
  cells = 4096,
  cellSize = 4,
  cellOf = (value: number): number => Math.floor(value / cellSize),
  keyOf = (x: number, y: number, z: number): number => (x * cells + y) * cells + z,
  /**
   * Find the triangles with a chosen corner.
   * @param {ArrayLike<number>} corners - Triangle corners.
   * @param {(vertex: number) => boolean} isChosen - Whether a vertex is chosen.
   * @returns {number[]} The corners of those triangles.
   */
  facesWith = (corners: ArrayLike<number>, isChosen: (vertex: number) => boolean): number[] => {
    const chosen: number[] = []
    for (let first = none; first < corners.length; first += axes) {
      const face = [corners[first] ?? none, corners[first + 1] ?? none, corners[first + 2] ?? none]
      if (face.some(vertex => isChosen(vertex))) {
        chosen.push(...face)
      }
    }
    return chosen
  },
  // Visit the cells that a box touches.
  eachCell = (
    low: Readonly<Vector3>,
    high: Readonly<Vector3>,
    visit: (key: number, cell: readonly number[]) => void
  ): void => {
    for (let x = cellOf(low.x); x <= cellOf(high.x); x += 1) {
      for (let y = cellOf(low.y); y <= cellOf(high.y); y += 1) {
        for (let z = cellOf(low.z); z <= cellOf(high.z); z += 1) {
          visit(keyOf(x, y, z), [x, y, z])
        }
      }
    }
  },
  /**
   * Find the points that may lie within a distance of some triangles. None within it is missed.
   * @param {readonly number[]} points - Point ids.
   * @param {ArrayLike<number>} source - Point positions.
   * @param {ArrayLike<number>} positions - Triangle corner positions.
   * @param {ArrayLike<number>} corners - Triangle corners.
   * @param {number} distance - Largest distance.
   * @returns {number[]} The ids of the close points.
   */
  pointsNear = (
    points: readonly number[],
    source: ArrayLike<number>,
    positions: ArrayLike<number>,
    corners: ArrayLike<number>,
    distance: number
  ): number[] => {
    const high = new Vector3(),
      low = new Vector3(),
      near = new Set<number>(),
      point = new Vector3(),
      taken = new Map<number, readonly number[]>()
    for (let corner = none; corner < corners.length; corner += axes) {
      low.fromArray(positions, (corners[corner] ?? none) * axes)
      high.copy(low)
      for (let at = corner + 1; at < corner + axes; at += 1) {
        point.fromArray(positions, (corners[at] ?? none) * axes)
        low.min(point)
        high.max(point)
      }
      eachCell(low, high, (key, cell) => {
        taken.set(key, cell)
      })
    }
    // The corners of a cell, moved outward by the distance.
    for (const cell of taken.values()) {
      low.fromArray(cell).multiplyScalar(cellSize)
      high.copy(low).addScalar(cellSize + distance)
      eachCell(low.subScalar(distance), high, key => {
        near.add(key)
      })
    }
    return points.filter(id => {
      const first = id * axes
      return near.has(
        keyOf(
          cellOf(source[first] ?? none),
          cellOf(source[first + 1] ?? none),
          cellOf(source[first + 2] ?? none)
        )
      )
    })
  }

export {facesWith, pointsNear}
