/**
 * Desktop shell glue — everything that connects the OS-level application (menu, quit guard,
 * file associations) to the editor store.
 *
 * It lives in apps/desktop rather than in @opencut/ui on purpose: none of it has a meaning on
 * the web, and the editor packages must stay ignorant of the host. The store is the only thing
 * this file touches, so a command from the menu and a click on the toolbar end up in exactly the
 * same place.
 */

import { deleteClip, duplicateClip } from '@opencut/core';
import type { AppStore } from '@opencut/ui';

/**
 * Commands that are meaningless (or actively wrong) outside the video workspace.
 *
 * The photo editor owns a separate document and a separate undo stack that this file cannot
 * reach; running "Undo" from the menu while it is open would silently undo a step in the video
 * project behind it. Ignoring the command is the honest behaviour — the photo editor's own
 * shortcuts and buttons still work.
 */
const VIDEO_ONLY = new Set([
  'save', 'saveAs', 'saveAndClose', 'export', 'projectSettings',
  'undo', 'redo', 'split', 'duplicate', 'delete', 'import',
]);

export function connectShell(store: AppStore): () => void {
  const api = window.opencut;
  const s = () => store.getState();

  const openPath = async (path: string): Promise<void> => {
    if (!(await s().guardUnsaved())) return;
    try {
      const project = await s().bridge.loadProject(path);
      s().loadProjectData(project, path);
      s().setView('editor');
    } catch (err) {
      s().notify('Could not open project', 'error', String(err));
    }
  };

  const run = async (command: string): Promise<void> => {
    if (s().view === 'photo' && VIDEO_ONLY.has(command)) return;

    switch (command) {
      case 'new':
        if (!(await s().guardUnsaved())) return;
        return s().newProject();
      case 'open': {
        if (!(await s().guardUnsaved())) return;
        const res = await s().bridge.openProjectDialog();
        if (res) {
          s().loadProjectData(res.project, res.path);
          s().setView('editor');
        }
        return;
      }
      case 'save':
        return s().save();
      case 'saveAs':
        return s().saveAs();
      case 'saveAndClose': {
        // The quit guard is waiting on the answer: `dirty` is only cleared when the project
        // actually reached disk, so it doubles as "did the user go through with it". The catch
        // matters — a failed write that answered nothing would leave a window the user asked to
        // close sitting there with no dialog and no explanation.
        try {
          await s().save();
        } catch (err) {
          s().notify('Could not save project', 'error', String(err));
        }
        return api.saveComplete(!s().dirty);
      }
      case 'import':
        s().setPendingImport(true);
        s().setActivePanel('media');
        return s().setView('editor');
      case 'export':
        s().setView('editor');
        return s().openDialog('export');
      case 'projectSettings':
        return s().openDialog('projectSettings');
      case 'preferences':
        return s().openDialog('settings');
      case 'shortcuts':
        return s().openDialog('shortcuts');
      case 'undo':
        return s().undo();
      case 'redo':
        return s().redo();
      case 'split':
        return s().splitAtPlayhead();
      case 'duplicate': {
        const id = s().selectedClipIds[0];
        return id ? s().dispatch(duplicateClip(id)) : undefined;
      }
      case 'delete': {
        const id = s().selectedClipIds[0];
        return id ? s().dispatch(deleteClip(id)) : undefined;
      }
      case 'home':
        return s().setView('home');
      case 'editor':
        return s().setView('editor');
      case 'photo':
        return s().setView('photo');
      case 'paint':
        return s().setView('paint');
    }
  };

  // A rejected command must surface as a toast, not as an unhandled rejection in a console
  // nobody has open.
  const offMenu = api.onMenuCommand((command) => {
    run(command).catch((err) => s().notify('Command failed', 'error', String(err)));
  });
  const offOpen = api.onOpenProjectPath((path) => void openPath(path));

  // Keep main's copy of the dirty flag current — it is what the close handler consults, and it
  // has to be there BEFORE the user clicks the X, not fetched after.
  let last = '';
  const pushDirty = (): void => {
    const { dirty, project } = store.getState();
    const key = `${dirty}\u0000${project.name}`;
    if (key === last) return; // the store publishes on every keystroke; main only needs changes
    last = key;
    api.setDirty(dirty, project.name);
  };
  pushDirty();
  const unsubscribe = store.subscribe(pushDirty);

  // Anchor the macOS window-control inset and any other host-specific styling.
  document.documentElement.setAttribute('data-os', api.os === 'darwin' ? 'mac' : api.os);

  return () => {
    offMenu();
    offOpen();
    unsubscribe();
  };
}
