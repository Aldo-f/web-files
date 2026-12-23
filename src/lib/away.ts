const PATIENCE = 60_000

const cover = (part: 'page' | 'question' | 'nothing') => {
  document.documentElement.classList.toggle('away', part !== 'nothing')
  document.documentElement.classList.toggle('asking', part === 'question')
}

/**
 * After opening another site in this tab, Back shows this page again as it was. On a shared PC
 * that can be someone else. `askToContinue` returns false to close everything, and is only
 * needed when there is something to lose.
 */
export function coverWhileAway(hasWork: () => boolean, askToContinue: () => Promise<boolean>, reload: () => void) {
  let leftAt = 0

  const leave = ({ persisted }: PageTransitionEvent) => {
    if (!persisted) return
    leftAt = Date.now()
    cover('page')
  }

  const comeBack = async ({ persisted }: PageTransitionEvent) => {
    if (!persisted) return
    if (Date.now() - leftAt > PATIENCE) {
      if (!hasWork()) return reload()
      const answer = askToContinue()
      cover('question')
      if (!(await answer)) {
        cover('page')
        return reload()
      }
    }
    cover('nothing')
  }

  window.addEventListener('pagehide', leave)
  window.addEventListener('pageshow', comeBack)
  return () => {
    window.removeEventListener('pagehide', leave)
    window.removeEventListener('pageshow', comeBack)
  }
}
