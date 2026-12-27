import {
  createContext,
  useContext,
  useState,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";
import type { PersonComment } from "../../shared/person-discussion";

type Edit = {
  original: PersonComment;
  text: string;
  keep: string[];
  files: File[];
};
type Draft = {
  text: string;
  files: File[];
  editing: Edit | null;
  saving: boolean;
};
const empty: Draft = { text: "", files: [], editing: null, saving: false };

function dirty({ text, files, editing }: Draft) {
  return !!text.trim() || files.length > 0 ||
    (!!editing && (editing.text !== editing.original.text ||
      editing.files.length > 0 ||
      editing.keep.length !== (editing.original.attachments || []).length));
}

const Drafts = createContext<{
  byPerson: Map<string, Draft>;
  change: (id: string, update: (current: Draft) => Draft) => void;
} | null>(null);

/** Keep File references only in this document and within the same access scope. */
export function DiscussionDrafts({ scope, children }: {
  scope: string;
  children: ReactNode;
}) {
  const [state, setState] = useState(() => ({ scope, byPerson: new Map<string, Draft>() }));
  if (state.scope !== scope) setState({ scope, byPerson: new Map() });
  useUnsavedChanges(Array.from(state.byPerson.values()).some(dirty));

  const change = (id: string, update: (current: Draft) => Draft) => {
    setState(previous => {
      if (previous.scope !== scope) return previous;
      const byPerson = new Map(previous.byPerson);
      const next = update(byPerson.get(id) ?? empty);
      if (next.text || next.files.length || next.editing || next.saving) byPerson.set(id, next);
      else byPerson.delete(id);
      return { scope, byPerson };
    });
  };
  return <Drafts.Provider value={{ byPerson: state.byPerson, change }}>{children}</Drafts.Provider>;
}

export function useDiscussionDraft(personId: string, readOnly: boolean) {
  const store = useContext(Drafts);
  if (!store) throw new Error("Обсуждение открыто вне архива");
  const value = readOnly ? empty : store.byPerson.get(personId) ?? empty;
  const patch = (fields: Partial<Draft>) => store.change(personId, current => ({ ...current, ...fields }));
  const setEditing = (update: SetStateAction<Edit | null>) =>
    store.change(personId, current => ({
      ...current,
      editing: typeof update === "function" ? update(current.editing) : update,
    }));
  return { ...value, patch, setEditing };
}
