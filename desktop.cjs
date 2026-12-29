const { app, BrowserWindow } = require("electron");

app.whenReady().then(() => {
  const openWindow = () => {
    const window = new BrowserWindow({
      width: 1200,
      height: 850,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    void window.loadURL("http://127.0.0.1:5173");
  };
  openWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
