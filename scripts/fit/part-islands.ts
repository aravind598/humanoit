import {Vector3} from 'three'

// Matches the listing a person or agent can still read. Fragmented surfaces need a reviewed mask.
const limits = {islands: 1000, triangle: 3, xyz: 3},
  /**
   * UV seams and hard edges repeat vertices, so equal positions count as one here. The export never welds.
   * @param {Readonly<ArrayLike<number>>} positions - Three coordinates per vertex.
   * @param {readonly number[]} triangles - Source-order corners.
   * @returns {number[]} For each corner, the first vertex used at its position.
   */
  weldCorners = (positions: Readonly<ArrayLike<number>>, triangles: readonly number[]): number[] => {
    const places = new Map<string, number>()
    return triangles.map(vertex => {
      const key = String(new Vector3().fromArray(positions, vertex * limits.xyz).toArray()),
        place = places.get(key) ?? vertex
      places.set(key, place)
      return place
    })
  },
  // Stops one island past the limit, so the caller decides what too many means.
  group = (triangles: readonly number[], places?: readonly number[]): readonly (readonly number[])[] => {
    const edges = new Map<string, number>(),
      islands = new Map<number, number[]>(),
      parents = new Map<number, number>(),
      // Path splitting keeps long strips near linear without recursion.
      root = (vertex: number): number => {
        let at = vertex,
          above = parents.get(at) ?? at
        while (above !== at) {
          parents.set(at, parents.get(above) ?? above)
          at = above
          above = parents.get(at) ?? at
        }
        return at
      }
    for (const [corner, vertex] of triangles.entries()) {
      const first = triangles[corner - (corner % limits.triangle)] ?? vertex
      parents.set(root(vertex), root(first))
    }
    // Faces that share an edge between two positions join. A shared point or a zero-length edge does not.
    for (const [corner, place] of places?.entries() ?? []) {
      const next = corner - (corner % limits.triangle) + ((corner + 1) % limits.triangle),
        end = places?.[next] ?? place,
        key = `${String(Math.min(place, end))},${String(Math.max(place, end))}`,
        vertex = triangles[corner] ?? place
      if (place !== end) {
        parents.set(root(vertex), root(edges.get(key) ?? vertex))
        edges.set(key, vertex)
      }
    }
    for (let corner = 0; corner < triangles.length; corner += limits.triangle) {
      const key = root(triangles[corner] ?? corner),
        faces = islands.get(key) ?? []
      faces.push(corner / limits.triangle)
      islands.set(key, faces)
      if (islands.size > limits.islands) {
        break
      }
    }
    return [...islands.values()]
  },
  /**
   * Group triangles that reach each other through shared vertex indices, and through shared edge positions
   * when places are given. Otherwise equal positions under different indices stay apart.
   * @param {readonly number[]} triangles - Source-order corners of one primitive, within the reader's budget.
   * @param {readonly number[]} [places] - Welded corners from weldCorners.
   * @returns {readonly (readonly number[])[]} Ascending face numbers of each island, ordered by first face.
   */
  findIslands = (
    triangles: readonly number[],
    places?: readonly number[]
  ): readonly (readonly number[])[] => {
    const islands = group(triangles, places)
    if (islands.length > limits.islands) {
      throw new Error('More than 1,000 islands. The surface is too fragmented. Use a mask instead.')
    }
    return islands
  },
  /**
   * Islands by vertex index. Positions join them only when asked, or for a surface that would otherwise be
   * refused, so the IDs of every surface that already lists stay the same.
   * @param {object} surface - Positions and source-order corners of one primitive, and whether to join.
   * @returns {object} The islands, and whether edge positions joined them.
   */
  surfaceIslands = ({
    joinEdges = false,
    positions,
    triangles
  }: Readonly<{
    joinEdges?: boolean
    positions: Readonly<ArrayLike<number>>
    triangles: readonly number[]
  }>): Readonly<{
    byPosition: boolean
    islands: readonly (readonly number[])[]
  }> => {
    const indexed = group(triangles)
    if (!joinEdges && indexed.length <= limits.islands) {
      return {byPosition: false, islands: indexed}
    }
    return {byPosition: true, islands: findIslands(triangles, weldCorners(positions, triangles))}
  }

export {findIslands, surfaceIslands, weldCorners}
