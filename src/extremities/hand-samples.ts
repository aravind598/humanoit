const axes = 3,
  byteRange = 256,
  centreBytes = Float32Array.BYTES_PER_ELEMENT,
  deltaBytes = Int16Array.BYTES_PER_ELEMENT,
  leftHand = 1,
  maxCentre = 2.9,
  maxSlots = 256,
  maxVertices = 16_384,
  minSlots = 1,
  minVertices = 2,
  one = 1,
  rightHand = 0,
  step = 0.000002,
  two = 2,
  zero = 0

// Keep the Uint8Array tag and indexed reads, without exposing mutable methods or a writable buffer.
type ByteView = Readonly<Pick<Uint8Array, number | 'length' | typeof Symbol.toStringTag>>

// The caller verifies package identity and vertex order before opening an inflated table.
// See docs/vitruvian-hand-samples.md for axis order, side tags, slot order and limits.
export default class HandSamples {
  readonly #centres: DataView
  readonly #deltas: DataView
  readonly #output: Float32Array
  readonly #sides: Uint8Array
  readonly #slots: number

  public constructor(bytes: ByteView, sides: ByteView, slots: number) {
    const source = HandSamples.#open(bytes, sides, slots),
      width = sides.length * axes
    this.#centres = HandSamples.#readCentres(source, width)
    this.#deltas = HandSamples.#decode(source, width, width * slots)
    this.#output = new Float32Array(width)
    this.#sides = new Uint8Array(sides)
    this.#slots = slots
  }

  static #open(bytes: ByteView, sides: ByteView, slots: number): DataView {
    if (
      !(bytes instanceof Uint8Array) ||
      !(sides instanceof Uint8Array) ||
      !(bytes.buffer instanceof ArrayBuffer) ||
      !(sides.buffer instanceof ArrayBuffer)
    ) {
      throw new TypeError('Expected unshared hand bytes and side tags')
    }
    if (
      !Number.isInteger(slots) ||
      slots < minSlots ||
      slots > maxSlots ||
      sides.length < minVertices ||
      sides.length > maxVertices
    ) {
      throw new RangeError('Invalid hand table dimensions')
    }
    const width = sides.length * axes
    if (
      bytes.byteLength !== width * (centreBytes + slots * deltaBytes) ||
      !sides.includes(rightHand) ||
      !sides.includes(leftHand) ||
      sides.some(tag => tag > leftHand)
    ) {
      throw new RangeError('Invalid hand table layout')
    }
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  static #readCentres(source: Pick<DataView, 'getFloat32'>, width: number): DataView {
    const centres = new DataView(new ArrayBuffer(width * centreBytes))
    for (let index = zero; index < width; index += one) {
      const offset = index * centreBytes,
        value = source.getFloat32(offset, true)
      if (!Number.isFinite(value) || Math.abs(value) > maxCentre) {
        throw new RangeError('Invalid hand centre')
      }
      centres.setFloat32(offset, value, true)
    }
    return centres
  }

  static #decode(source: Pick<DataView, 'getUint8'>, width: number, size: number): DataView {
    const deltas = new DataView(new ArrayBuffer(size * deltaBytes)),
      start = width * centreBytes
    // Reverse both differences per coordinate. Writing int16 wraps the sum modulo 65536.
    for (let index = zero; index < size; index += one) {
      const high = source.getUint8(start + size + index),
        low = source.getUint8(start + index)
      let value = low + byteRange * high
      if (index >= width) {
        value += two * deltas.getInt16(deltaBytes * (index - width), true)
      }
      if (index >= two * width) {
        value -= deltas.getInt16(deltaBytes * (index - two * width), true)
      }
      deltas.setInt16(deltaBytes * index, value, true)
    }
    return deltas
  }

  #slotOffset(slot: number): number {
    if (!Number.isInteger(slot) || slot < zero || slot >= this.#slots) {
      throw new RangeError('Unknown hand sample')
    }
    return slot * this.#output.length
  }

  #coordinate(start: number, coord: number): number {
    return (
      this.#centres.getFloat32(coord * centreBytes, true) +
      step * this.#deltas.getInt16((start + coord) * deltaBytes, true)
    )
  }

  // Borrow the XYZ buffer in metres until the next valid call. Copy to retain a pose.
  public sample(left: number, right: number): Float32Array {
    const leftOffset = this.#slotOffset(left),
      rightOffset = this.#slotOffset(right)
    for (let index = zero; index < this.#output.length; index += axes) {
      let start = rightOffset
      if (this.#sides[index / axes] === leftHand) {
        start = leftOffset
      }
      this.#output[index] = this.#coordinate(start, index)
      this.#output[index + one] = this.#coordinate(start, index + one)
      this.#output[index + two] = this.#coordinate(start, index + two)
    }
    return this.#output
  }
}
