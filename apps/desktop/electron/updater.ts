/**
 * Auto-update from the GitHub releases of 17sh8dy/NovaCut (see `publish` in electron-builder.yml).
 *
 * The flow, and who decides what:
 *   1. When "Check for updates automatically" is on, the app checks shortly after launch and every
 *      few hours after. A check downloads nothing; it only reads `latest.yml` on the newest release.
 *   2. A newer version asks first. Nothing is downloaded until the person says so.
 *   3. Installing is a second explicit choice, and it closes the window through the normal
 *      unsaved-changes prompt first, so an update can never throw work away.
 *
 * "Check now" (Settings > General, and the Help menu) runs the same flow on request. Because
 * somebody is waiting for an answer, it also reports "up to date" and failures, and it ignores an
 * earlier "Later" and the notification preference. Background checks stay quiet about both.
 *
 * It does nothing in a development run (there is no installed app to replace) and for the portable
 * build, which has no installer to hand the update to. electron-updater is a devDependency on
 * purpose: electron-vite bundles it into main, and `files` in electron-builder.yml keeps
 * node_modules out of the package.
 */

import { app, BrowserWindow, dialog, shell, type MessageBoxOptions } from 'electron';
import electronUpdater from 'electron-updater';

// electron-updater is CommonJS; read `autoUpdater` off the default export rather than the name.
const { autoUpdater } = electronUpdater;

const FIRST_CHECK_DELAY_MS = 20_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const DOWNLOAD_PAGE = 'https://nova-cut-site.shadylabs.workers.dev/download/';

let wired = false;
let firstCheck: NodeJS.Timeout | null = null;
let timer: NodeJS.Timeout | null = null;
/** What the updater is in the middle of, so two prompts or two downloads never overlap. */
let stage: 'idle' | 'asking' | 'downloading' = 'idle';
/** A version the person already said "Later" to this session; do not ask again until restart. */
let declined: string | null = null;
/** The "Update available" notification preference; off means check quietly, never interrupt. */
let notifyEnabled = true;
/** Closes the window through the unsaved-changes guard, then runs the install. Set by main. */
let closeThen: (install: () => void) => void = (install) => install();

/** Portable builds set this; they cannot update themselves in place. */
const isPortable = () => !!process.env.PORTABLE_EXECUTABLE_DIR;

const mainWindow = () => BrowserWindow.getAllWindows()[0];

/** A message box attached to the window, so it cannot open unseen behind it. */
async function ask(options: MessageBoxOptions): Promise<number> {
  const win = mainWindow();
  const box: MessageBoxOptions = { type: 'info', title: 'Nova Cut update', noLink: true, ...options };
  const { response } = await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box));
  return response;
}

/** Say why updating in place did not work, and offer the way that always does. */
async function offerDownloadPage(message: string, detail: string): Promise<void> {
  const response = await ask({ message, detail, buttons: ['Open download page', 'Close'], defaultId: 0, cancelId: 1 });
  if (response === 0) void shell.openExternal(DOWNLOAD_PAGE);
}

function wire(): void {
  if (wired) return;
  wired = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = console;
  autoUpdater.on('download-progress', ({ percent }) => mainWindow()?.setProgressBar(percent / 100));
  // Failures are handled where each call is awaited; an 'error' event with no listener would throw.
  autoUpdater.on('error', (err) => console.error('[updater]', err?.message ?? err));
}

async function check(manual: boolean): Promise<void> {
  if (stage !== 'idle') {
    if (manual && stage === 'downloading') {
      await ask({ message: 'An update is already downloading.', detail: 'Nova Cut will ask before installing it.', buttons: ['OK'] });
    }
    return;
  }
  let result;
  try {
    result = await autoUpdater.checkForUpdates();
  } catch (err) {
    console.error('[updater] check failed', err);
    if (manual) {
      await offerDownloadPage('Nova Cut couldn’t check for updates.', 'Check your internet connection and try again, or look on the download page.');
    }
    return;
  }
  if (!result?.isUpdateAvailable) {
    if (manual) await ask({ message: 'Nova Cut is up to date.', detail: `You have ${app.getVersion()}, the latest version.`, buttons: ['OK'] });
    return;
  }
  const { version } = result.updateInfo;
  // Read again: a background check and a click can both have been waiting on the same request.
  if (stage !== 'idle' || (!manual && (!notifyEnabled || declined === version))) return;

  stage = 'asking';
  const response = await ask({
    message: `Nova Cut ${version} is available.`,
    detail: `You have ${app.getVersion()}. Download it now? You choose when to install it.`,
    buttons: ['Download', 'Later'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) {
    declined = version;
    stage = 'idle';
    return;
  }
  // Not awaited: the check is answered, and the download can take minutes.
  void download(version);
}

async function download(version: string): Promise<void> {
  stage = 'downloading';
  try {
    await autoUpdater.downloadUpdate();
  } catch (err) {
    console.error('[updater] download failed', err);
    stage = 'idle';
    await offerDownloadPage(`Nova Cut ${version} couldn’t be downloaded.`, 'Nothing was changed. Try again later, or get it from the download page.');
    return;
  } finally {
    mainWindow()?.setProgressBar(-1);
  }
  stage = 'asking';
  const response = await ask({
    message: `Nova Cut ${version} is ready to install.`,
    detail: 'Nova Cut will close and reopen to finish the update. If you have unsaved changes, it asks about them first.',
    buttons: ['Restart and update', 'Later'],
    defaultId: 1,
    cancelId: 1,
  });
  stage = 'idle';
  declined = version;
  // Silent, then reopen. Not silent would run the whole setup wizard again, asking who and where to
  // install for; silent updates the existing installation where it already is.
  if (response === 0) closeThen(() => autoUpdater.quitAndInstall(true, true));
}

/** Main owns the window and its unsaved-changes guard, so it decides how to close for an update. */
export function setUpdateCloser(closer: (install: () => void) => void): void {
  closeThen = closer;
}

/** The "Check now" button and Help menu item. Resolves once the person has an answer. */
export async function checkForUpdatesNow(): Promise<void> {
  if (!app.isPackaged) {
    await ask({ message: 'Updates are only available in the packaged app.', buttons: ['OK'] });
    return;
  }
  if (isPortable()) {
    await offerDownloadPage('The portable version can’t update itself.', `You have ${app.getVersion()}. The download page always has the latest version.`);
    return;
  }
  wire();
  await check(true);
}

/** Turn the periodic check on or off. Safe to call repeatedly with the same value. */
export function setAutoUpdateCheck(enabled: boolean, notify = true): void {
  notifyEnabled = notify;
  if (!app.isPackaged || isPortable()) return;
  if (!enabled) {
    if (firstCheck) clearTimeout(firstCheck);
    if (timer) clearInterval(timer);
    firstCheck = timer = null;
    return;
  }
  if (timer) return;
  wire();
  firstCheck = setTimeout(() => void check(false), FIRST_CHECK_DELAY_MS);
  firstCheck.unref();
  timer = setInterval(() => void check(false), CHECK_EVERY_MS);
  timer.unref();
}
