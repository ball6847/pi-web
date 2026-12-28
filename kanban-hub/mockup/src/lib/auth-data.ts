import { useMutation } from "@tanstack/react-query";
import { api } from "./api";
import { useUiStore } from "./store";

/**
 * Login as a lib hook, so features never import `api` directly (F-006).
 * The caller owns navigation and form errors; this owns the auth flag.
 */
export function useLogin() {
  const setAuthed = useUiStore((s) => s.setAuthed);
  return useMutation({
    mutationFn: (token: string) => api.login(token),
    onSuccess: () => setAuthed(true),
  });
}
