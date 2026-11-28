/** Wheelhouse windows render their own shell, not T3's sidebar or app hosts. */
export function isSlpBrowserShellLessPath(pathname: string): boolean {
  return (
    pathname.startsWith("/browser/") ||
    pathname.startsWith("/little/") ||
    pathname.startsWith("/mission/")
  );
}
