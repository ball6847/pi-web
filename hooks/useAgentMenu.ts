import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { nextAgentMenuIndex } from "@/lib/agent-menu";

interface AgentMenuOptions {
  count: number;
  onSelect: (agentId: string) => void;
}

export function useAgentMenu({ count, onSelect }: AgentMenuOptions) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const activeIndexRef = useRef(0);
  const pendingFocusRef = useRef<number | null>(null);
  const countRef = useRef(count);
  countRef.current = count;

  const focusOption = useCallback((index: number) => {
    const options = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    const total = options?.length ?? 0;
    if (total === 0) return;
    const next = ((index % total) + total) % total;
    activeIndexRef.current = next;
    options?.[next]?.focus();
  }, []);

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    pendingFocusRef.current = null;
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  const openAt = useCallback((index: number) => {
    pendingFocusRef.current = index;
    setOpen(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    if (pendingFocusRef.current !== null) {
      const pending = pendingFocusRef.current;
      pendingFocusRef.current = null;
      focusOption(pending);
    }
    const doc = menuRef.current?.ownerDocument ?? buttonRef.current?.ownerDocument
      ?? (typeof document === "undefined" ? null : document);
    if (!doc) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    doc.addEventListener("mousedown", onMouseDown);
    return () => doc.removeEventListener("mousedown", onMouseDown);
  }, [focusOption, open]);

  const toggle = useCallback(() => {
    setOpen((current) => {
      if (current) pendingFocusRef.current = null;
      return !current;
    });
  }, []);

  const onButtonKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      if (!open) return;
      event.preventDefault();
      close(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const total = countRef.current;
    if (total <= 0) return;
    event.preventDefault();
    const target = event.key === "ArrowUp" || event.key === "End" ? total - 1 : 0;
    if (open) focusOption(target);
    else openAt(target);
  }, [close, focusOption, open, openAt]);

  const onMenuKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const next = nextAgentMenuIndex(event.key, activeIndexRef.current, countRef.current);
    if (next === null) return;
    event.preventDefault();
    focusOption(next);
  }, [close, focusOption]);

  const onOptionClick = useCallback((agentId: string, isActive: boolean) => {
    close(true);
    if (!isActive) onSelect(agentId);
  }, [close, onSelect]);

  return {
    open,
    toggle,
    close,
    buttonRef,
    menuRef,
    onButtonKeyDown,
    onMenuKeyDown,
    onOptionClick,
  };
}
