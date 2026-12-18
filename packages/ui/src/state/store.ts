/**
 * The app store (Zustand).
 *
 * This is the single connection point between React and the core domain. Components read
 * slices of state and call actions; actions run Commands through the History and mirror the
 * resulting Project into the store so React re-renders. The store also holds transient UI
 * state (selection, zoom, dialogs) that never belongs in the persisted project.
 */

import { create } from 'zustand';
import type { RecoverySnapshot } from './recovery.js';
import { restoreProject } from './recovery.js';
import { clearLastExport } from './exportMemory.js';
import {
  loadPreferences,
  savePreferences,
  DEFAULT_PREFERENCES,
  type AppPreferences,
} from './preferences.js';
import {
  resolveBindings,
  saveOverrides,
  defaultBindings,
  type Bindings,
  type ShortcutId,
} from './shortcuts.js';
import {
  addMedia as addMediaCommand,
  placeClipSmart,
  removeMedia as removeMediaCommand,
  createClipFromMedia,
  createProject,
  newClipId,
  RESOLUTIONS,
  frameSequence,
  splitClipsAt,
  deleteClips as deleteClipsCommand,
  rippleDeleteClips as rippleDeleteClipsCommand,
  getActiveSequence,
  History,
  registerBuiltins,
  seconds,
  serializeProject,
  snapToFrame,
  type Clip,
  type ClipId,
  type Command,
  type ImportedFile,
  type MediaAsset,
  type MediaId,
  type PlatformBridge,
  type Project,
  type Sequence,
  type Ticks,
  type TrackId,
  defaultProjectName,
} from '@opencut/core';

registerBuiltins();

export type PanelId = 'media' | 'effects' | 'filters' | 'transitions' | 'text' | 'audio' | 'captions';
export type InspectorTab = 'transform' | 'effects' | 'audio' | 'speed' | 'text';
/** Timeline zoom limits, in pixels per second. Shared by the store and the zoom slider. */
export const MIN_PPS = 0.1;
export const MAX_PPS = 400;

export type DialogId = 'export' | 'projectSettings' | 'newProject' | 'shortcuts' | 'settings' | null;
/** Which top-level screen is showing: the Home launcher, or one of the editor workspaces. */
export type AppView = 'home' | 'editor' | 'photo' | 'paint';

export interface ImportProgress {
  total: number;
  done: number;
  currentFile: string;
}

interface AppState {
  bridge: PlatformBridge;
  history: History;
  project: Project;
  projectPath: string | null;
  dirty: boolean;

  // Selection
  selectedClipIds: ClipId[];
  /**
   * The output shape being previewed (set while the Export window is open). Session state, not
   * project state: it changes what the preview RENDERS, never the project's canvas or its clips.
   */
  outputFrame: { width: number; height: number; mode: 'fit' | 'fill' | 'stretch' } | null;
  setOutputFrame: (f: { width: number; height: number; mode: 'fit' | 'fill' | 'stretch' } | null) => void;
  /** The sequence the preview should draw: the project's own, or it reframed to `outputFrame`. */
  renderSequence: () => Sequence;
  /**
   * The transition under edit, if any.
   *
   * Track AND id, because a transition's id is only unique within its track and every command
   * that touches one needs the track to find it. Kept separate from the clip selection rather
   * than folded into it: selecting a transition must not deselect the clips around it, since
   * the whole point is to adjust the join between them.
   */
  selectedTransition: { trackId: TrackId; id: string } | null;
  selectedMediaIds: string[];

  // Playback (mirrors the engine clock)
  isPlaying: boolean;
  playhead: Ticks;
  playbackSpeed: number;
  loop: boolean;

  // UI
  view: AppView;
  preferences: AppPreferences;
  shortcuts: Bindings;
  activePanel: PanelId;
  inspectorTab: InspectorTab;
  dialog: DialogId;
  /** Timeline horizontal zoom in pixels-per-second. */
  pixelsPerSecond: number;
  snapEnabled: boolean;
  rippleEnabled: boolean;
  /** Transient: timeline position (ticks) of the active magnetic snap guide, or null. */
  snapGuide: Ticks | null;
  search: string;
  importProgress: ImportProgress | null;
  toast: { id: number; title: string; body?: string; kind: 'info' | 'success' | 'error' } | null;
  /** A recoverable session offered after an unclean shutdown, or null. */
  recovery: RecoverySnapshot | null;
  /** Set by Home's "Import Media" so the Media Library opens the import dialog once mounted. */
  pendingImport: boolean;
  /**
   * Files already chosen at Home, waiting for the workspace they were routed to.
   *
   * Home picks the files BEFORE choosing a screen — a .png goes to the Photo Editor, a .mp4 to
   * the timeline — so the selection has to survive the view switch. Tagged with its `target`
   * rather than left anonymous so a workspace can only ever consume what was addressed to it.
   */
  pendingFiles: { target: 'editor' | 'photo'; files: ImportedFile[] } | null;

  // Derived helpers
  sequence: () => Sequence;
  selectedClip: () => Clip | undefined;

  // Actions
  dispatch: (command: Command) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  /** Split at the playhead: selected clips it bisects, or every clip under it if none selected. */
  splitAtPlayhead: () => void;
  /**
   * Delete clips the way the timeline is currently set to: with Auto Ripple on, the gap closes
   * (see `rippleDeleteClips`); off, the clips are simply removed. Clears the selection.
   */
  removeClips: (ids: readonly ClipId[]) => void;

  selectClip: (id: ClipId | null, additive?: boolean) => void;
  /** Select every clip in the sequence that an edit could actually act on. */
  /** Replace the selection with exactly these clips (drag-selection box). */
  selectClips: (ids: ClipId[]) => void;
  selectAllClips: () => void;
  selectTransition: (sel: { trackId: TrackId; id: string } | null) => void;
  selectMedia: (ids: string[]) => void;

  setPlaying: (playing: boolean) => void;
  setPlayhead: (t: Ticks) => void;
  setPlaybackSpeed: (s: number) => void;
  toggleLoop: () => void;

  setView: (v: AppView) => void;
  setPreference: <K extends keyof AppPreferences>(key: K, value: AppPreferences[K]) => void;
  resetPreferences: () => void;
  setShortcut: (id: ShortcutId, combo: string) => void;
  resetShortcut: (id: ShortcutId) => void;
  resetAllShortcuts: () => void;
  resetAllSettings: () => void;
  setActivePanel: (p: PanelId) => void;
  setInspectorTab: (t: InspectorTab) => void;
  openDialog: (d: DialogId) => void;
  setPendingImport: (v: boolean) => void;
  setPendingFiles: (v: { target: 'editor' | 'photo'; files: ImportedFile[] } | null) => void;
  setPixelsPerSecond: (pps: number) => void;
  toggleSnap: () => void;
  toggleRipple: () => void;
  setSnapGuide: (t: Ticks | null) => void;
  setSearch: (q: string) => void;
  notify: (title: string, kind?: 'info' | 'success' | 'error', body?: string) => void;

  // Crash recovery
  offerRecovery: (snap: RecoverySnapshot) => void;
  restoreRecovery: () => void;
  dismissRecovery: () => void;

  // Project lifecycle
  /**
   * Ask before an action that would throw away unsaved work. True means "go ahead".
   *
   * Every path that REPLACES the open project has to await this first — New, Open, and
   * opening a recent, from the title bar, the menu, the shortcut and Home alike. Without it
   * Ctrl+N was silent, instant data loss: History is reset so there is nothing to undo, and a
   * deliberate New is a clean shutdown, so crash recovery never offers the session back.
   */
  guardUnsaved: () => Promise<boolean>;
  newProject: (name?: string) => void;
  loadProjectData: (project: Project, path: string | null) => void;
  save: () => Promise<void>;
  saveAs: () => Promise<void>;

  // Media
  addMedia: (assets: MediaAsset[]) => void;
  /** Forget media in Nova Cut (and any clips built from it). Never touches the file on disk. */
  removeMedia: (ids: string[]) => void;
  setImportProgress: (p: ImportProgress | null) => void;
  addMediaToTimeline: (media: MediaAsset, trackId?: TrackId, at?: Ticks) => void;
}

/**
 * The readable part of an error, for a toast.
 *
 * An IPC rejection arrives as "Error invoking remote method 'oc:saveProject': Error: EPERM:
 * operation not permitted, open 'C:\…'". The prefix is an implementation detail of how the
 * renderer talks to main; the tail is the only part that tells the user what went wrong, so
 * everything up to the last "Error: " is dropped.
 */
function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const stripped = raw.replace(/^.*?Error invoking remote method '[^']*':\s*/, '').replace(/^Error:\s*/, '');
  return stripped.trim() || 'unknown error';
}

export function createAppStore(bridge: PlatformBridge) {
  const initial = createProject();
  const history = new History(initial);
  const preferences = loadPreferences();

  return create<AppState>((set, get) => ({
    bridge,
    history,
    project: initial,
    projectPath: null,
    dirty: false,

    selectedClipIds: [],
    outputFrame: null,
    setOutputFrame: (outputFrame) => set({ outputFrame }),
    renderSequence: () => {
      const { outputFrame } = get();
      const seq = get().sequence();
      return outputFrame ? frameSequence(seq, outputFrame, outputFrame.mode) : seq;
    },
    selectedTransition: null,
    selectedMediaIds: [],

    isPlaying: false,
    playhead: 0,
    playbackSpeed: 1,
    loop: false,

    view: preferences.showHomeOnLaunch ? 'home' : 'editor',
    preferences,
    shortcuts: resolveBindings(),
    activePanel: 'media',
    inspectorTab: 'transform',
    dialog: null,
    /*
     * Default timeline zoom. 30px/s rather than 60 shows twice as much of a cut at rest, which
     * is the scale most editing decisions are made at — where clips sit relative to each other,
     * not where a single frame boundary falls. It is a view setting only: nothing about clip
     * timing or media depends on it, the zoom controls still span the full 8-400 range, and
     * scrubbing stays frame-precise because the playhead is stored in ticks, not pixels.
     */
    pixelsPerSecond: 30,
    snapEnabled: true,
    rippleEnabled: preferences.rippleByDefault,
    snapGuide: null,
    search: '',
    importProgress: null,
    toast: null,
    recovery: null,
    pendingImport: false,
    pendingFiles: null,

    sequence: () => getActiveSequence(get().project),
    selectedClip: () => {
      const { project, selectedClipIds } = get();
      if (selectedClipIds.length === 0) return undefined;
      const seq = getActiveSequence(project);
      const id = selectedClipIds[0];
      for (const t of seq.tracks) {
        const c = t.clips.find((cl) => cl.id === id);
        if (c) return c;
      }
      return undefined;
    },

    dispatch: (command) => {
      const project = get().history.dispatch(command);
      set({ project, dirty: true });
    },
    undo: () => set({ project: get().history.undo(), dirty: true }),
    redo: () => set({ project: get().history.redo(), dirty: true }),
    canUndo: () => get().history.canUndo,
    canRedo: () => get().history.canRedo,

    removeClips: (ids) => {
      if (ids.length === 0) return;
      const s = get();
      s.dispatch(s.rippleEnabled ? rippleDeleteClipsCommand(ids) : deleteClipsCommand(ids));
      // The ids would otherwise outlive the clips (see the note at the Delete shortcut).
      s.selectClip(null);
    },

    splitAtPlayhead: () => {
      const s = get();
      const seq = s.sequence();
      /*
       * Cut on the frame the user is actually looking at.
       *
       * Scrubbing turns a pixel position straight into ticks, so the playhead habitually rests
       * part-way through a frame. The preview and the timecode both round to that frame, so a
       * raw cut lands somewhere the user cannot see and did not choose — and, within half a
       * frame of a clip's edge, it carves off a sliver clip too short to ever show a frame.
       * Snapping first makes the cut land where the eye says it will, and makes a second cut at
       * the same displayed frame land on the same tick as the first instead of a hair off it.
       *
       * The move is sub-frame, so it is invisible: it is the difference between the playhead
       * being at a frame and merely looking like it. Only Split snaps — a plain scrub stays
       * continuous, so nothing tugs at the playhead while the user is dragging it.
       */
      const time = snapToFrame(s.playhead, seq.fps);
      const selected = new Set(s.selectedClipIds);
      const restrict = selected.size > 0;
      const specs: { clipId: ClipId; rightId: ClipId }[] = [];
      for (const track of seq.tracks) {
        if (track.locked) continue;
        for (const c of track.clips) {
          if (restrict && !selected.has(c.id)) continue;
          if (time > c.start && time < c.start + c.duration) {
            specs.push({ clipId: c.id, rightId: newClipId() });
          }
        }
      }
      if (specs.length === 0) return;
      get().dispatch(splitClipsAt(specs, time));
      /*
       * The new right halves start exactly at `time`, so parking the playhead there puts it on
       * the first frame of the new section rather than the last frame of the old one — the
       * clip lookup is half-open (`start <= t < end`), so the preview already resolves the
       * boundary to the right half, and selecting them keeps the inspector on the piece the
       * user just made.
       *
       * Writing the playhead to the store is enough to move it everywhere: the playback engine
       * subscribes and seeks its clock to match, so the preview and the transport agree without
       * the store needing a reference to the engine. Undo is unaffected — history stores the
       * project only, so undoing restores the clips and leaves the playhead at the cut, which
       * is where the user is looking and where a re-cut should happen.
       */
      set({
        selectedClipIds: specs.map((x) => x.rightId), // select the new right halves
        playhead: time,
      });
    },

    selectTransition: (selectedTransition) =>
      set({ selectedTransition, ...(selectedTransition ? { inspectorTab: 'effects' as InspectorTab } : {}) }),

    selectClip: (id, additive = false) => {
      // Picking a clip clears any transition selection: the inspector shows one thing at a
      // time, and leaving both selected makes it ambiguous which one a slider is editing.
      set({ selectedTransition: null });
      if (id === null) return set({ selectedClipIds: [] });
      const cur = get().selectedClipIds;
      if (additive) {
        set({ selectedClipIds: cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id] });
      } else {
        set({ selectedClipIds: [id], inspectorTab: get().inspectorTab });
      }
    },
    selectClips: (ids) => set({ selectedClipIds: ids, selectedTransition: null }),
    selectAllClips: () => {
      /*
       * Locked tracks are skipped, because the point of selecting everything is to then do
       * something to it — and every edit refuses locked tracks anyway. Including them would
       * report a selection larger than the one Delete is about to act on, which is the kind of
       * mismatch that makes a user think the delete half-failed.
       */
      const ids = get()
        .sequence()
        .tracks.filter((t) => !t.locked)
        .flatMap((t) => t.clips.map((c) => c.id));
      set({ selectedClipIds: ids, selectedTransition: null });
    },
    selectMedia: (ids) => set({ selectedMediaIds: ids }),

    setPlaying: (isPlaying) => set({ isPlaying }),
    setPlayhead: (playhead) => set({ playhead }),
    setPlaybackSpeed: (playbackSpeed) => set({ playbackSpeed }),
    toggleLoop: () => set({ loop: !get().loop }),

    setView: (view) => set({ view }),
    setPreference: (key, value) => {
      const preferences = { ...get().preferences, [key]: value };
      savePreferences(preferences);
      set({ preferences });
    },
    resetPreferences: () => {
      savePreferences(DEFAULT_PREFERENCES);
      set({ preferences: { ...DEFAULT_PREFERENCES } });
    },
    setShortcut: (id, combo) => {
      const shortcuts = { ...get().shortcuts, [id]: combo };
      saveOverrides(shortcuts);
      set({ shortcuts });
    },
    resetShortcut: (id) => {
      const shortcuts = { ...get().shortcuts, [id]: defaultBindings()[id] };
      saveOverrides(shortcuts);
      set({ shortcuts });
    },
    resetAllShortcuts: () => {
      const shortcuts = defaultBindings();
      saveOverrides(shortcuts);
      set({ shortcuts });
    },
    /**
     * EVERYTHING that is a setting, back to its default: every preference in every category, the
     * custom keyboard shortcuts, the remembered export choices and the timeline view (zoom, snap,
     * ripple). Projects, media and photos are not settings and are never touched.
     */
    resetAllSettings: () => {
      savePreferences(DEFAULT_PREFERENCES);
      const shortcuts = defaultBindings();
      saveOverrides(shortcuts);
      clearLastExport();
      set({
        preferences: { ...DEFAULT_PREFERENCES },
        shortcuts,
        pixelsPerSecond: 30,
        snapEnabled: true,
        rippleEnabled: DEFAULT_PREFERENCES.rippleByDefault,
      });
    },
    setActivePanel: (activePanel) => set({ activePanel }),
    setInspectorTab: (inspectorTab) => set({ inspectorTab }),
    openDialog: (dialog) => set({ dialog }),
    setPendingImport: (pendingImport) => set({ pendingImport }),
    setPendingFiles: (pendingFiles) => set({ pendingFiles }),
    // 0.1 px/s fits about three hours into a ~1000px timeline; 400 is the closest useful zoom.
    setPixelsPerSecond: (pps) => set({ pixelsPerSecond: Math.max(MIN_PPS, Math.min(MAX_PPS, pps)) }),
    toggleSnap: () => set({ snapEnabled: !get().snapEnabled }),
    /*
     * Auto Ripple is remembered between launches: the toggle writes the same preference the
     * Settings window edits (`rippleByDefault`), so the two can never disagree.
     */
    toggleRipple: () => {
      const rippleEnabled = !get().rippleEnabled;
      set({ rippleEnabled });
      get().setPreference('rippleByDefault', rippleEnabled);
    },
    setSnapGuide: (snapGuide) => set({ snapGuide }),
    setSearch: (search) => set({ search }),
    notify: (title, kind = 'info', body) =>
      set({ toast: { id: Date.now(), title, kind, ...(body !== undefined ? { body } : {}) } }),

    offerRecovery: (recovery) => set({ recovery }),
    dismissRecovery: () => set({ recovery: null }),
    restoreRecovery: () => {
      const snap = get().recovery;
      if (!snap) return;
      const project = restoreProject(snap);
      get().history.reset(project, 'Recover Session');
      // Restore the full editor state: project (timeline/media/effects) + playhead, zoom, selection.
      set({
        project,
        projectPath: null,
        dirty: true, // recovered but not yet written to disk
        recovery: null,
        playhead: snap.playhead,
        pixelsPerSecond: snap.pixelsPerSecond,
        selectedClipIds: snap.selectedClipIds as ClipId[],
        selectedTransition: null,
      });
      get().notify('Previous session restored', 'success');
    },

    guardUnsaved: async () => {
      const s = get();
      if (!s.dirty) return true;
      const name = s.project.name;
      /*
       * The host box offers three answers; a plain confirm() can only offer two, so the
       * fallback maps to the two that are safe to express — discard or cancel. It is never
       * the desktop path, which is the one that ships.
       */
      const answer = s.bridge.confirmDiscard
        ? await s.bridge.confirmDiscard(name)
        : window.confirm(`Discard unsaved changes to “${name}”?`)
          ? ('discard' as const)
          : ('cancel' as const);
      if (answer === 'cancel') return false;
      if (answer === 'discard') return true;
      /*
       * Save, and proceed ONLY if it actually landed. `save()` clears `dirty` on a successful
       * write and leaves it set otherwise — a rejected write (it toasts) and a cancelled save
       * dialog (it returns early) both leave it set. So the flag is an exact answer to "is the
       * work on disk", and reading it back is what stops "Save" from discarding the file when
       * saving it was impossible.
       */
      await get().save();
      return !get().dirty;
    },
    newProject: (name) => {
      // Build the sequence from the Projects preferences rather than the library default, so
      // "Default resolution" and "Default frame rate" mean something the moment they are set.
      const p = get().preferences;
      const size = RESOLUTIONS[p.defaultResolution as keyof typeof RESOLUTIONS] ?? RESOLUTIONS['1080p'];
      const project = createProject(name ?? defaultProjectName('video'), {
        name: `${size.width}×${size.height} · ${p.defaultFrameRate}fps`,
        width: size.width,
        height: size.height,
        fps: Number(p.defaultFrameRate) || 30,
      });
      get().history.reset(project, 'New Project');
      set({ project, projectPath: null, dirty: false, selectedClipIds: [], selectedTransition: null, playhead: 0 });
    },
    loadProjectData: (project, path) => {
      get().history.reset(project, 'Open');
      set({ project, projectPath: path, dirty: false, selectedClipIds: [], selectedTransition: null, playhead: 0 });
    },
    /**
     * Write the project to disk.
     *
     * Two rules both save paths follow, and the reasons they exist:
     *
     * 1. CLEAR `dirty` ONLY IF THE SAVED PROJECT IS STILL THE CURRENT ONE. The write is async and
     *    the user keeps editing during it. Clearing unconditionally marks edits made *while
     *    saving* as already on disk — and the quit guard reads this same flag, so the window
     *    would then close without prompting. Identity is the exact test: every command yields a
     *    new project object, so `!==` means "edited since this write began".
     *
     * 2. REPORT A FAILURE. `saveProject` rejects on a real write error (locked file, full disk, a
     *    path that has gone away). Letting that escape produces an unhandled rejection and a user
     *    who pressed Ctrl+S, saw nothing at all, and reasonably concluded it had worked.
     *
     * `res` is null when the user cancels the save dialog — not an error and not a save, so the
     * flag stays as it was and nothing is announced.
     */
    save: async () => {
      const { project, projectPath, bridge } = get();
      try {
        const res = await bridge.saveProject(project, projectPath ?? undefined);
        if (!res) return; // dialog cancelled
        set({ projectPath: res.path, ...(get().project === project ? { dirty: false } : {}) });
        get().notify('Project saved', 'success');
      } catch (err) {
        get().notify(`Could not save project: ${errorText(err)}`, 'error');
      }
    },
    saveAs: async () => {
      const { project, bridge } = get();
      try {
        const res = await bridge.saveProject(project);
        if (!res) return; // dialog cancelled
        set({ projectPath: res.path, ...(get().project === project ? { dirty: false } : {}) });
        get().notify('Project saved', 'success');
      } catch (err) {
        get().notify(`Could not save project: ${errorText(err)}`, 'error');
      }
    },

    addMedia: (assets) => {
      // Route through History so the media is part of the canonical project. A direct `set`
      // here desyncs History: the next dispatch() (e.g. dropping a clip) rebuilds the project
      // from History's snapshot and drops the media, leaving clips with no resolvable asset
      // (black preview + silent audio).
      if (assets.length > 0) get().dispatch(addMediaCommand(assets));
    },
    removeMedia: (ids) => {
      if (ids.length === 0) return;
      const removed = new Set(ids);
      // Same reason as addMedia: through History, so the change survives the next dispatch().
      get().dispatch(removeMediaCommand(ids as MediaId[]));
      // Selection is keyed by id, so anything just removed has to be dropped from it too or the
      // panel keeps a highlight on a card that no longer exists.
      set((st) => ({
        selectedMediaIds: st.selectedMediaIds.filter((id) => !removed.has(id)),
        selectedClipIds: [],
      }));
    },
    setImportProgress: (importProgress) => set({ importProgress }),
    addMediaToTimeline: (media, trackId, at) => {
      const seq = get().sequence();
      const kindWanted = media.kind === 'audio' ? 'audio' : 'video';
      // The track asked for, if it can hold this kind of media; otherwise the first track that can.
      // (A drop on the wrong kind of lane no longer fails: it is sent to the right section.)
      const asked = trackId ? seq.tracks.find((t) => t.id === trackId) : undefined;
      const preferred = asked && asked.kind === kindWanted ? asked : seq.tracks.find((t) => t.kind === kindWanted && !t.locked);
      const start = at ?? (preferred ? nextFreeStart(preferred.clips) : 0);
      const clip = createClipFromMedia(media, start);
      // Never on top of something: the preferred track if that span is free, otherwise the nearest free
      // track of the right kind, otherwise a new one. One undo step.
      get().dispatch(placeClipSmart(clip, preferred?.id));
      get().selectClip(clip.id);
    },
  }));
}

/** Place a new clip after the last one on a track (append), avoiding overlaps. */
function nextFreeStart(clips: Clip[]): Ticks {
  if (clips.length === 0) return 0;
  return clips.reduce((max, c) => Math.max(max, c.start + c.duration), 0 as Ticks);
}

/** Serialize the current project (used by autosave). */
export const projectToJson = (project: Project): string => serializeProject(project);
export const DEFAULT_CLIP_LENGTH = seconds(5);

export type AppStore = ReturnType<typeof createAppStore>;
