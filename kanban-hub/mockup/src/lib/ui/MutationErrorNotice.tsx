import { useEffect } from "react";
import { X } from "lucide-react";
import { useUiStore } from "../store";

/**
 * The one user-visible surface for a failed board mutation. boards-data sets
 * `mutationError` when it rolls a change back; this shows the plain-words
 * message until it is dismissed or ages out. There was no toast/notice in
 * this codebase to reuse, so this is the smallest global one that fits.
 */
export function MutationErrorNotice() {
  const mutationError = useUiStore((s) => s.mutationError);
  const mutationErrorSeq = useUiStore((s) => s.mutationErrorSeq);
  const setMutationError = useUiStore((s) => s.setMutationError);

  useEffect(() => {
    if (!mutationError) return;
    const timer = setTimeout(() => setMutationError(null), 6000);
    return () => clearTimeout(timer);
    // mutationErrorSeq makes a repeat failure with the same message restart
    // the 6s timer instead of vanishing on the first failure's clock (F-018).
  }, [mutationError, mutationErrorSeq, setMutationError]);

  if (!mutationError) return null;
  return (
    <div className="mutation-error" role="alert">
      <span>{mutationError}</span>
      <button type="button" aria-label="Dismiss" onClick={() => setMutationError(null)}>
        <X size={14} />
      </button>
    </div>
  );
}
