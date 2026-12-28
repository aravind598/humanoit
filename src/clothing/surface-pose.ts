import {Matrix4, Quaternion, Vector3} from 'three'

interface MatrixInput {
  readonly elements: readonly number[]
}
interface Offset {
  readonly translation: readonly [number, number, number]
  readonly rotation: readonly [number, number, number, number]
}
interface Refusal {
  readonly kind: 'unavailable'
  readonly reason: string
}
type Bound = Refusal | {readonly kind: 'bound'; readonly restOffset: Offset}
type Posed = Refusal | {readonly kind: 'posed'; readonly positions: Float32Array}

const tolerance = 1e-6,
  maxTranslation = 10,
  // Match the aggregate native project mesh limit (40,000 XYZ vertices).
  maxCoordinates = 120000,
  unitScale = new Vector3(1, 1, 1),
  refuse = (reason: string): Refusal => ({kind: 'unavailable', reason}),
  close = (a: number, b: number): boolean => Math.abs(a - b) <= tolerance,
  // Decomposition alone permits shear and reflection. Verify a proper unit-scale affine round trip.
  rigid = ({elements}: MatrixInput): Matrix4 | undefined => {
    if (
      elements.length !== 16 ||
      !elements.every(value => Number.isFinite(value)) ||
      elements[3] !== 0 ||
      elements[7] !== 0 ||
      elements[11] !== 0 ||
      elements[15] !== 1
    ) {
      return undefined
    }
    const matrix = new Matrix4().fromArray([...elements]),
      translation = new Vector3(),
      rotation = new Quaternion(),
      scale = new Vector3()
    const xAxis = new Vector3(),
      yAxis = new Vector3(),
      zAxis = new Vector3()
    matrix.extractBasis(xAxis, yAxis, zAxis)
    if (![xAxis.dot(yAxis), xAxis.dot(zAxis), yAxis.dot(zAxis)].every(value => close(value, 0))) {
      return undefined
    }
    matrix.decompose(translation, rotation, scale)
    const recomposed = new Matrix4().compose(translation, rotation.clone().normalize(), unitScale)
    return close(scale.x, 1) &&
      close(scale.y, 1) &&
      close(scale.z, 1) &&
      close(rotation.length(), 1) &&
      close(matrix.determinant(), 1) &&
      recomposed.elements.every((value, index) => close(value, elements.at(index) ?? Number.NaN))
      ? recomposed
      : undefined
  },
  bounded = (translation: readonly number[]): boolean =>
    translation.every(value => Number.isFinite(value) && Math.abs(value) <= maxTranslation)

/**
 * Bind without shifting a rigid decoration. Both matrices map native model-space rest positions
 * (metres) to the displayed pose. The returned unit quaternion is in XYZW order.
 * @param {MatrixInput} parentDelta - The reviewed final garment rest-to-pose frame.
 * @param {MatrixInput} childFromRest - The displayed native rigid child's rest-to-pose transform.
 * @returns {Bound} The offset in parent rest space, or an explicit refusal.
 */
function bindOffset(parentDelta: MatrixInput, childFromRest: MatrixInput): Bound {
  const parent = rigid(parentDelta),
    child = rigid(childFromRest)
  if (!parent || !child) {
    return refuse('The attachment requires proper rigid model-space transforms.')
  }
  const offset = parent.invert().multiply(child),
    position = new Vector3(),
    rotation = new Quaternion()
  offset.decompose(position, rotation, new Vector3())
  const translation: Offset['translation'] = [position.x, position.y, position.z]
  if (!bounded(translation)) {
    return refuse('The attachment rest offset is outside the supported range.')
  }
  rotation.normalize()
  return {
    kind: 'bound',
    restOffset: {translation, rotation: [rotation.x, rotation.y, rotation.z, rotation.w]}
  }
}

/**
 * Stage a rigid child from immutable native neutral cut points, not the already joint-posed mesh.
 * Call after the final live parent solve; a missing or invalid sample must hide the bound child.
 * Never use linearly interpolated cached child positions as a substitute for a reviewed live frame.
 * @param {MatrixInput} parentDelta - The reviewed final garment rest-to-pose transform.
 * @param {Offset} restOffset - The checked seven-number model-space offset in metres and XYZW.
 * @param {Readonly<ArrayLike<number>>} neutralPositions - Immutable native XYZ metre coordinates.
 * @returns {Posed} A fresh complete rigid buffer, or an explicit refusal without touching the child.
 */
function poseAttachment(
  parentDelta: MatrixInput,
  restOffset: Offset,
  neutralPositions: Readonly<ArrayLike<number>>
): Posed {
  const {length} = neutralPositions,
    parent = rigid(parentDelta),
    translation = new Vector3(...restOffset.translation),
    rotation = new Quaternion(...restOffset.rotation)
  if (
    !parent ||
    !bounded(restOffset.translation) ||
    !close(rotation.length(), 1) ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > maxCoordinates ||
    length % 3 !== 0
  ) {
    return refuse('The decoration has no valid rigid attachment pose.')
  }
  const transform = parent.multiply(new Matrix4().compose(translation, rotation.normalize(), unitScale)),
    positions = new Float32Array(length),
    point = new Vector3()
  for (let i = 0; i < length; i += 3) {
    point.fromArray(neutralPositions, i).applyMatrix4(transform).toArray(positions, i)
  }
  return positions.every(value => Number.isFinite(value))
    ? {kind: 'posed', positions}
    : refuse('The decoration pose has non-finite coordinates.')
}

export {bindOffset, poseAttachment}
