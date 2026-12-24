const ATTEMPTS = 3

/**
 * Milliseconds that the processor works on it, at its best. Unlike the time on the clock, this
 * hardly changes when other programs keep the PC busy. Something that is really slow is slow every time.
 */
export function cpuTime(action: () => void): number {
  const times = Array.from({ length: ATTEMPTS }, () => {
    const start = process.cpuUsage()
    action()
    const { user, system } = process.cpuUsage(start)
    return (user + system) / 1000
  })
  return Math.min(...times)
}
