// Bytes match the inspector. Vertices and corners (80,000 triangles) match the native project mesh budget.
// An indented mask of 80,000 faces fits in maskBytes. The native renderer draws maps up to 512 px per side and
// drops data URIs over 1,500,000 characters, which textureBytes of base64 just fits.
const budget = {
  bytes: 134_217_728,
  corners: 240_000,
  flatness: 1e-12,
  halfTexel: 0.5,
  keyLength: 64,
  maskBytes: 2e6,
  sourcePixels: 4096,
  textureBytes: 1_124_982,
  texturePixels: 512,
  vertices: 40_000
}

export {budget}
