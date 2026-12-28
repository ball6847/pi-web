import { useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { keyOf, withCardParam } from "../../lib/board";
import { useUiStore } from "../../lib/store";
import type { Board, Card } from "../../types";

export function useOpenCard() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const setSelected = useUiStore((s) => s.setSelected);

  const openCard = useCallback(
    (b: Board, card: Card) => {
      const params = withCardParam(searchParams, keyOf(b, card));
      navigate(`/board/${b.id}?${params.toString()}`);
      setSelected({ boardId: b.id, cardId: card.id });
    },
    [navigate, searchParams, setSelected],
  );

  const closeCard = useCallback(() => {
    setSelected(null);
    setSearchParams((prev) => withCardParam(prev, null), { replace: true });
  }, [setSelected, setSearchParams]);

  return { openCard, closeCard };
}
