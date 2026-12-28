// Each asynchronous stage owns its result until it can hand it to a live viewer.
export function lifetime() {
  const cleanups = []
  let closed = false
  return {
    get closed() {
      return closed
    },
    own(release) {
      if (closed) {
        release()
        return false
      }
      cleanups.push(release)
      return true
    },
    close() {
      closed = true
      while (cleanups.length) {
        try {
          cleanups.pop()()
        } catch (error) {
          console.warn(error)
        }
      }
    }
  }
}
