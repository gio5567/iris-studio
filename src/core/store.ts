// De centrale toestand van de app, met ongedaan maken / opnieuw.
//
// Gebruik:
//   const project = useStore((s) => s.project)
//   useStore.getState().update((p) => { p.irises[0].adjustments.exposure = 1 })
//
// Voor een sleepbeweging (schuifregelaar, handgreep) die als EEN stap in de
// geschiedenis moet komen: beginGesture() ... update() ... update() ... endGesture().

import { produce, type Draft } from 'immer'
import { create } from 'zustand'
import { ADJUSTMENT_DEFS } from './types'
import type {
  Adjustments,
  Composition,
  Id,
  IrisGeometry,
  IrisItem,
  PhotoMeta,
  Placement,
  Project,
  UiState,
} from './types'

const HISTORY_LIMIT = 100

export function newId(prefix = 'id'): Id {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
}

export function defaultAdjustments(): Adjustments {
  const a = {} as Adjustments
  for (const d of ADJUSTMENT_DEFS) a[d.key] = d.default
  return a
}

export function defaultComposition(): Composition {
  return {
    widthCm: 30,
    heightCm: 30,
    template: 'single',
    background: {
      kind: 'color',
      color: '#000000',
      gradient: {
        type: 'radial',
        angle: 90,
        stops: [
          { pos: 0, color: '#1a2a44' },
          { pos: 1, color: '#000000' },
        ],
      },
      imageFit: 'cover',
      imageDim: 0.3,
      imageBlur: 0,
    },
    effects: [],
    placements: [],
    texts: [],
  }
}

export function defaultProject(): Project {
  return {
    version: 1,
    name: 'Nieuw project',
    photos: [],
    irises: [],
    composition: defaultComposition(),
    exportSettings: { format: 'png', dpi: 300, quality: 95, sixteenBit: false, upscale: 'auto' },
  }
}

export function defaultUi(): UiState {
  return {
    step: 'import',
    activeIrisId: null,
    tool: 'pan',
    brush: { size: 80, softness: 0.5, mode: 'add' },
    compare: false,
    showMask: true,
    selection: null,
    busy: null,
    fitRequest: 0,
    showHelp: true,
    error: null,
  }
}

/** Startgeometrie als de automatische detectie nog niet gedraaid heeft. */
export function defaultGeometry(photo: Pick<PhotoMeta, 'width' | 'height'>): IrisGeometry {
  const r = Math.min(photo.width, photo.height) * 0.38
  const c = { cx: photo.width / 2, cy: photo.height / 2, rotation: 0 }
  return {
    iris: { ...c, rx: r, ry: r },
    pupil: { ...c, rx: r * 0.3, ry: r * 0.3 },
    feather: 0.04,
    pupilFeather: 0.08,
    maskStrokes: [],
    autoDetected: false,
  }
}

export function defaultPlacement(irisId: Id): Placement {
  return { irisId, x: 0.5, y: 0.5, size: 0.5, rotation: 0, opacity: 1, blend: 'normal' }
}

interface StoreState {
  project: Project
  ui: UiState
  past: Project[]
  future: Project[]
  gestureBase: Project | null

  /** Wijzig het project. Komt in de geschiedenis, tenzij history: false. */
  update: (recipe: (p: Draft<Project>) => void, opts?: { history?: boolean }) => void
  beginGesture: () => void
  endGesture: () => void
  undo: () => void
  redo: () => void
  setUi: (patch: Partial<UiState>) => void
  /** Vervang het hele project (bij openen of nieuw); wist de geschiedenis. */
  replaceProject: (project: Project) => void
  /**
   * Voeg een foto toe met een bijbehorende iris en zet die op het doek als er
   * nog plek is. De pixels moeten al in assets staan onder photo.id.
   * Geeft het id van de nieuwe iris terug.
   */
  addPhoto: (photo: PhotoMeta, geometry?: IrisGeometry) => Id
  removeIris: (irisId: Id) => void
}

export const useStore = create<StoreState>((set, get) => ({
  project: defaultProject(),
  ui: defaultUi(),
  past: [],
  future: [],
  gestureBase: null,

  update(recipe, opts) {
    const { project, past, gestureBase } = get()
    const next = produce(project, recipe)
    if (next === project) return
    if (opts?.history === false || gestureBase) {
      set({ project: next })
    } else {
      set({ project: next, past: [...past, project].slice(-HISTORY_LIMIT), future: [] })
    }
  },

  beginGesture() {
    if (!get().gestureBase) set({ gestureBase: get().project })
  },

  endGesture() {
    const { gestureBase, project, past } = get()
    if (!gestureBase) return
    if (gestureBase !== project) {
      set({ gestureBase: null, past: [...past, gestureBase].slice(-HISTORY_LIMIT), future: [] })
    } else {
      set({ gestureBase: null })
    }
  },

  undo() {
    const { past, project, future } = get()
    if (!past.length) return
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], gestureBase: null })
  },

  redo() {
    const { past, project, future } = get()
    if (!future.length) return
    set({ project: future[0], past: [...past, project], future: future.slice(1), gestureBase: null })
  },

  setUi(patch) {
    set({ ui: { ...get().ui, ...patch } })
  },

  replaceProject(project) {
    set({
      project,
      past: [],
      future: [],
      gestureBase: null,
      ui: { ...get().ui, activeIrisId: project.irises[0]?.id ?? null, selection: null, fitRequest: get().ui.fitRequest + 1 },
    })
  },

  addPhoto(photo, geometry) {
    const irisId = newId('iris')
    const count = get().project.irises.length
    const iris: IrisItem = {
      id: irisId,
      photoId: photo.id,
      name: `Iris ${count + 1}`,
      geometry: geometry ?? defaultGeometry(photo),
      adjustments: defaultAdjustments(),
      healPatches: [],
    }
    get().update((p) => {
      p.photos.push(photo)
      p.irises.push(iris)
      // De eerste iris komt meteen op het doek; verdere irissen plaatst de
      // gebruiker met een sjabloon in de stap Compositie.
      if (p.composition.placements.length === 0) p.composition.placements.push(defaultPlacement(irisId))
    })
    set({ ui: { ...get().ui, activeIrisId: irisId, fitRequest: get().ui.fitRequest + 1 } })
    return irisId
  },

  removeIris(irisId) {
    get().update((p) => {
      const iris = p.irises.find((i) => i.id === irisId)
      if (!iris) return
      p.irises = p.irises.filter((i) => i.id !== irisId)
      if (!p.irises.some((i) => i.photoId === iris.photoId)) p.photos = p.photos.filter((ph) => ph.id !== iris.photoId)
      p.composition.placements = p.composition.placements.filter((pl) => pl.irisId !== irisId)
      p.composition.effects = p.composition.effects.filter((e) => e.target !== irisId)
    })
    const ui = get().ui
    if (ui.activeIrisId === irisId) set({ ui: { ...ui, activeIrisId: get().project.irises[0]?.id ?? null } })
  },
}))

/** Handige selectors. */
export function getActiveIris(state: Pick<StoreState, 'project' | 'ui'>): IrisItem | undefined {
  return state.project.irises.find((i) => i.id === state.ui.activeIrisId)
}

export function useActiveIris(): IrisItem | undefined {
  return useStore((s) => s.project.irises.find((i) => i.id === s.ui.activeIrisId))
}

/** Wijzig de actieve iris. */
export function updateActiveIris(recipe: (iris: Draft<IrisItem>) => void, opts?: { history?: boolean }) {
  const { ui, update } = useStore.getState()
  update((p) => {
    const iris = p.irises.find((i) => i.id === ui.activeIrisId)
    if (iris) recipe(iris)
  }, opts)
}

/** Toon een foutmelding aan de gebruiker (gewoon Nederlands, geen technische termen). */
export function showError(message: string) {
  useStore.getState().setUi({ error: message })
}

/** Voer een zware taak uit met een voortgangsbalk. */
export async function withBusy<T>(label: string, task: (setProgress: (p: number | null) => void) => Promise<T>): Promise<T> {
  const { setUi } = useStore.getState()
  setUi({ busy: { label, progress: null } })
  try {
    return await task((progress) => useStore.getState().setUi({ busy: { label, progress } }))
  } finally {
    useStore.getState().setUi({ busy: null })
  }
}
