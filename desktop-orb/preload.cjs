"use strict";
/* eslint-disable @typescript-eslint/no-require-imports */

const { contextBridge, ipcRenderer } = require("electron");

// The orb renderer is a normal same-origin Pi Web page: it talks to Pi Web's
// own HTTP/SSE routes directly and only uses this bridge for the native window
// (geometry, pin, drag, menu, opening the browser). No Node APIs leak here.

const subscribe = (channel, callback) => {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

const initialTheme = ipcRenderer.sendSync("pi-orb:initial-theme");

contextBridge.exposeInMainWorld("piWebDesktopOrb", {
  platform: process.platform,
  initialTheme: typeof initialTheme === "string" ? initialTheme : null,
  getState() {
    return ipcRenderer.invoke("pi-orb:state");
  },
  hover(active) {
    return ipcRenderer.invoke("pi-orb:hover", active === true);
  },
  pin(pinned) {
    return ipcRenderer.invoke("pi-orb:pin", pinned === true);
  },
  collapse() {
    return ipcRenderer.invoke("pi-orb:collapse");
  },
  setLarge(large) {
    return ipcRenderer.invoke("pi-orb:large", large === true);
  },
  dragPress() {
    ipcRenderer.send("pi-orb:drag-press");
  },
  dragMove() {
    ipcRenderer.send("pi-orb:drag-move");
  },
  dragEnd() {
    return ipcRenderer.invoke("pi-orb:drag-end");
  },
  openMenu(labels) {
    ipcRenderer.send("pi-orb:menu", labels);
  },
  openExternal(url) {
    ipcRenderer.send("pi-orb:open-external", String(url));
  },
  setHidden(hidden) {
    return ipcRenderer.invoke("pi-orb:hidden", hidden === true);
  },
  onState(callback) {
    return subscribe("pi-orb:state", callback);
  },
  onTheme(callback) {
    return subscribe("pi-orb:theme", callback);
  },
  onCommand(callback) {
    return subscribe("pi-orb:command", callback);
  },
});
