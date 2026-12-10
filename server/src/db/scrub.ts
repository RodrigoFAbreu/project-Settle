/** The URL carries a password: it is never printed, even inside an error. */
export function scrub(text: string, url: string): string {
  const secrets = [url]
  try {
    const { password } = new URL(url)
    if (password) secrets.push(password, decodeURIComponent(password))
  } catch {
    // Not a URL: the whole text is already in the list.
  }
  return secrets.reduce((acc, s) => acc.split(s).join('[redacted]'), text)
}
