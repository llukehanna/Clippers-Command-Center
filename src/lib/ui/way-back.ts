// Who sees the link back to Luke Hanna's site (components/shell/WayBack.tsx):
// a visitor who came from it, for as long as the tab lives. Browser only; the
// server never asks, so prerendered pages stay the same for everyone.

const PORTFOLIO_ORIGIN = 'https://lukehanna.com'
const KEY = 'ccc:from-portfolio'

function arrivedFromPortfolio(): boolean {
  try {
    return new URL(document.referrer).origin === PORTFOLIO_ORIGIN
  } catch {
    return false // No referrer.
  }
}

/** Whether this tab was opened from the portfolio, on this page load or an earlier one. */
export function cameFromPortfolio(): boolean {
  if (arrivedFromPortfolio()) return true
  try {
    return window.sessionStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

/** Keep a visit from the portfolio for the tab: the next page load has another referrer. */
export function rememberPortfolio(): void {
  if (!arrivedFromPortfolio()) return
  try {
    window.sessionStorage.setItem(KEY, '1')
  } catch {
    // Blocked storage: the link lasts until the next full page load.
  }
}
