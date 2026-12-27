// The import map only affects test/index.html. Production still verifies the
// actual room URL both before injection and inside the isolated world.
export function isBiliRoom(url) {
  return url === location.href && location.pathname.endsWith("/test/index.html");
}
