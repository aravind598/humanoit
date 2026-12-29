/** Source vertex IDs used by complete triangles, without renumbering or copying attributes.
 * @param {Readonly<ArrayLike<number | undefined>> | null | undefined} index - Absent for sequential corners.
 * @param {number} count - Number of stored vertices.
 * @returns {{ids: Readonly<Uint32Array> | null, valid: boolean}} Null IDs mean all vertices are used.
 */
function referencedVertices(index, count) {
  const cornersPerFace = 3
  if (index === null || index === undefined) {
    return {ids: null, valid: count % cornersPerFace === 0}
  }

  // A byte per stored vertex avoids a large hash set for densely indexed meshes.
  const marked = new Uint8Array(count)
  const end = index.length - (index.length % cornersPerFace)
  let valid = end === index.length
  let used = 0
  for (let at = 0; at < end; at += 1) {
    const vertex = index[at]
    if (vertex === undefined || !Number.isInteger(vertex) || vertex < 0 || vertex >= count) {
      valid = false
    } else if (marked[vertex] === 0) {
      marked[vertex] = 1
      used += 1
    }
  }
  const ids = new Uint32Array(used)
  let slot = 0
  for (let vertex = 0; vertex < count; vertex += 1) {
    if (marked[vertex] === 1) {
      ids[slot] = vertex
      slot += 1
    }
  }
  return {ids, valid}
}

/** Stored XYZ offsets used by this component, in original vertex order.
 * @param {Readonly<ArrayLike<number | undefined>> | null | undefined} index - Original triangle indices.
 * @param {number} count - Number of stored vertices.
 * @yields {number} Offsets into three-lane attribute storage.
 */
function* referencedOffsets(index, count) {
  const {ids} = referencedVertices(index, count)
  if (ids === null) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      yield vertex * 3
    }
  } else {
    for (const vertex of ids) {
      yield vertex * 3
    }
  }
}

export {referencedOffsets, referencedVertices}
