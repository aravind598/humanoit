// Bytes match the inspector. Source limits bound the work of reading one primitive.
// Packets keep the native project mesh budget of 40,000 vertices and 80,000 triangles, enforced natively.
// A compact mask of 300,000 faces fits in maskBytes.
// The native renderer draws maps up to 512 px per side and drops data URIs over 1,500,000 characters.
// Base64 of textureBytes just fits that.
const budget = {
  bytes: 134_217_728,
  flatness: 1e-12,
  halfTexel: 0.5,
  keyLength: 64,
  maskBytes: 2e6,
  sourcePixels: 4096,
  sourceTriangles: 300_000,
  sourceVertices: 800_000,
  textureBytes: 1_124_982,
  texturePixels: 512
}

export {budget}
