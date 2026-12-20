// Runs before the first frame of the bridge page. Coming from the docs, that frame waits for the
// bridge, so that the page transition does not show an empty page. Everybody else sees the dark
// background at once, also on a slow connection, and the bridge fades in when it is ready.
if (sessionStorage.getItem("from-docs")) {
  const bridge = document.createElement("script");
  bridge.type = "module";
  bridge.setAttribute("blocking", "render");
  // The same file as the one in the page. The browser loads and runs it only once.
  bridge.src = document.querySelector('script[type="module"]').src;
  document.head.append(bridge);
}
