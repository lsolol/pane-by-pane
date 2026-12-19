// Run with Electron after building the web app. Use an in-memory storage partition.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');

app.whenReady().then(async () => {
  const dist = path.resolve(process.argv.find(arg => arg.startsWith('--dist='))?.slice(7) || 'dist');
  const { puzzle, solution, stars, difficulty } = require(path.join(dist, 'presets/glimmith.json')).levels[0];
  const board = Buffer.from(JSON.stringify({ puzzle, solution, stars, difficulty })).toString('base64');
  const hash = new URLSearchParams({ w: puzzle.width, h: puzzle.height, rules: 'areaNumber', seed: '0', board });
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'seed-test' } });
  const page = win.webContents;
  await win.loadFile(path.join(dist, 'index.html'), { hash: String(hash) });
  for (const mode of ['shared link', 'reload', 'home']) {
    if (mode !== 'shared link') {
      if (mode === 'home') await page.executeJavaScript("history.replaceState(null, '', location.pathname)");
      const loaded = once(page, 'did-finish-load');
      page.reload();
      await loaded;
    }
    // Capture the download without writing a file or opening the system dialog.
    const result = await page.executeJavaScript(`(async () => {
      let filename, blob;
      URL.createObjectURL = value => { blob = value; return 'blob:test'; };
      HTMLAnchorElement.prototype.click = function () { filename = this.download; };
      document.querySelector('#done-share').click();
      return [document.querySelector('#gen-status').textContent, filename,
        JSON.parse(await blob.text()).levels[0].id];
    })()`);
    console.log(mode, result);
    assert.deepEqual(result.slice(1), ['pane-by-pane-3x3-0.json', 'custom-3x3-0'], mode);
    assert.match(result[0], / 0$/, mode);
  }
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
