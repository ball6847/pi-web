import { useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useLogin } from "../../lib/auth-data";

const loginSchema = z.object({ token: z.string().min(1, "Enter the access token") });
type LoginValues = z.infer<typeof loginSchema>;

export function LoginScreen() {
  const loginMut = useLogin();
  const navigate = useNavigate();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({ resolver: zodResolver(loginSchema) });

  async function onSubmit(values: LoginValues) {
    try {
      await loginMut.mutateAsync(values.token.trim());
      // "/" redirects to the first board from the boards response (F-009).
      navigate("/");
    } catch (error) {
      setError("token", { message: error instanceof Error ? error.message : "Couldn't sign in. Try again." });
    }
  }

  return (
    <div className="login-card">
      <span className="brand-mark lg" />
      <h1>Kanban Hub</h1>
      <p className="subtitle">Sign in with the access token for this server.</p>
      <form onSubmit={handleSubmit(onSubmit)}>
        <input
          type="password"
          aria-label="Access token"
          placeholder="Access token"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          {...register("token")}
          name="token"
        />
        {errors.token && <div className="login-error">{errors.token.message}</div>}
        <button className="primary login-btn" disabled={isSubmitting}>
          {isSubmitting ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <p className="hint center">
        Mockup only — the demo token is <span className="mono">demo</span>
      </p>
    </div>
  );
}
