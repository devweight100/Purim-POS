"use client";

import { useCallback, useMemo, useState } from "react";
import { commitEdit, EMPTY_HISTORY, isEdited, NO_EDITS, redoEdit, undoEdit, type EditHistory, type PhotoEdits } from "@/lib/photo-edit/ops";

/** A picture in the editor. `src` = the full picture, `thumb` = a small copy of it (frames are fractions, so both fit). */
export interface EditorPhoto {
  id: string;
  src: string;
  thumb: string;
  /** shown under the picture (product name / file name) */
  label: string;
}

/** Frames and undo history of every picture, by picture id. Nothing is saved here. */
export function usePhotoEdits() {
  const [byId, setById] = useState<Record<string, EditHistory>>({});

  const change = useCallback((id: string, fn: (h: EditHistory) => EditHistory) =>
    setById((prev) => ({ ...prev, [id]: fn(prev[id] ?? EMPTY_HISTORY) })), []);

  return useMemo(() => ({
    of: (id: string): PhotoEdits => byId[id]?.present ?? NO_EDITS,
    canUndo: (id: string) => !!byId[id]?.past.length,
    canRedo: (id: string) => !!byId[id]?.future.length,
    /** `group`: see commitEdit */
    commit: (id: string, next: PhotoEdits, group?: string) => change(id, (h) => commitEdit(h, next, group)),
    undo: (id: string) => change(id, undoEdit),
    redo: (id: string) => change(id, redoEdit),
    forget: (ids: string[]) => setById((prev) => {
      const next = { ...prev };
      ids.forEach((id) => delete next[id]);
      return next;
    }),
    editedIds: Object.keys(byId).filter((id) => isEdited(byId[id].present)),
  }), [byId, change]);
}

export type PhotoEditsState = ReturnType<typeof usePhotoEdits>;
