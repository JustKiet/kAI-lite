// React Aria reads screen.orientation during module initialization, including on WebKitGTK.
if (!window.screen.orientation) {
  const orientation = Object.assign(new EventTarget(), { type: 'landscape-primary', angle: 0 });
  Object.defineProperty(window.screen, 'orientation', { value: orientation, configurable: true });
}
