// Native project-object fit uses percent scale and degrees. Share the existing limits and defaults with the attachment codec.
const projectObjectFit: Readonly<
  Record<'scale' | 'turn', Readonly<{bounds: readonly [number, number]; initial: number}>>
> = {
  scale: {bounds: [20, 220], initial: 100},
  turn: {bounds: [-180, 180], initial: 0}
}

export {projectObjectFit}
