// Each asynchronous stage owns its result until it can hand it to a live viewer.
export function lifetime() {
  /** @type {(() => unknown)[]} */
  const cleanups = []
  let closed = false
  return {
    get closed() {
      return closed
    },
    /**
     * @param {() => unknown} release - Release synchronously; its return value is ignored.
     * @returns {boolean} Whether the resource was accepted by the live owner.
     */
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
      // Release in reverse acquisition order, including if a callback closes again.
      while (cleanups.length > 0) {
        const release = cleanups.pop()
        try {
          release?.()
        } catch (error) {
          globalThis.console.warn(error)
        }
      }
    }
  }
}
