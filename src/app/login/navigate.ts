/** A full navigation, so the next page reads the new session cookie on the server. Its own module, so a test can stand in for it. */
export function navigate(url: string): void {
  window.location.assign(url)
}
